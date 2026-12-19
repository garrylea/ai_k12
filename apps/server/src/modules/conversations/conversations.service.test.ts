import { describe, it, expect, beforeEach } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ConversationsService } from './conversations.service';
import type { AiDialogueScene } from '../../database/repositories/types';

class FakeDialoguesRepo {
  rows: any[] = [];
  nextId = 1;
  async create(row: any) {
    const id = this.nextId++;
    const rec = {
      id,
      ...row,
      created_at: new Date(),
      updated_at: new Date(),
      deleted_at: null,
    };
    this.rows.push(rec);
    return id;
  }
  async findById(id: number) {
    return this.rows.find((r) => r.id === id && !r.deleted_at) ?? null;
  }
  async findByStudentTrackSceneQuestion(studentId: number, track: string, scene: AiDialogueScene, questionId: number) {
    const hits = this.rows
      .filter((r) => r.student_id === studentId && r.track === track && r.scene === scene && r.question_id === questionId && !r.deleted_at)
      .sort((a, b) => b.id - a.id);
    return hits[0] ?? null;
  }
  lastFindArgs: { scenes?: string[]; hasChat?: boolean } = {};
  async findByStudentAndTrack(
    studentId: number,
    track: string,
    limit: number,
    _cursor?: number,
    scene?: AiDialogueScene | AiDialogueScene[],
    hasChat = false,
  ) {
    this.lastFindArgs = {
      scenes: scene == null ? undefined : Array.isArray(scene) ? scene : [scene],
      hasChat,
    };
    const scenes = Array.isArray(scene) ? scene : scene ? [scene] : [];
    return this.rows
      .filter((r) => r.student_id === studentId && r.track === track && !r.deleted_at)
      .filter((r) => scenes.length === 0 || scenes.includes(r.scene))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }
  async findMainlineByStudentAndCard() { return null; }
  async updateTitle() {}
  async softDelete() {}
}

class FakeMessagesRepo {
  rows: any[] = [];
  nextId = 1;
  async create(row: any) {
    this.rows.push({ id: this.nextId++, ...row });
    return this.rows.length;
  }
  async findByDialogue(dialogueId: number) {
    return this.rows.filter((r) => r.dialogue_id === dialogueId);
  }
  async updateContent(id: number, content: string) {
    const row = this.rows.find((r) => r.id === id);
    if (row) row.content = content;
  }
  async softDelete() {}
}

describe('ConversationsService (scene 分型 + 训练讲一讲按题锚定)', () => {
  let svc: ConversationsService;
  let dialogues: FakeDialoguesRepo;
  let messages: FakeMessagesRepo;

  beforeEach(() => {
    dialogues = new FakeDialoguesRepo();
    messages = new FakeMessagesRepo();
    svc = new ConversationsService(dialogues as any, messages as any);
  });

  it('aux_qna：总是新建，scene/question_id 落库正确', async () => {
    const a = await svc.create(1, { track: 'auxiliary' });
    const b = await svc.create(1, { track: 'auxiliary' });
    expect(a!.scene).toBe('aux_qna');
    expect(a!.question_id).toBeNull();
    expect(b!.id).not.toBe(a!.id);  // 自由问答不复用
  });

  it('自定义 title：trim 后落库；不传时按 track 兜底', async () => {
    const custom = await svc.create(1, { track: 'auxiliary', title: '  做题 · 已知 x+1=2  ' });
    expect(custom!.title).toBe('做题 · 已知 x+1=2');

    const plainAux = await svc.create(1, { track: 'auxiliary' });
    expect(plainAux!.title).toBe('辅线答疑');

    const plainMain = await svc.create(1, { track: 'mainline' });
    expect(plainMain!.title).toBe('主线讨论');
  });

  it('自定义 title 超过 100 字 → 400', async () => {
    await expect(svc.create(1, { track: 'auxiliary', title: 'a'.repeat(101) })).rejects.toThrow(BadRequestException);
    // 边界：正好 100 字可用。
    const ok = await svc.create(1, { track: 'auxiliary', title: 'a'.repeat(100) });
    expect(ok!.title).toHaveLength(100);
  });

  it('aux_training：同一道题复用既有会话，不重复写题面锚', async () => {
    const first = await svc.create(1, {
      track: 'auxiliary',
      scene: 'aux_training',
      questionId: 7,
      questionText: '解方程 2x+3=7',
    });
    expect(first!.scene).toBe('aux_training');
    expect(first!.question_id).toBe(7);
    // 新建时只写一条 assistant 题面锚消息
    expect((await messages.findByDialogue(first!.id)).filter((m) => m.role === 'assistant')).toHaveLength(1);

    const second = await svc.create(1, {
      track: 'auxiliary',
      scene: 'aux_training',
      questionId: 7,
      questionText: '解方程 2x+3=7',
    });
    expect(second!.id).toBe(first!.id);  // 复用，不新建
    expect(messages.rows.filter((m) => m.dialogue_id === first!.id)).toHaveLength(1);  // 未重复写锚
  });

  it('aux_training：复用会话时若完整题面变化，同步更新题面锚（不新增行）', async () => {
    const first = await svc.create(1, {
      track: 'auxiliary',
      scene: 'aux_training',
      questionId: 8,
      questionText: '旧题干',
    });
    const second = await svc.create(1, {
      track: 'auxiliary',
      scene: 'aux_training',
      questionId: 8,
      questionText: '旧题干\n\nA. 选项一\nB. 选项二',
    });
    expect(second!.id).toBe(first!.id);
    const rows = messages.rows.filter((m) => m.dialogue_id === first!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].content).toBe('旧题干\n\nA. 选项一\nB. 选项二');
  });

  it('aux_training：不同题新建会话并各自写题面锚', async () => {
    const a = await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionId: 1, questionText: '题A' });
    const b = await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionId: 2, questionText: '题B' });
    expect(b!.id).not.toBe(a!.id);
    expect(messages.rows).toHaveLength(2);
  });

  it('aux_training：无 questionId（孤儿题）退化为新建，scene 仍隔离', async () => {
    const a = await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionText: '孤儿题' });
    const b = await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionText: '孤儿题' });
    expect(a!.question_id).toBeNull();
    expect(b!.id).not.toBe(a!.id);  // 无锚不复用
    expect(messages.rows.filter((m) => m.role === 'assistant')).toHaveLength(2);  // 每次新建各写一次锚
  });

  it('无 questionText 的新建会话不写题面锚', async () => {
    const c = await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionId: 9 });
    expect(messages.rows.filter((m) => m.dialogue_id === c!.id)).toHaveLength(0);
  });

  it('scene 与 track 不匹配时报错', async () => {
    await expect(
      svc.create(1, { track: 'auxiliary', scene: 'mainline_card' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      svc.create(1, { track: 'mainline', scene: 'aux_training' }),
    ).rejects.toThrow(BadRequestException);
  });

  // --- aux_freeform（自由答疑，辅线专属；问答列表只查 aux_qna 故不会混入）------
  it('aux_freeform 可创建', async () => {
    const d = await svc.create(1, { track: 'auxiliary', scene: 'aux_freeform', subjectId: 1 });
    expect(d!.scene).toBe('aux_freeform');
  });

  it('aux_freeform 未传 title：按题干前 20 字生成「做题 · …」', async () => {
    const questionText = '已知 x+1=2，求 x 的值以及它的相反数';
    const d = await svc.create(1, {
      track: 'auxiliary',
      scene: 'aux_freeform',
      subjectId: 1,
      questionText,
    });
    expect(d!.title).toBe(`做题 · ${questionText.slice(0, 20)}`);
  });

  it('aux_freeform 无题干：标题兜底为「做题」', async () => {
    const d = await svc.create(1, { track: 'auxiliary', scene: 'aux_freeform', subjectId: 1 });
    expect(d!.title).toBe('做题');
  });

  it('aux_qna 有题干也不改标题（仍是「辅线答疑」）', async () => {
    const d = await svc.create(1, { track: 'auxiliary', questionText: '已知 x+1=2' });
    expect(d!.title).toBe('辅线答疑');
  });

  it('scene 与 track 不匹配仍拒绝（mainline + aux_freeform）', async () => {
    await expect(svc.create(1, { track: 'mainline', scene: 'aux_freeform' })).rejects.toThrow(/不匹配/);
  });

  it('list(auxiliary, aux_qna) 不含 aux_freeform 会话', async () => {
    await svc.create(1, { track: 'auxiliary' });  // aux_qna
    const free = await svc.create(1, { track: 'auxiliary', scene: 'aux_freeform', subjectId: 1 });
    const qna = await svc.list(1, 'auxiliary', undefined, 'aux_qna');
    expect(qna).toHaveLength(1);
    expect(qna.every((r) => r.scene === 'aux_qna')).toBe(true);
    expect(qna.some((r) => r.id === free!.id)).toBe(false);
  });

  it('list 支持按 scene 过滤', async () => {
    await svc.create(1, { track: 'auxiliary' });  // aux_qna
    await svc.create(1, { track: 'auxiliary', scene: 'aux_training', questionId: 3, questionText: '题' });
    const qna = await svc.list(1, 'auxiliary', undefined, 'aux_qna');
    const training = await svc.list(1, 'auxiliary', undefined, 'aux_training');
    expect(qna.every((r) => r.scene === 'aux_qna')).toBe(true);
    expect(qna).toHaveLength(1);
    expect(training).toHaveLength(1);
    expect(training[0].scene).toBe('aux_training');
  });

  // --- safety_flag（spec §3.2，2026-09-20 双来源口径）--------------------------
  // `FakeMessagesRepo.rows` 是**列名键控**的对象，`row.safety_flag` 天然「列↔值配对」；
  // 每条断言用 content 锚定到具体那一行，不靠数组位置。
  it('appendAssistantMessage：显式 safetyFlag 优先于 type==="block" 推导，未传时行为不变', async () => {
    const d = await svc.create(1, { track: 'mainline' });
    await svc.appendAssistantMessage(d!.id, 1, '闲聊轮', 'socratic', true);   // 模型自报闲聊 → 1
    await svc.appendAssistantMessage(d!.id, 1, '敏感轮', 'block');            // 未传 → 推导 1
    await svc.appendAssistantMessage(d!.id, 1, '显式放行', 'block', false);   // 显式优先 → 0
    await svc.appendAssistantMessage(d!.id, 1, '普通轮', 'socratic');         // 未传 → 0

    const byContent = (text: string) => messages.rows.find((r) => r.content === text)!.safety_flag;
    expect(byContent('闲聊轮')).toBe(1);
    expect(byContent('敏感轮')).toBe(1);
    expect(byContent('显式放行')).toBe(0);
    expect(byContent('普通轮')).toBe(0);
  });

  it('list 支持多 scene', async () => {
    await svc.create(1, { track: 'auxiliary' });
    await svc.create(1, { track: 'auxiliary', scene: 'aux_freeform', subjectId: 1 });
    const rows = await svc.list(1, 'auxiliary', undefined, ['aux_qna', 'aux_freeform']);
    expect(rows.map((r) => r.scene).sort()).toEqual(['aux_freeform', 'aux_qna']);
  });

  it('list 透传 hasChat', async () => {
    await svc.list(1, 'auxiliary', undefined, ['aux_qna', 'aux_freeform'], true);
    expect(dialogues.lastFindArgs.hasChat).toBe(true);
  });

  it('非法 scene -> 400/1001', async () => {
    await expect(svc.list(1, 'auxiliary', undefined, ['nope' as any]))
      .rejects.toMatchObject({ response: { code: 1001 } });
  });

  it('hasChat 非 0/1 -> 400/1001', async () => {
    await expect(svc.list(1, 'auxiliary', undefined, undefined, 'yes' as any))
      .rejects.toMatchObject({ response: { code: 1001 } });
  });
});
