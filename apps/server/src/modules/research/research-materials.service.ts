import * as path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  Injectable, InternalServerErrorException, Logger, type OnModuleDestroy,
} from '@nestjs/common';
import { z } from 'zod';
// ContentAuditRepository 必须是值导入：DI 元数据（design:paramtypes）要拿到真实
// 构造器。写成 import type 时运行时被抹成 Function，Nest 找不到 token 直接启动失败。
import { ContentAuditRepository, type AuditActor } from '../../database/repositories/content-audit.repo.js';
import { parseBody } from './research-questions.service.js';

/**
 * 共享材料（外置文章文档）修改：把请求交给常驻 Python worker
 * （tools/data-refinery/src/material_worker.py）——worker 复用管线
 * `apply_fixes._correct_article_doc`：doc_key 重算、content.md 落盘、
 * 同卷共享题 material_url/content_hash 同步、material_doc_overrides.jsonl
 * 防下次 publish 冲掉。不在 TS 侧重实现（两套 doc_key 算法必然漂移）。
 *
 * 为什么常驻（2026-12-10）：每次 save spawn 新解释器要付 ~0.5s 启动+导入成本，
 * 用户体感 3-5 秒；worker 启动一次后每次保存 ~0.3s。
 */
export const UpdateMaterialSchema = z.object({
  // 只认管线产物形态的相对路径，挡路径穿越；subject 段是小写字母目录名
  url: z.string().regex(
    /^materials\/[a-z]+\/[0-9a-f]{12}\/content\.md$/,
    'url 必须是 materials/{subject}/{doc_key}/content.md 形态',
  ),
  // trim 后非空：正文整体是空白的拒绝（清空材料不走这里）；落盘的是 trim 后的正文
  content: z.string().trim().min(1).max(200000),
  paperId: z.number().int().positive(),
  confirmedSource: z.literal(true),
  note: z.string().max(255).optional(),
});

type UpdateMaterialDto = z.output<typeof UpdateMaterialSchema>;

export interface UpdateMaterialResult {
  oldUrl: string;
  newUrl: string;
  note: string | null;
}

interface WorkerResponse {
  id?: number;
  ok?: boolean;
  data?: UpdateMaterialResult;
  error?: string;
}

const WORKER_TIMEOUT_MS = 60_000;

@Injectable()
export class ResearchMaterialsService implements OnModuleDestroy {
  private readonly logger = new Logger(ResearchMaterialsService.name);
  /** 与 main.ts 的 /assets 静态根同源：仓库内 tools/data-refinery。 */
  private readonly refineryRoot = process.env.REFINERY_ROOT
    ?? path.resolve(import.meta.dirname, '../../../../..', 'tools/data-refinery');

  private worker: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = '';
  private seq = 0;
  /** 单行请求/响应协议：同一时刻只有一个在途请求，其余排队（保存是低频操作）。 */
  private pending: {
    id: number;
    resolve: (v: UpdateMaterialResult) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly audit: ContentAuditRepository) {}

  onModuleDestroy(): void {
    this.worker?.kill();
    this.worker = null;
  }

  async update(raw: unknown, actor: AuditActor): Promise<UpdateMaterialResult> {
    const dto = parseBody(UpdateMaterialSchema, raw);
    const result = await this.enqueue(dto);
    await this.audit.append({
      actorId: actor.sub,
      actorRole: actor.role,
      actorName: actor.name ?? null,
      action: 'material.update',
      targetType: 'material',
      // 材料文档没有自己的数值 id：锚到试卷，审计页可按卷过滤
      targetId: dto.paperId,
      paperId: dto.paperId,
      beforeJson: { url: dto.url },
      afterJson: { url: result.newUrl },
      note: dto.note ?? result.note,
    });
    return result;
  }

  /** 串行执行：worker 是单进程单行协议，并发请求排队即可。 */
  private enqueue(dto: UpdateMaterialDto): Promise<UpdateMaterialResult> {
    const run = () => this.request(dto);
    const p = this.queue.then(run, run);
    this.queue = p.then(() => undefined, () => undefined);
    return p;
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.worker && !this.worker.killed) return this.worker;
    const proc = spawn('python3', [path.join('src', 'material_worker.py')], {
      cwd: this.refineryRoot,
    });
    this.stdoutBuffer = '';
    proc.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString().trim();
      if (text) this.logger.warn(`material worker stderr: ${text}`);
    });
    const failPending = (reason: string) => {
      this.worker = null;
      const p = this.pending;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending = null;
      p.reject(new InternalServerErrorException({ code: 5000, message: reason }));
    };
    proc.on('exit', (code) => failPending(`材料写入进程退出（code=${code}）`));
    proc.on('error', (err) => failPending(`材料写入进程启动失败：${err.message}`));
    this.logger.log('材料保存 worker 已启动');
    this.worker = proc;
    return proc;
  }

  private onStdout(chunk: Buffer): void {
    this.stdoutBuffer += chunk.toString();
    let idx: number;
    while ((idx = this.stdoutBuffer.indexOf('\n')) >= 0) {
      const line = this.stdoutBuffer.slice(0, idx).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (!line) continue;
      let resp: WorkerResponse;
      try {
        resp = JSON.parse(line) as WorkerResponse;
      } catch {
        this.logger.warn(`worker 返回无法解析的行：${line.slice(0, 200)}`);
        continue;
      }
      const p = this.pending;
      if (!p || resp.id !== p.id) continue;
      clearTimeout(p.timer);
      this.pending = null;
      if (resp.ok && resp.data?.newUrl) {
        p.resolve({
          oldUrl: resp.data.oldUrl ?? '',
          newUrl: resp.data.newUrl,
          note: resp.data.note ?? null,
        });
      } else {
        const msg = resp.error || '材料写入失败（worker 未返回结果）';
        this.logger.error(`材料写入失败：${msg}`);
        p.reject(new InternalServerErrorException({ code: 5000, message: msg }));
      }
    }
  }

  private request(dto: UpdateMaterialDto): Promise<UpdateMaterialResult> {
    return new Promise((resolve, reject) => {
      const proc = this.ensureWorker();
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.worker?.kill();
        this.worker = null;
        if (this.pending?.id === id) this.pending = null;
        reject(new InternalServerErrorException({ code: 5000, message: '材料写入超时（60s）' }));
      }, WORKER_TIMEOUT_MS);
      this.pending = { id, resolve, reject, timer };
      proc.stdin.write(`${JSON.stringify({
        id, url: dto.url, body: dto.content, paperId: dto.paperId,
      })}\n`);
    });
  }
}