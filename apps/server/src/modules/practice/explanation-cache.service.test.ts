import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ExplanationCacheService } from './explanation-cache.service.js';

function makeQuestion(over = {} as Partial<{
  id: number; answer: string; approach: string; explanation: string;
  content: string; options: string | null;
  material_text: string | null; material_url: string | null;
}>) {
  return { id: 1, answer: 'B', explanation: '', content: '题干', options: null, ...over } as any;
}

function makeDeps() {
  const questionsRepo = {
    findById: vi.fn(),
    updateExplanation: vi.fn().mockResolvedValue(undefined),
    findSubjectCode: vi.fn().mockResolvedValue('math'),
  };
  const explanation = { explain: vi.fn() };
  return { questionsRepo, explanation };
}

describe('ExplanationCacheService', () => {
  let deps: ReturnType<typeof makeDeps>;

  beforeEach(() => {
    deps = makeDeps();
  });

  it('已有解析 -> 什么都不做', async () => {
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ explanation: '已有' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(deps.explanation.explain).not.toHaveBeenCalled();
    expect(deps.questionsRepo.updateExplanation).not.toHaveBeenCalled();
  });

  it('长答案（≥100 字符）也走 LLM 生成，不再把参考答案直接当解析', async () => {
    const longAnswer = 'x'.repeat(100);
    deps.explanation.explain.mockResolvedValue({ content: '标准题解', mode: 'solution' });
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion({ answer: longAnswer }));
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: longAnswer }));
    const result = await svc.waitExplanation(1, 5000);
    expect(result).toBe('标准题解');
    expect(deps.explanation.explain).toHaveBeenCalledTimes(1);
    expect(deps.questionsRepo.updateExplanation).toHaveBeenCalledWith(1, '标准题解');
  });

  it('短答案 -> 调 LLM 生成并入库', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '标准题解', mode: 'solution' });
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    const result = await svc.waitExplanation(1, 5000);
    expect(result).toBe('标准题解');
    expect(deps.explanation.explain).toHaveBeenCalledTimes(1);
    expect(deps.questionsRepo.updateExplanation).toHaveBeenCalledWith(1, '标准题解');
  });

  it('选择题：把选项和真实学科一起交给模型（不给选项它只能顺着答案编）', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '题解', mode: 'solution' });
    deps.questionsRepo.findSubjectCode.mockResolvedValue('physics');
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion({
      content: '在国际单位制中，电阻的单位是',
      answer: 'C',
      options: JSON.stringify([
        { label: 'A', text: '安培(A)' },
        { label: 'B', text: '伏特(V)' },
        { label: 'C', text: '欧姆(Ω)' },
        { label: 'D', text: '库仑(C)' },
      ]),
    }));
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'C' }));
    await svc.waitExplanation(1, 5000);

    const req = deps.explanation.explain.mock.calls[0][0];
    expect(req.question.options).toEqual([
      { label: 'A', text: '安培(A)' },
      { label: 'B', text: '伏特(V)' },
      { label: 'C', text: '欧姆(Ω)' },
      { label: 'D', text: '库仑(C)' },
    ]);
    expect(req.question.content).toBe('在国际单位制中，电阻的单位是');
    // 2026-11-01：物化道各自成档（此前共用 math），路由与提示词角色都按真实学科
    expect(req.subject).toBe('physics');
    expect(req.subjectLabel).toBe('物理');
  });

  it('material_url 指向整篇素材时读文件拼进 question.material（Task 9）', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '题解', mode: 'solution' });
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion({
      material_text: '题中素材',
      material_url: 'materials/chinese/a/content.md',
    }));
    const materialDoc = { getText: vi.fn().mockResolvedValue('## 醉翁亭记') };
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any, materialDoc as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    await svc.waitExplanation(1, 5000);

    expect(materialDoc.getText).toHaveBeenCalledWith('materials/chinese/a/content.md');
    const req = deps.explanation.explain.mock.calls[0][0];
    expect(req.question.material).toContain('## 醉翁亭记');
    expect(req.question.material).toContain('题中素材');
  });

  it('options 是坏 JSON -> 当没有选项，不影响生成', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '题解', mode: 'solution' });
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion({ options: '{不是 JSON' }));
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    await svc.waitExplanation(1, 5000);
    expect(deps.explanation.explain.mock.calls[0][0].question.options).toBeUndefined();
  });

  it('生成失败 -> 不入库，返回 null', async () => {
    deps.explanation.explain.mockRejectedValue(new Error('LLM 挂了'));
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    const result = await svc.waitExplanation(1, 5000);
    expect(result).toBeNull();
    expect(deps.questionsRepo.updateExplanation).not.toHaveBeenCalled();
  });

  it('同题并发去重：两次 ensure 只生成一次', async () => {
    let resolve!: (v: any) => void;
    deps.explanation.explain.mockImplementation(() => new Promise((r) => { resolve = r; }));
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(deps.explanation.explain).toHaveBeenCalledTimes(1);
    resolve({ content: '题解', mode: 'solution' });
    await svc.waitExplanation(1, 5000);
  });

  it('readExplanations：DB 有就给、没有（含空白）给 null；不触发新生成', async () => {
    deps.questionsRepo.findById
      .mockResolvedValueOnce(makeQuestion({ explanation: '已有', approach: '先分析' }))
      .mockResolvedValueOnce(makeQuestion({ approach: '先建模' }))
      .mockResolvedValueOnce(makeQuestion({ explanation: '   ', approach: '   ' }));
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    const out = await svc.readExplanations([1, 2, 3]);
    expect(out).toEqual({
      explanations: { 1: '已有', 2: null, 3: null },
      approaches: { 1: '先分析', 2: '先建模', 3: null },
    });
    expect(deps.explanation.explain).not.toHaveBeenCalled(); // 批量只读，不生成
  });

  it('readExplanations：在途生成不等待（结果页不能被题解生成挡住）', async () => {
    deps.explanation.explain.mockImplementation(() => new Promise(() => {})); // 永不返回
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' })); // 触发在途生成
    await new Promise((r) => setTimeout(r, 0));

    // 旧行为会在这里等满超时；新口径必须立即返回 null
    await expect(svc.readExplanations([1])).resolves.toEqual({
      explanations: { 1: null },
      approaches: { 1: null },
    });
    expect(deps.explanation.explain).toHaveBeenCalledTimes(1);
  });

  it('waitExplanation：无在途且无解析 -> 重新触发生成', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '补的题解', mode: 'solution' });
    deps.questionsRepo.findById
      .mockResolvedValueOnce(makeQuestion()) // waitExplanation 首查
      .mockResolvedValueOnce(makeQuestion()); // generate 内查
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    const result = await svc.waitExplanation(1, 5000);
    expect(result).toBe('补的题解');
    expect(deps.explanation.explain).toHaveBeenCalledTimes(1);
  });

  it('缓存生成显式传 modelKey=local（不受 explanation 云端路由影响）', async () => {
    deps.explanation.explain.mockResolvedValue({ content: '题解', mode: 'solution' });
    deps.questionsRepo.findById.mockResolvedValue(makeQuestion());
    const svc = new ExplanationCacheService(deps.questionsRepo as any, deps.explanation as any);
    svc.ensureExplanation(makeQuestion({ answer: 'B' }));
    await svc.waitExplanation(1, 5000);
    expect(deps.explanation.explain).toHaveBeenCalledWith(expect.anything(), { modelKey: 'local' });
  });
});
