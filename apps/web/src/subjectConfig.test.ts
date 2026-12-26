import { describe, expect, it } from 'vitest';
import {
  getTrainingSubject, isMathLikeSubject, parseSubjectId, selfAssessEligible,
  subjectHomePath, subjectName, TRAINING_SUBJECTS,
  SUBJECT_CHEMISTRY, SUBJECT_CHINESE, SUBJECT_ENGLISH, SUBJECT_MATH, SUBJECT_PHYSICS, SUBJECT_POLITICS,
} from './subjectConfig';

describe('TRAINING_SUBJECTS', () => {
  it('六科按 1/2/3/4/5/9 排列，全部开放', () => {
    expect(TRAINING_SUBJECTS.map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 9]);
    expect(TRAINING_SUBJECTS.filter((s) => !s.enabled)).toEqual([]);
    expect(getTrainingSubject(9)?.badge).toBeUndefined();
  });

  it('物理题型含计算，化学/道法不含', () => {
    const values = (id: number) => (getTrainingSubject(id)?.typeOptions ?? []).map((o) => o.value);
    expect(values(SUBJECT_PHYSICS)).toContain('calculation');
    expect(values(SUBJECT_CHEMISTRY)).not.toContain('calculation');
    expect(values(SUBJECT_POLITICS)).not.toContain('calculation');
  });

  it('专项模式能力位：数学四项，语文再加按板块，其余四科知识点+试卷题号+按题型', () => {
    const modes = (id: number) => getTrainingSubject(id)?.targetedModes;
    expect(modes(SUBJECT_MATH)).toEqual(['kp', 'model', 'paper', 'type']);
    expect(modes(SUBJECT_CHINESE)).toEqual(['kp', 'paper', 'type', 'section']);
    expect([
      SUBJECT_ENGLISH, SUBJECT_PHYSICS, SUBJECT_CHEMISTRY, SUBJECT_POLITICS,
    ].map(modes)).toEqual([
      ['kp', 'paper', 'type'], ['kp', 'paper', 'type'],
      ['kp', 'paper', 'type'], ['kp', 'paper', 'type'],
    ]);
  });

  it('数学题型含四类综合题（几综/代综/新定义/圆综）', () => {
    const values = (getTrainingSubject(SUBJECT_MATH)?.typeOptions ?? []).map((o) => o.value);
    expect(values).toEqual([
      '', 'choice', 'fill_blank', 'true_false', 'short_answer', 'proof', 'calculation',
      'geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis',
    ]);
    const labels = (getTrainingSubject(SUBJECT_MATH)?.typeOptions ?? []).map((o) => o.label);
    expect(labels).toEqual(expect.arrayContaining(['几综', '代综', '新定义', '圆综']));
  });

  it('物理多选 / 化学道法判断进入题型配置', () => {
    const values = (id: number) => (getTrainingSubject(id)?.typeOptions ?? []).map((o) => o.value);
    expect(values(SUBJECT_PHYSICS)).toEqual([
      '', 'choice', 'multi_choice', 'fill_blank', 'short_answer', 'calculation',
    ]);
    expect(values(SUBJECT_CHEMISTRY)).toContain('true_false');
    expect(values(SUBJECT_POLITICS)).toContain('true_false');
  });
});

describe('学科辅助函数', () => {
  it('parseSubjectId 识别 4/5/9，未知回落数学', () => {
    expect(parseSubjectId('4')).toBe(4);
    expect(parseSubjectId('5')).toBe(5);
    expect(parseSubjectId('9')).toBe(9);
    expect(parseSubjectId('6')).toBe(SUBJECT_MATH);
    expect(parseSubjectId(null)).toBe(SUBJECT_MATH);
  });

  it('subjectName', () => {
    expect(subjectName(SUBJECT_PHYSICS)).toBe('物理');
    expect(subjectName(SUBJECT_CHEMISTRY)).toBe('化学');
    expect(subjectName(SUBJECT_POLITICS)).toBe('道德与法治');
    expect(subjectName(SUBJECT_MATH)).toBe('数学');
  });

  it('subjectHomePath：数学不带参，物理带 subjectId，语文走专项页，英语走四卡页', () => {
    expect(subjectHomePath(SUBJECT_MATH)).toBe('/student/training/home');
    expect(subjectHomePath(SUBJECT_CHINESE)).toBe('/student/training/chinese/special');
    expect(subjectHomePath(SUBJECT_ENGLISH)).toBe('/student/training/home?subjectId=3');
    expect(subjectHomePath(SUBJECT_PHYSICS)).toBe('/student/training/home?subjectId=4');
  });

  it('isMathLikeSubject：1/4/5 true，2/3/9 false', () => {
    expect([1, 2, 3, 4, 5, 9].map(isMathLikeSubject)).toEqual([true, false, false, true, true, false]);
  });
});

describe('selfAssessEligible（闸门③）', () => {
  it('数学只放 short_answer/proof 与四类综合题', () => {
    expect(selfAssessEligible(SUBJECT_MATH, 'short_answer')).toBe(true);
    expect(selfAssessEligible(SUBJECT_MATH, 'proof')).toBe(true);
    for (const t of ['geometry_synthesis', 'algebra_synthesis', 'new_definition', 'circle_synthesis']) {
      expect(selfAssessEligible(SUBJECT_MATH, t)).toBe(true);
    }
    expect(selfAssessEligible(SUBJECT_MATH, 'fill_blank')).toBe(false);
    expect(selfAssessEligible(SUBJECT_MATH, 'calculation')).toBe(false);
  });

  it('非数学学科非客观题全部走自评（含语文填空）', () => {
    expect(selfAssessEligible(SUBJECT_CHINESE, 'fill_blank')).toBe(true);
    expect(selfAssessEligible(SUBJECT_CHEMISTRY, 'fill_blank')).toBe(true);
    expect(selfAssessEligible(SUBJECT_PHYSICS, 'calculation')).toBe(true);
    expect(selfAssessEligible(SUBJECT_POLITICS, 'short_answer')).toBe(true);
  });

  it('客观题任何学科都不自评', () => {
    for (const id of [1, 2, 3, 4, 5, 9]) {
      expect(selfAssessEligible(id, 'choice')).toBe(false);
      expect(selfAssessEligible(id, 'multi_choice')).toBe(false);
      expect(selfAssessEligible(id, 'true_false')).toBe(false);
    }
  });

  it('物理多选走客观题闸门，不弹自评', () => {
    expect(selfAssessEligible(SUBJECT_PHYSICS, 'multi_choice')).toBe(false);
  });
});

describe('学科配置驱动页面差异', () => {
  it('英语入口落到四卡页且题型按库内实际类型', () => {
    const s = getTrainingSubject(SUBJECT_ENGLISH)!;
    expect(s.homePath).toBe('/student/training/home?subjectId=3');
    expect(s.targetedTaskCode).toBe('en_targeted');
    expect(s.typeOptions.map((o) => o.value)).toEqual(['', 'choice', 'short_answer']);
    expect(s.targetedExtras).toEqual([{
      key: 'vocabulary', label: '背单词', cta: '进入',
      to: '/student/training/english/vocabulary?from=targeted',
    }]);
    expect(s.examListTitle).toBe('英语 · 真题');
    expect(s.errorPracticeTitle).toBe('英语 · 错题练习');
    expect(s.supportsRemediation ?? false).toBe(false);
  });
  it('语文特判迁入配置、数学补偿套题显式开启', () => {
    expect(getTrainingSubject(SUBJECT_CHINESE)!.examListTitle).toBe('语文 · 真题');
    expect(getTrainingSubject(SUBJECT_MATH)!.supportsRemediation).toBe(true);
  });

  it('分段练习开放数学/语文/物理/道法，选题测试仅数学/物理', () => {
    expect([1, 2, 3, 4, 5, 9].filter((id) => getTrainingSubject(id)?.supportsPaperPractice === true))
      .toEqual([1, 2, 4, 9]);
    expect([1, 2, 3, 4, 5, 9].filter((id) => getTrainingSubject(id)?.supportsSelectedExam === true))
      .toEqual([1, 4]);
  });
});
