import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ResearchPaperQuestionsService, CreateQuestionSchema } from './research-paper-questions.service.js';
import { parseBody } from './research-questions.service.js';

const USER = { sub: 7, role: 'researcher', name: '教研员' } as any;

const OLD_QUESTION = {
  id: 9,
  subject_id: 1,
  type: 'choice',
  answer: 'D',
  answer_verified: 0,
  content_hash: 'abc',
  content: '旧题干',
  options: '[{"label":"A","text":"甲"}]',
  explanation: '旧解析',
  approach: '旧思路',
  material_text: null,
  material_url: null,
};

function mkRepo(over: Record<string, any> = {}) {
  return {
    findPaperContext: vi.fn().mockResolvedValue({
      id: 42, subjectId: 1, title: '卷 A', year: 2026, gradeBand: 'junior',
    }),
    findById: vi.fn().mockResolvedValue(OLD_QUESTION),
    findKnowledgePointIds: vi.fn().mockResolvedValue([3]),
    findValidKnowledgePointIds: vi.fn().mockImplementation((_sid: number, ids: number[]) => Promise.resolve(ids)),
    findModelTags: vi.fn().mockResolvedValue([]),
    createQuestionWithPaper: vi.fn().mockResolvedValue({ questionId: 101 }),
    referenceQuestionsWithPaper: vi.fn().mockResolvedValue({
      added: [{ questionId: 11, questionNo: 4 }],
      skipped: [],
    }),
    removeQuestionFromPaper: vi.fn().mockResolvedValue({
      ok: true, deletedQuestion: false, retainedReason: 'shared', deletedImageUrls: [],
    }),
    updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
      ok: true, questionId: 201, cloned: true,
    }),
    forkQuestionInPaper: vi.fn().mockResolvedValue({
      ok: true, questionId: 201, cloned: true,
    }),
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
    svc: new ResearchPaperQuestionsService(repo as any, images as any),
    repo,
    images,
  };
}

const createBody = {
  questionNo: 5,
  type: 'choice',
  content: '新题干',
  options: [{ label: 'A', text: '甲' }, { label: 'B', text: '乙' }],
  answer: 'B',
  confirmedSource: true as const,
};

describe('ResearchPaperQuestionsService.create', () => {
  it('新建成功：默认值由仓储写入，入参透传题号/题型/选项 JSON/空字段落 null', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.create(42, {
      ...createBody, explanation: '', approach: '', materialText: '   ', note: '补漏题',
    }, USER);

    expect(res).toEqual({ questionId: 101, questionNo: 5 });
    expect(repo.createQuestionWithPaper).toHaveBeenCalledWith(expect.objectContaining({
      paperId: 42,
      questionNo: 5,
      type: 'choice',
      content: '新题干',
      options: '[{"label":"A","text":"甲"},{"label":"B","text":"乙"}]',
      answer: 'B',
      explanation: null,
      approach: null,
      materialText: null,
      knowledgePointIds: [],
      modelTags: undefined,
      note: '补漏题',
    }));
  });

  it('试卷不存在 → 404', async () => {
    const { svc, repo } = mkSvc(mkRepo({ findPaperContext: vi.fn().mockResolvedValue(null) }));
    await expect(svc.create(999, createBody, USER)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.createQuestionWithPaper).not.toHaveBeenCalled();
  });

  it('知识点重复 / 不属于本学科 → 400', async () => {
    const { svc } = mkSvc();
    await expect(svc.create(42, { ...createBody, knowledgePointIds: [1, 1] }, USER))
      .rejects.toMatchObject({ status: 400 });
    const { svc: svc2 } = mkSvc(mkRepo({
      findValidKnowledgePointIds: vi.fn().mockResolvedValue([1]),
    }));
    await expect(svc2.create(42, { ...createBody, knowledgePointIds: [1, 2] }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('非数学学科传 modelTags → 400', async () => {
    const { svc } = mkSvc(mkRepo({
      findPaperContext: vi.fn().mockResolvedValue({
        id: 42, subjectId: 2, title: '语文卷', year: 2026, gradeBand: 'junior',
      }),
    }));
    await expect(svc.create(42, {
      ...createBody, type: 'short_answer', options: null,
      modelTags: [{ category: 'geometry', model: '' }],
    }, USER)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('数学传 modelTags → 归一化后传仓储，含空数组也传（锁人工决定）', async () => {
    const { svc, repo } = mkSvc();
    await svc.create(42, { ...createBody, modelTags: [] }, USER);
    expect(repo.createQuestionWithPaper).toHaveBeenCalledWith(
      expect.objectContaining({ modelTags: [] }),
    );
  });

  it('confirmedSource 非 true / 题号越界 / 选项格式错 → 400', async () => {
    const { svc } = mkSvc();
    await expect(svc.create(42, { ...createBody, confirmedSource: false }, USER))
      .rejects.toMatchObject({ status: 400 });
    await expect(svc.create(42, { ...createBody, questionNo: 0 }, USER))
      .rejects.toMatchObject({ status: 400 });
    await expect(svc.create(42, { ...createBody, options: [] }, USER))
      .rejects.toMatchObject({ status: 400 });
  });

  it('判重时 options 剥除多余字段', async () => {
    const { svc, repo } = mkSvc();
    await svc.create(42, {
      ...createBody,
      options: [{ label: 'A', text: '甲', isCorrect: true } as any],
    }, USER);
    expect(repo.createQuestionWithPaper).toHaveBeenCalledWith(
      expect.objectContaining({ options: '[{"label":"A","text":"甲"}]' }),
    );
  });
});

describe('ResearchPaperQuestionsService.reference', () => {
  it('透传 questionIds 并返回 added/skipped；试卷不存在 404', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.reference(42, { questionIds: [11, 12] }, USER);
    expect(repo.referenceQuestionsWithPaper).toHaveBeenCalledWith(42, [11, 12], USER);
    expect(res.added).toHaveLength(1);

    const { svc: svc2 } = mkSvc(mkRepo({
      referenceQuestionsWithPaper: vi.fn().mockResolvedValue(null),
    }));
    await expect(svc2.reference(42, { questionIds: [11] }, USER)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('空数组 / 重复 id → 400', async () => {
    const { svc, repo } = mkSvc();
    await expect(svc.reference(42, { questionIds: [] }, USER)).rejects.toMatchObject({ status: 400 });
    await expect(svc.reference(42, { questionIds: [1, 1] }, USER)).rejects.toMatchObject({ status: 400 });
    expect(repo.referenceQuestionsWithPaper).not.toHaveBeenCalled();
  });
});

describe('ResearchPaperQuestionsService.remove', () => {
  it('共享题只解绑：不调图片清理', async () => {
    const { svc, repo, images } = mkSvc();
    const res = await svc.remove(42, 9, USER);
    expect(res).toEqual({
      paperId: 42, questionId: 9, deletedQuestion: false, retainedReason: 'shared', deletedImages: 0,
    });
    expect(repo.removeQuestionFromPaper).toHaveBeenCalledWith(42, 9, USER);
    expect(images.cleanupUnreferenced).not.toHaveBeenCalled();
  });

  it('物理删除题目：commit 后清理收集到的图片 URL，返回 deletedImages', async () => {
    const { svc, images } = mkSvc(
      mkRepo({
        removeQuestionFromPaper: vi.fn().mockResolvedValue({
          ok: true, deletedQuestion: true, retainedReason: null,
          deletedImageUrls: ['/uploads/research/a1b2.png'],
        }),
      }),
      mkImages({ cleanupUnreferenced: vi.fn().mockResolvedValue({ deleted: 1, skipped: 0 }) }),
    );
    const res = await svc.remove(42, 9, USER);
    expect(res).toEqual({
      paperId: 42, questionId: 9, deletedQuestion: true, retainedReason: null, deletedImages: 1,
    });
    expect(images.cleanupUnreferenced).toHaveBeenCalledWith(['/uploads/research/a1b2.png'], USER);
  });

  it('图片清理失败只吞掉：仍返回删除成功、deletedImages=0', async () => {
    const { svc } = mkSvc(
      mkRepo({
        removeQuestionFromPaper: vi.fn().mockResolvedValue({
          ok: true, deletedQuestion: true, retainedReason: null,
          deletedImageUrls: ['/uploads/research/a1b2.png'],
        }),
      }),
      mkImages({ cleanupUnreferenced: vi.fn().mockRejectedValue(new Error('disk')) }),
    );
    const res = await svc.remove(42, 9, USER);
    expect(res.deletedQuestion).toBe(true);
    expect(res.deletedImages).toBe(0);
  });

  it('被引用题保留 → retainedReason=referenced', async () => {
    const { svc, images } = mkSvc(mkRepo({
      removeQuestionFromPaper: vi.fn().mockResolvedValue({
        ok: true, deletedQuestion: false, retainedReason: 'referenced', deletedImageUrls: [],
      }),
    }));
    const res = await svc.remove(42, 9, USER);
    expect(res.retainedReason).toBe('referenced');
    expect(images.cleanupUnreferenced).not.toHaveBeenCalled();
  });

  it('试卷不存在 / 题目不在本卷 → 404；非法 id → 400', async () => {
    const { svc } = mkSvc(mkRepo({
      removeQuestionFromPaper: vi.fn().mockResolvedValue({ ok: false, reason: 'paper_not_found' }),
    }));
    await expect(svc.remove(42, 9, USER)).rejects.toBeInstanceOf(NotFoundException);
    const { svc: svc2 } = mkSvc(mkRepo({
      removeQuestionFromPaper: vi.fn().mockResolvedValue({ ok: false, reason: 'link_not_found' }),
    }));
    await expect(svc2.remove(42, 9, USER)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc2.remove(0, 9, USER)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc2.remove(42, 0, USER)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ResearchPaperQuestionsService.update（写时复制编辑）', () => {
  it('共享保存：透传变更/审计并返回副本 id、cloned=true、answerVerified=true', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.update(42, 9, {
      content: '新题干', confirmedSource: true, note: '改编',
    }, USER);

    expect(repo.updateQuestionInPaperWithAudit).toHaveBeenCalledWith({
      paperId: 42,
      questionId: 9,
      fields: { content: '新题干' },
      markVerified: false,
      tagChanges: undefined,
      sharedEditMode: 'clone',
      audit: {
        actor: USER,
        note: '改编',
        beforeJson: { content: '旧题干' },
        afterJson: { content: '新题干' },
      },
    });
    expect(res).toEqual({
      questionId: 201,
      cloned: true,
      question: { id: 201, answerVerified: true, content: '新题干' },
      changedFields: ['content'],
      deletedImages: 0,
    });
  });

  it.each([
    ['题干', { content: '新题干' }, { content: '新题干' }],
    ['选项', { options: [{ label: 'A', text: '乙' }] }, { options: '[{"label":"A","text":"乙"}]' }],
    ['答案', { answer: 'A' }, { answer: 'A' }],
    ['解析', { explanation: '新解析' }, { explanation: '新解析' }],
    ['思路', { approach: '新思路' }, { approach: '新思路' }],
    ['题型', { type: 'short_answer' }, { type: 'short_answer' }],
    ['私有资料', { materialText: '新私有资料' }, { material_text: '新私有资料' }],
  ] as Array<[string, Record<string, unknown>, Record<string, string | null>]>)(
    '共享题只改%s → 对应字段进 changes，cloned=true 且返回副本 id',
    async (_label, patch, expectedFields) => {
      const { svc, repo } = mkSvc();
      const res = await svc.update(42, 9, { ...patch, confirmedSource: true }, USER);

      expect(repo.updateQuestionInPaperWithAudit).toHaveBeenCalledWith(expect.objectContaining({
        fields: expectedFields,
      }));
      expect(res.cloned).toBe(true);
      expect(res.questionId).toBe(201);
    },
  );

  it('共享题只改模型标签 → tagChanges 写 manual 标签、cloned=true', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.update(42, 9, {
      modelTags: [{ category: 'geometry_synthesis', model: 'median_doubling' }],
      confirmedSource: true,
    }, USER);

    expect(repo.updateQuestionInPaperWithAudit).toHaveBeenCalledWith(expect.objectContaining({
      fields: {},
      tagChanges: {
        modelTags: [{
          category: 'geometry_synthesis',
          categoryName: '几何综合',
          model: 'median_doubling',
          modelName: '倍长中线',
        }],
      },
    }));
    expect(res.cloned).toBe(true);
    expect(res.questionId).toBe(201);
    expect(res.question.modelTags).toEqual([
      { category: 'geometry_synthesis', model: 'median_doubling' },
    ]);
  });

  it('sharedEditMode=update_original 透传仓储；非法取值 → 400', async () => {
    const { svc, repo } = mkSvc();
    await svc.update(42, 9, {
      answer: 'A', confirmedSource: true, sharedEditMode: 'update_original',
    }, USER);
    expect(repo.updateQuestionInPaperWithAudit).toHaveBeenCalledWith(expect.objectContaining({
      sharedEditMode: 'update_original',
    }));

    await expect(svc.update(42, 9, {
      answer: 'A', confirmedSource: true, sharedEditMode: 'bad',
    }, USER)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('独占保存：cloned=false、id 不变，answerVerified 按旧值/是否改 answer', async () => {
    const { svc, repo } = mkSvc(mkRepo({
      updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
        ok: true, questionId: 9, cloned: false,
      }),
    }));
    const res = await svc.update(42, 9, { explanation: '新解析', confirmedSource: true }, USER);
    expect(res).toEqual({
      questionId: 9,
      cloned: false,
      question: { id: 9, answerVerified: false, explanation: '新解析' },
      changedFields: ['explanation'],
      deletedImages: 0,
    });

    const { svc: svc2 } = mkSvc(mkRepo({
      updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
        ok: true, questionId: 9, cloned: false,
      }),
    }));
    const res2 = await svc2.update(42, 9, { answer: 'A', confirmedSource: true }, USER);
    expect(res2.question.answerVerified).toBe(true);
  });

  it('知识点/模型标签变更进 tagChanges 与返回体', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.update(42, 9, {
      knowledgePointIds: [5, 3], confirmedSource: true,
    }, USER);
    expect(repo.updateQuestionInPaperWithAudit).toHaveBeenCalledWith(expect.objectContaining({
      fields: {},
      tagChanges: { knowledgePointIds: [3, 5] },
    }));
    expect(res.changedFields).toEqual(['knowledgePointIds']);
    expect(res.question.knowledgePointIds).toEqual([3, 5]);
  });
  it('无变更字段 / 知识点重复 / confirmedSource 非 true → 400，且不进仓储事务', async () => {
    const { svc, repo } = mkSvc();
    await expect(svc.update(42, 9, { confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
    await expect(svc.update(42, 9, { knowledgePointIds: [3, 3], confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 400 });
    await expect(svc.update(42, 9, { answer: 'A', confirmedSource: false }, USER))
      .rejects.toMatchObject({ status: 400 });
    expect(repo.updateQuestionInPaperWithAudit).not.toHaveBeenCalled();
  });

  it('题目不存在 → 404，不进仓储事务', async () => {
    const { svc, repo } = mkSvc(mkRepo({ findById: vi.fn().mockResolvedValue(null) }));
    await expect(svc.update(42, 9, { answer: 'A', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status: 404 });
    expect(repo.updateQuestionInPaperWithAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['paper_not_found', 404, '试卷不存在：42'],
    ['link_not_found', 404, '题目不在本卷'],
    ['question_not_found', 404, '题目不存在'],
  ] as const)('仓储 %s → %i「%s」', async (reason, status, message) => {
    const { svc } = mkSvc(mkRepo({
      updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({ ok: false, reason }),
    }));
    await expect(svc.update(42, 9, { answer: 'A', confirmedSource: true }, USER))
      .rejects.toMatchObject({ status, message });
  });

  it('在途会话门禁 → 409 / code 4202 + 明确文案', async () => {
    const { svc } = mkSvc(mkRepo({
      updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
        ok: false, reason: 'in_flight_sessions',
      }),
    }));
    await expect(svc.update(42, 9, { answer: 'A', confirmedSource: true }, USER))
      .rejects.toMatchObject({
        status: 409,
        response: {
          code: 4202,
          message: '本卷存在未交卷的考试或未完成的分段练习，暂不能在本卷生成副本；请先交卷或完成练习后再试',
        },
      });
  });

  it('commit 后清理图片差集；清理失败只吞掉 deletedImages=0', async () => {
    const oldWithImg = { ...OLD_QUESTION, content: '旧 ![图](/uploads/research/removed.png)' };
    const { svc, images } = mkSvc(
      mkRepo({
        findById: vi.fn().mockResolvedValue(oldWithImg),
        updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
          ok: true, questionId: 9, cloned: false,
        }),
      }),
      mkImages({ cleanupUnreferenced: vi.fn().mockResolvedValue({ deleted: 1, skipped: 0 }) }),
    );
    const res = await svc.update(42, 9, { content: '新题', confirmedSource: true }, USER);
    expect(images.cleanupUnreferenced).toHaveBeenCalledWith(['/uploads/research/removed.png'], USER);
    expect(res.deletedImages).toBe(1);

    const { svc: svc2 } = mkSvc(
      mkRepo({
        findById: vi.fn().mockResolvedValue(oldWithImg),
        updateQuestionInPaperWithAudit: vi.fn().mockResolvedValue({
          ok: true, questionId: 9, cloned: false,
        }),
      }),
      mkImages({ cleanupUnreferenced: vi.fn().mockRejectedValue(new Error('disk')) }),
    );
    const res2 = await svc2.update(42, 9, { content: '新题', confirmedSource: true }, USER);
    expect(res2.deletedImages).toBe(0);
    expect(res2.changedFields).toEqual(['content']);
  });

  it('非法 id → 400', async () => {
    const { svc } = mkSvc();
    await expect(svc.update(0, 9, { answer: 'A', confirmedSource: true }, USER))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.update(42, 0, { answer: 'A', confirmedSource: true }, USER))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ResearchPaperQuestionsService.fork', () => {
  it('共享题 → 返回副本 id 与 cloned=true', async () => {
    const { svc, repo } = mkSvc();
    const res = await svc.fork(42, 9, USER);
    expect(repo.forkQuestionInPaper).toHaveBeenCalledWith(42, 9, USER);
    expect(res).toEqual({ questionId: 201, cloned: true });
  });

  it('非共享幂等返回 cloned=false；404/409 映射；非法 id 400', async () => {
    const { svc } = mkSvc(mkRepo({
      forkQuestionInPaper: vi.fn().mockResolvedValue({ ok: true, questionId: 9, cloned: false }),
    }));
    expect(await svc.fork(42, 9, USER)).toEqual({ questionId: 9, cloned: false });

    for (const [reason, message] of [
      ['paper_not_found', '试卷不存在：42'],
      ['link_not_found', '题目不在本卷'],
      ['question_not_found', '题目不存在'],
    ] as const) {
      const { svc: s } = mkSvc(mkRepo({
        forkQuestionInPaper: vi.fn().mockResolvedValue({ ok: false, reason }),
      }));
      await expect(s.fork(42, 9, USER)).rejects.toMatchObject({ status: 404, message });
    }
    const { svc: s409 } = mkSvc(mkRepo({
      forkQuestionInPaper: vi.fn().mockResolvedValue({ ok: false, reason: 'in_flight_sessions' }),
    }));
    await expect(s409.fork(42, 9, USER)).rejects.toMatchObject({
      status: 409, response: { code: 4202 },
    });
    await expect(svc.fork(0, 9, USER)).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.fork(42, 0, USER)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('CreateQuestionSchema 五字段上限 50000', () => {
  const base = { questionNo: 1, type: 'short_answer', content: '题干', answer: '答案', confirmedSource: true };

  it('50000 字符通过，50001 字符被拒', () => {
    const ok = 'a'.repeat(50000);
    const tooLong = 'a'.repeat(50001);
    for (const field of ['answer', 'content', 'explanation', 'approach', 'materialText']) {
      expect(() => parseBody(CreateQuestionSchema, { ...base, [field]: ok })).not.toThrow();
      expect(() => parseBody(CreateQuestionSchema, { ...base, [field]: tooLong }))
        .toThrow(BadRequestException);
    }
  });
});
