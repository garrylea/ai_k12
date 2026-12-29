import { describe, expect, it } from 'vitest';
import { nextBatchDefaultMinutes } from './paperPracticeDuration';

const questions = [
  { questionNo: 12, subNo: 0, type: 'proof' },
  { questionNo: 12, subNo: 1, type: 'proof' },
  { questionNo: 26, subNo: 0, type: 'choice' },
  { questionNo: 27, subNo: 0, type: 'new_definition' },
];

describe('nextBatchDefaultMinutes', () => {
  it('同题号多小问只计一次，按题号升序取接下来 batchSize 组', () => {
    expect(nextBatchDefaultMinutes(questions, 1, 0)).toBe(15);
    expect(nextBatchDefaultMinutes(questions, 2, 0)).toBe(20);
    expect(nextBatchDefaultMinutes(questions, 3, 0)).toBe(45);
  });

  it('跳过已完成的前 completedGroupCount 组', () => {
    expect(nextBatchDefaultMinutes(questions, 1, 1)).toBe(5);
    expect(nextBatchDefaultMinutes(questions, 2, 1)).toBe(30);
  });

  it('同题号小问题型不同取最长', () => {
    expect(nextBatchDefaultMinutes([
      { questionNo: 1, subNo: 0, type: 'choice' },
      { questionNo: 1, subNo: 1, type: 'proof' },
    ], 1, 0)).toBe(15);
  });

  it('空题单兜底 10 分钟', () => {
    expect(nextBatchDefaultMinutes([], 1, 0)).toBe(10);
  });
});
