import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ResearchPaperQuestionsService } from './research-paper-questions.service.js';

const USER = { sub: 7, role: 'researcher', name: '教研员' } as any;

function mkRepo(over: Record<string, any> = {}) {
  return {
    findPaperContext: vi.fn().mockResolvedValue({
      id: 42, subjectId: 1, title: '卷 A', year: 2026, gradeBand: 'junior',
    }),
    findValidKnowledgePointIds: vi.fn().mockImplementation((_sid: number, ids: number[]) => Promise.resolve(ids)),
    createQuestionWithPaper: vi.fn().mockResolvedValue({ questionId: 101 }),
    referenceQuestionsWithPaper: vi.fn().mockResolvedValue({
      added: [{ questionId: 11, questionNo: 4 }],
      skipped: [],
    }),
    removeQuestionFromPaper: vi.fn().mockResolvedValue({
      ok: true, deletedQuestion: false, retainedReason: 'shared', deletedImageUrls: [],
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
