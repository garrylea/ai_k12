// 教研共享材料修改：通过常驻 Python worker（material_worker.py）复用管线
// _correct_article_doc。这里钉住：入参闸门、worker 协议（单进程复用/响应解析/
// 异常与退出处理）、审计、串行队列。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { ResearchMaterialsService } from './research-materials.service.js';
import type { ContentAuditRepository } from '../../database/repositories/content-audit.repo.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const spawnMock = vi.mocked(spawn);

const OLD_URL = 'materials/chinese/079b71452319/content.md';
const NEW_URL = 'materials/chinese/abc123def456/content.md';

/**
 * 假 worker：stdin.write 收到请求行后异步吐一行 JSON 响应。
 * 同时模拟进程退出（exitCbs）供「退出后重启」用例使用。
 */
function fakeWorker(handler: (req: Record<string, unknown>) => Record<string, unknown>) {
  const stdoutCbs: Array<(d: Buffer) => void> = [];
  const exitCbs: Array<(code: number) => void> = [];
  const proc = {
    killed: false,
    stdin: {
      write: (s: string) => {
        const req = JSON.parse(s.trim()) as Record<string, unknown>;
        setTimeout(() => {
          const line = `${JSON.stringify(handler(req))}\n`;
          for (const cb of stdoutCbs) cb(Buffer.from(line));
        }, 0);
        return true;
      },
    },
    stdout: { on: (_ev: string, cb: (d: Buffer) => void) => stdoutCbs.push(cb) },
    stderr: { on: () => undefined },
    on: (ev: string, cb: (code: number) => void) => {
      if (ev === 'exit') exitCbs.push(cb);
    },
    kill: vi.fn(),
    exitCbs,
  };
  return proc as unknown as ReturnType<typeof spawn> & { exitCbs: typeof exitCbs };
}

function okWorker() {
  return fakeWorker((req) => ({
    id: req.id, ok: true,
    data: { oldUrl: req.url, newUrl: NEW_URL, note: 'doc_key 079b→abc1，已同步 4 道同卷题' },
  }));
}

const ACTOR = { sub: 7, role: 'researcher', name: '教研员' };

function mkSvc() {
  const audit = { append: vi.fn().mockResolvedValue(undefined) } as unknown as ContentAuditRepository;
  const svc = new ResearchMaterialsService(audit);
  return { svc, audit: vi.mocked(audit.append) };
}

function body(over: Record<string, unknown> = {}) {
  return {
    url: OLD_URL,
    content: '## 黄河的味道\n\n(1)修改后的正文。\n',
    paperId: 1704,
    confirmedSource: true,
    ...over,
  };
}

beforeEach(() => {
  spawnMock.mockReset();
});

describe('ResearchMaterialsService.update', () => {
  it('启动 worker 并下发请求；返回解析结果并写审计', async () => {
    spawnMock.mockReturnValue(okWorker());
    const { svc, audit } = mkSvc();

    const res = await svc.update(body({ note: '修正错别字' }), ACTOR);

    expect(res.newUrl).toBe(NEW_URL);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnMock.mock.calls[0];
    expect(cmd).toBe('python3');
    expect((args as string[])[0]).toMatch(/material_worker\.py$/);
    expect((opts as { cwd: string }).cwd).toMatch(/tools\/data-refinery$/);

    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'material.update',
      targetType: 'material',
      targetId: 1704,
      paperId: 1704,
      actorId: 7,
      beforeJson: { url: OLD_URL },
      afterJson: { url: NEW_URL },
      note: '修正错别字',
    }));
  });

  it('连续两次保存复用同一个 worker 进程；请求按序串行', async () => {
    spawnMock.mockReturnValue(okWorker());
    const { svc } = mkSvc();

    const [a, b] = await Promise.all([
      svc.update(body(), ACTOR),
      svc.update(body(), ACTOR),
    ]);

    expect(a.newUrl).toBe(NEW_URL);
    expect(b.newUrl).toBe(NEW_URL);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it('url 形态非法 / 空白正文 / 缺 confirmedSource → 400，不启动 worker', async () => {
    const { svc, audit } = mkSvc();
    await expect(svc.update(body({ url: '../../../etc/passwd' }), ACTOR))
      .rejects.toThrow(BadRequestException);
    await expect(svc.update(body({ content: '   ' }), ACTOR))
      .rejects.toThrow(BadRequestException);
    const { confirmedSource: _drop, ...noConfirm } = body();
    await expect(svc.update(noConfirm, ACTOR)).rejects.toThrow(BadRequestException);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('worker 返回业务错误（ok:false）→ 500，不写审计', async () => {
    spawnMock.mockReturnValue(fakeWorker((req) => (
      { id: req.id, ok: false, error: '没有找到引用该材料的试卷' }
    )));
    const { svc, audit } = mkSvc();
    await expect(svc.update(body(), ACTOR)).rejects.toThrow(InternalServerErrorException);
    expect(audit).not.toHaveBeenCalled();
  });

  it('worker 退出后下一次保存自动重启并成功', async () => {
    const first = okWorker();
    const second = okWorker();
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { svc } = mkSvc();

    await svc.update(body(), ACTOR);
    (first as unknown as { exitCbs: Array<(code: number) => void> }).exitCbs
      .forEach((cb) => cb(1));

    const res = await svc.update(body(), ACTOR);
    expect(res.newUrl).toBe(NEW_URL);
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });
});