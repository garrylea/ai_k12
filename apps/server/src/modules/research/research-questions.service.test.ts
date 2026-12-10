import { describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ResearchQuestionsService, UpdateQuestionSchema, parseBody } from './research-questions.service.js';

const USER = { sub: 7, role: 'researcher', name: '教研员' } as any;

function fullRow(over: Record<string, unknown> = {}) {
  return {
    id: 9,
    type: 'choice',
    answer: 'D',
    answer_verified: 0,
    content_hash: 'abc',
    content: '题干',
    options: '[{"label":"A","text":"甲"}]',
    explanation: '旧解析',
    approach: '旧思路',
    material_text: null,
    ...over,
  };
}

function mkRepo(over: Record<string, any> = {}) {
  return {
    findById: vi.fn().mockResolvedValue(fullRow()),
    findPaperIdByQuestion: vi.fn().mockResolvedValue(42),
    updateWithAudit: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

function mkImages(over: Record<string, any> = {}) {
  return {
    cleanupUnreferenced: vi.fn().mockResolvedValue({ deleted: 0, skipped: 0 }),
    ...over,
  };
}

function mkSvc(repo = mkRepo(), images = mkImages()) {
  return {
    svc: new ResearchQuestionsService(repo as any, images as any),
    repo,
    images,
  };
}

const dto = { answer: 'C', confirmedSource: true as const, note: '对照原卷第3题改正' };

describe('ResearchQuestionsService.update', () => {
  it('改 answer 时置 answer_verified=1 且不碰 content_hash', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue({ id: 9, answer: 'D', answer_verified: 0, content_hash: 'abc' }),
    }));
    await svc.update(9, dto, USER);

    expect(repo.updateWithAudit).toHaveBeenCalledWith(9,
      expect.objectContaining({ answer: 'C' }), true,
      expect.objectContaining({
        action: 'question.update', beforeJson: { answer: 'D' }, afterJson: { answer: 'C' },
      }));
  });

  it('只改 explanation 时 answer_verified 保持原值', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue({ id: 9, answer: 'D', answer_verified: 0 }),
    }));
    const res = await svc.update(9, { explanation: '新解析', confirmedSource: true }, USER);

    expect(repo.updateWithAudit).toHaveBeenCalledWith(9, expect.anything(), false, expect.anything());
    expect(res.question.answerVerified).toBe(false); // 不是写死的 true
  });

  it('只改解析但旧题已核验 → 返回 answerVerified=true（原值）', async () => {
    const { svc } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ answer_verified: 1 })),
    }));
    const res = await svc.update(9, { explanation: '新解析', confirmedSource: true }, USER);
    expect(res.question.answerVerified).toBe(true);
  });

  it('未勾 confirmedSource → 400/1001', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9, { answer: 'C', confirmedSource: false }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('approach 出现相对路径图 → 400/1001', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9,
      { approach: '![图](images/a.png)', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('approach 允许 /uploads/、http(s)://、data: 图片', async () => {
    const { svc } = mkSvc();
    for (const approach of [
      '![图](/uploads/research/a.png)',
      '![图](https://x.test/a.png)',
      '![图](data:image/png;base64,AAA)',
    ]) {
      await expect(svc.update(9, { approach, confirmedSource: true }, USER)).resolves.toBeDefined();
    }
  });

  it('改答案不回填历史作答（repo 未被调用写作答表）', async () => {
    const { svc, repo } = mkSvc();
    await svc.update(9, dto, USER);
    expect(repo.updateWithAudit).toHaveBeenCalledTimes(1);
    // 历史表写操作一律不发生——此仓储只暴露 findById/findPaperIdByQuestion/updateWithAudit
    expect(Object.keys(repo)).toEqual(['findById', 'findPaperIdByQuestion', 'updateWithAudit']);
  });

  it('options 用 JSON.stringify 比较，写入 DB 的是剥离 isCorrect 后的 JSON 字符串', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ options: '[{"label":"B","text":"乙"}]' })),
    }));
    await svc.update(9, {
      options: [{ label: 'A', text: '甲', isCorrect: true } as any],
      confirmedSource: true,
    }, USER);

    expect(repo.updateWithAudit).toHaveBeenCalledWith(9,
      { options: '[{"label":"A","text":"甲"}]' }, false, expect.anything());
  });

  it('options=null 的无选项题只改 answer：options 不进变更集、不进审计，也不触发清理', async () => {
    const repo = mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ options: null, answer: '旧答案' })),
    });
    const images = mkImages();
    const { svc } = mkSvc(repo, images);

    await svc.update(9, { answer: '新答案', confirmedSource: true }, USER);

    const [, changed, , audit] = repo.updateWithAudit.mock.calls[0] as [number, Record<string, unknown>, boolean, any];
    expect(changed).not.toHaveProperty('options');
    expect(audit.beforeJson).not.toHaveProperty('options');
    expect(audit.afterJson).not.toHaveProperty('options');
    // 无 research 图可清：既不会把 null 当 URL，也不会误清理别的图。
    expect(images.cleanupUnreferenced).toHaveBeenCalledWith([], USER);
  });

  it('显式 options:null 清空选项 → changed.options=null（SQL NULL，不是字符串 "null"）', async () => {
    const { svc, repo } = mkSvc();
    await svc.update(9, { options: null, confirmedSource: true }, USER);
    expect(repo.updateWithAudit).toHaveBeenCalledWith(9, { options: null }, false, expect.anything());
  });

  it('options 审计快照：before 解析 DB JSON 字符串，after 为数组（不双重编码）', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ options: '[{"label":"A","text":"甲"}]' })),
    }));
    await svc.update(9, { options: [{ label: 'B', text: '乙' }], confirmedSource: true }, USER);
    const audit = repo.updateWithAudit.mock.calls[0][3];
    expect(audit.beforeJson.options).toEqual([{ label: 'A', text: '甲' }]);
    expect(audit.afterJson.options).toEqual([{ label: 'B', text: '乙' }]);
  });

  it('图片差集只收 /uploads/research/：移除辅助 URL 不进清理批次', async () => {
    const images = mkImages();
    const repo = mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({
        content: '旧 ![a](/uploads/auxiliary/x.png) ![b](/uploads/research/r.png) 题',
      })),
    });
    const { svc } = mkSvc(repo, images);

    await svc.update(9, { content: '新题', confirmedSource: true }, USER);

    expect(images.cleanupUnreferenced).toHaveBeenCalledWith(['/uploads/research/r.png'], USER);
  });

  it('approach 图片协议大小写不敏感：HTTPS:// 放行、相对路径仍拒', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9,
      { approach: '![图](HTTPS://x.test/a.png)', confirmedSource: true }, USER))
      .resolves.toBeDefined();
    await expect(svc.update(9,
      { approach: '![图](IMAGES/a.png)', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('options 无实际变化 → 400/1001（旧值是同一 JSON）', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9, {
      options: [{ label: 'A', text: '甲' }], confirmedSource: true,
    }, USER)).rejects.toMatchObject({ status: 400 });
  });

  it('五字段全缺省 → 400/1001', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9, { confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('只改私有资料：写 material_text、审计记前后值，不置 answer_verified', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ material_text: '旧私有资料' })),
    }));
    const res = await svc.update(9, { materialText: '新私有资料', confirmedSource: true }, USER);

    expect(repo.updateWithAudit).toHaveBeenCalledWith(9,
      { material_text: '新私有资料' }, false,
      expect.objectContaining({
        beforeJson: { material_text: '旧私有资料' },
        afterJson: { material_text: '新私有资料' },
      }));
    expect(res.question.answerVerified).toBe(false);
  });

  it('私有资料传 null 或全空白 → 写 SQL NULL 清空', async () => {
    for (const materialText of [null, '   \n  ']) {
      const { svc, repo } = mkSvc(mkRepo({
        findById: vi.fn().mockResolvedValue(fullRow({ material_text: '旧私有资料' })),
      }));
      await svc.update(9, { materialText, confirmedSource: true }, USER);
      expect(repo.updateWithAudit).toHaveBeenCalledWith(9,
        { material_text: null }, false, expect.anything());
    }
  });

  it('私有资料原本为空也可补录：null → 文本', async () => {
    const { svc, repo } = mkSvc();
    await svc.update(9, { materialText: '补录的私有资料', confirmedSource: true }, USER);
    expect(repo.updateWithAudit).toHaveBeenCalledWith(9,
      { material_text: '补录的私有资料' }, false,
      expect.objectContaining({
        beforeJson: { material_text: null },
        afterJson: { material_text: '补录的私有资料' },
      }));
  });

  it('私有资料与旧值相同 → 无变更，400/1001', async () => {
    const { svc } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ material_text: '同一段' })),
    }));
    await expect(svc.update(9, { materialText: '同一段', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('私有资料里移除的教研图进清理批次；其它字段的图不受影响', async () => {
    const images = mkImages();
    const repo = mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({
        material_text: '私有 ![a](/uploads/research/private.png)',
        content: '题干 ![b](/uploads/research/stem.png)',
      })),
    });
    const { svc } = mkSvc(repo, images);

    await svc.update(9, { materialText: '私有', confirmedSource: true }, USER);

    expect(images.cleanupUnreferenced).toHaveBeenCalledWith(['/uploads/research/private.png'], USER);
  });

  it('可改题型：type 进变更集与审计，answer_verified 保持原值', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({ type: 'true_false', answer_verified: 1 })),
    }));
    const res = await svc.update(9, { type: 'short_answer', confirmedSource: true }, USER);

    expect(repo.updateWithAudit).toHaveBeenCalledWith(9, { type: 'short_answer' }, false,
      expect.objectContaining({
        beforeJson: { type: 'true_false' }, afterJson: { type: 'short_answer' },
      }));
    expect(res.changedFields).toEqual(['type']);
    expect(res.question.answerVerified).toBe(true);
  });

  it('题型没变 → 不进变更集（与旧值相同即无变更）', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9, { type: 'choice', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('白名单外题型 → 400/1001', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(9, { type: 'essay', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('题目不存在 → 404', async () => {
    const { svc } = mkSvc(mkRepo({ findById: vi.fn().mockResolvedValue(null) }));
    await expect(svc.update(9, dto, USER)).rejects.toMatchObject({ status: 404 });
  });

  it('id 非正整数 → 400/1001', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(0, dto, USER)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('审计条目携带 paperId / note / 操作者身份', async () => {
    const { svc, repo } = mkSvc();
    await svc.update(9, dto, USER);
    const audit = repo.updateWithAudit.mock.calls[0][3];
    expect(audit).toMatchObject({
      action: 'question.update', targetType: 'question', targetId: 9, paperId: 42,
      actorId: 7, actorRole: 'researcher', actorName: '教研员',
      note: '对照原卷第3题改正',
    });
    expect(repo.findPaperIdByQuestion).toHaveBeenCalledWith(9);
  });

  it('图片差集 OLD−NEW：commit 后清理，失败只记日志不回滚', async () => {
    const images = mkImages({
      cleanupUnreferenced: vi.fn().mockResolvedValue({ deleted: 1, skipped: 0 }),
    });
    const repo = mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({
        content: '旧 ![图](/uploads/research/removed.png) 题',
      })),
    });
    const { svc } = mkSvc(repo, images);

    const res = await svc.update(9, { content: '新题', confirmedSource: true }, USER);

    expect(images.cleanupUnreferenced).toHaveBeenCalledWith(['/uploads/research/removed.png'], USER);
    expect(res.deletedImages).toBe(1);
    expect(res.changedFields).toEqual(['content']);
  });

  it('cleanupUnreferenced 抛错不破坏 PATCH 结果', async () => {
    const images = mkImages({
      cleanupUnreferenced: vi.fn().mockRejectedValue(new Error('unlink failed')),
    });
    const repo = mkRepo({
      findById: vi.fn().mockResolvedValue(fullRow({
        content: '旧 ![图](/uploads/research/removed.png) 题',
      })),
    });
    const { svc } = mkSvc(repo, images);

    const res = await svc.update(9, { content: '新题', confirmedSource: true }, USER);
    expect(res.changedFields).toEqual(['content']);
    expect(res.deletedImages).toBe(0);
  });
});

describe('UpdateQuestionSchema (parseBody)', () => {
  it('type 只收题库白名单', () => {
    expect(parseBody(UpdateQuestionSchema, { type: 'short_answer', confirmedSource: true }).type)
      .toBe('short_answer');
    expect(() => parseBody(UpdateQuestionSchema, { type: 'essay', confirmedSource: true }))
      .toThrow(BadRequestException);
  });

  it('confirmedSource=false 被 zod 拒绝 → 400/1001', () => {
    expect(() => parseBody(UpdateQuestionSchema, { answer: 'C', confirmedSource: false }))
      .toThrow(BadRequestException);
  });

  it('options 剥 isCorrect', () => {
    const out = parseBody(UpdateQuestionSchema, {
      options: [{ label: 'A', text: '甲', isCorrect: true }], confirmedSource: true,
    });
    expect(out.options).toEqual([{ label: 'A', text: '甲' }]);
  });

  it('approach 相对路径图被拒，绝对路径放行', () => {
    expect(() => parseBody(UpdateQuestionSchema, {
      approach: '![x](images/a.png)', confirmedSource: true,
    })).toThrow(BadRequestException);
    expect(() => parseBody(UpdateQuestionSchema, {
      approach: '![x](/uploads/research/a.png)', confirmedSource: true,
    })).not.toThrow();
  });

  it('options 显式 null 合法；未传仍为 undefined', () => {
    expect(parseBody(UpdateQuestionSchema, { options: null, confirmedSource: true }).options).toBeNull();
    expect(parseBody(UpdateQuestionSchema, { confirmedSource: true }).options).toBeUndefined();
  });

  it('options 超过 10 项被拒', () => {
    const options = Array.from({ length: 11 }, (_, i) => ({ label: String(i), text: 'x' }));
    expect(() => parseBody(UpdateQuestionSchema, { options, confirmedSource: true }))
      .toThrow(BadRequestException);
  });
});
