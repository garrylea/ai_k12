import { describe, it, expect, vi } from 'vitest';
import { TrainingController } from './training.controller';

function makeController() {
  const service = { getHint: vi.fn().mockResolvedValue({ hint: '提示' }) };
  const events = { track: vi.fn() };
  // events 是 @Optional 第 5 参：既有测试文件用 4 参构造，这里显式传第 5 参以断言埋点。
  return {
    controller: new TrainingController(service as never, {} as never, {} as never, {} as never, events as never),
    service,
    events,
  };
}

const USER = { sub: 7, role: 'student' as const };

describe('TrainingController.hint — 埋点（hint_requested）', () => {  it('track 收到 event=hint_requested、module=null、refId=questionId；照常透传 service', async () => {
    const { controller, service, events } = makeController();
    await controller.hint({ questionId: 42 }, USER);

    expect(events.track).toHaveBeenCalledTimes(1);
    expect(events.track).toHaveBeenCalledWith(expect.objectContaining({
      event: 'hint_requested',
      source: 'server',
      studentId: 7,
      module: null,
      refType: 'question',
      refId: 42,
    }));
    expect(service.getHint).toHaveBeenCalledWith({ questionId: 42 });
  });
});

describe('TrainingController.startTargetedPractice — 学科任务码（cn_targeted / math_targeted）', () => {
  function makeTargetedController(allowed: string[]) {
    const service = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(allowed) };
    const controller = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    return { controller, service, pointRulesService };
  }

  it('语文（subjectId=2）按 cn_targeted 校验档位，service 收到原学科', async () => {
    const { controller, service, pointRulesService } = makeTargetedController(['1', '3', '5', '10']);
    await controller.startTargetedPractice({ subjectId: 2, kpId: 112, type: null, count: 5 }, USER);

    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'cn_targeted');
    expect(service.startTargetedPractice).toHaveBeenCalledWith(expect.objectContaining({ subjectId: 2, count: 5 }));
  });

  it('数学（subjectId=1）仍按 math_targeted；档位越界 400', async () => {
    const { controller, pointRulesService } = makeTargetedController(['1', '3', '5', '10']);
    await expect(
      controller.startTargetedPractice({ subjectId: 1, kpId: 3, type: null, count: 7 }, USER),
    ).rejects.toThrow('题量仅允许');
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'math_targeted');
  });

  it('物理（subjectId=4）按 physics_targeted 校验档位', async () => {
    const { controller, pointRulesService } = makeTargetedController(['1', '3', '5', '10']);
    await controller.startTargetedPractice({ subjectId: 4, kpId: 900, type: null, count: 5 }, USER);
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'physics_targeted');
  });

  it('化学（subjectId=5）按 chemistry_targeted 校验档位', async () => {
    const { controller, pointRulesService } = makeTargetedController(['1', '3', '5', '10']);
    await controller.startTargetedPractice({ subjectId: 5, kpId: 901, type: null, count: 3 }, USER);
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'chemistry_targeted');
  });
});

describe('TrainingController.getPaperPositions', () => {
  it('透传 subjectId + grade/semester/examType + studentId', async () => {
    const service = { listPaperPositions: vi.fn().mockResolvedValue({ options: [] }) };
    const controller = new TrainingController(service as never, {} as never, {} as never, {} as never);
    await controller.getPaperPositions(1, USER, '初三', 'first', '期末');
    expect(service.listPaperPositions).toHaveBeenCalledWith(7, 1, '初三', 'first', '期末');
  });

  it('缺省 grade/semester/examType 传 null', async () => {
    const service = { listPaperPositions: vi.fn().mockResolvedValue({ options: [] }) };
    const controller = new TrainingController(service as never, {} as never, {} as never, {} as never);
    await controller.getPaperPositions(1, USER, undefined, undefined, undefined);
    expect(service.listPaperPositions).toHaveBeenCalledWith(7, 1, null, null, null);
  });

  it('非法 examType 400', async () => {
    const service = { listPaperPositions: vi.fn().mockResolvedValue({ options: [] }) };
    const controller = new TrainingController(service as never, {} as never, {} as never, {} as never);
    await expect(
      controller.getPaperPositions(1, USER, '初三', 'first', '月考'),
    ).rejects.toThrow('examType 仅允许 全部 | 期中 | 期末 | 模拟一 | 模拟二 | 零模');
  });
});

describe('TrainingController.startTargetedPractice — 试卷题号校验', () => {
  function makeController(allowed = ['1', '2', '3', '5', '10']) {
    const service = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(allowed) };
    return {
      controller: new TrainingController(service as never, {} as never, {} as never, pointRulesService as never),
      service,
      pointRulesService,
    };
  }

  it('三选一互斥：paper 字段与 kpId 同给 400', async () => {
    const { controller } = makeController();
    await expect(controller.startTargetedPractice({
      subjectId: 1, kpId: 3, grade: '初三', semester: 'first', paperQuestionNo: 24, type: null, count: 2,
    }, USER)).rejects.toThrow('三选一');
  });

  it('缺 grade/semester 400；type 非 null 400；semester 非法 400', async () => {
    const { controller } = makeController();
    await expect(controller.startTargetedPractice({
      subjectId: 1, grade: '初三', paperQuestionNo: 24, type: null, count: 2,
    }, USER)).rejects.toThrow('必须同时出现');

    await expect(controller.startTargetedPractice({
      subjectId: 1, grade: '初三', semester: 'first', paperQuestionNo: 24, type: 'choice', count: 2,
    }, USER)).rejects.toThrow('试卷题号不支持题型筛选');

    await expect(controller.startTargetedPractice({
      subjectId: 1, grade: '初三', semester: 'third', paperQuestionNo: 24, type: null, count: 2,
    }, USER)).rejects.toThrow('semester 仅允许 first | second');
  });

  it('非数学试卷题号不再 400：按该学科任务码校验档位并透传 paperPosition', async () => {
    const { controller, service, pointRulesService } = makeController();
    await controller.startTargetedPractice({
      subjectId: 4, grade: '初三', semester: 'first', paperQuestionNo: 24, type: null, count: 2,
    }, USER);
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'physics_targeted');
    expect(service.startTargetedPractice).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 4,
      paperPosition: { grade: '初三', semester: 'first', examType: '全部', questionNo: 24 },
      type: null,
      count: 2,
    }));
  });

  it('合法请求透传 paperPosition、type 归一为 null', async () => {
    const { controller, service } = makeController();
    await controller.startTargetedPractice({
      subjectId: 1, grade: '初三', semester: 'first', paperQuestionNo: 24, type: null, count: 2,
    }, USER);
    expect(service.startTargetedPractice).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 1,
      paperPosition: { grade: '初三', semester: 'first', examType: '全部', questionNo: 24 },
      type: null,
      count: 2,
    }));
  });

  it('试卷题号模式透传考试阶段，非法阶段 400', async () => {
    const { controller, service } = makeController();
    await controller.startTargetedPractice({
      subjectId: 1, grade: '初三', semester: 'first', examType: '期末',
      paperQuestionNo: 24, type: null, count: 2,
    }, USER);
    expect(service.startTargetedPractice).toHaveBeenCalledWith(expect.objectContaining({
      paperPosition: {
        grade: '初三', semester: 'first', examType: '期末', questionNo: 24,
      },
    }));

    await expect(controller.startTargetedPractice({
      subjectId: 1, grade: '初三', semester: 'first', examType: '月考',
      paperQuestionNo: 24, type: null, count: 2,
    }, USER)).rejects.toThrow('examType 仅允许 全部 | 期中 | 期末 | 模拟一 | 模拟二 | 零模');
  });
});

describe('TrainingController.judge — paper_practice 来源', () => {
  it('uses the owned paper-practice session as the authoritative context', async () => {
    const service = {
      judgeTraining: vi.fn().mockResolvedValue({ isCorrect: true }),
    };
    const paperPractice = {
      resolveJudgeContext: vi.fn().mockResolvedValue({
        sessionId: 77,
        subjectId: 1,
        module: 'math_paper_practice',
        title: '分段练习：A 卷',
        questionCount: 43,
      }),
    };
    const controller = new TrainingController(
      service as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      paperPractice as never,
    );

    await controller.judge({
      questionId: 10,
      subjectId: 1,
      studentAnswer: 'A',
      source: 'paper_practice',
      sessionUid: 'paper-practice:7:12:1',
      questionOrder: 26,
    }, USER);

    expect(paperPractice.resolveJudgeContext).toHaveBeenCalledWith(7, {
      sessionUid: 'paper-practice:7:12:1',
      subjectId: 1,
      questionId: 10,
    });
    expect(service.judgeTraining).toHaveBeenCalledWith(expect.objectContaining({
      source: 'paper_practice',
      sessionUid: 'paper-practice:7:12:1',
      sessionModule: 'math_paper_practice',
      sourceRefId: 77,
      title: '分段练习：A 卷',
      questionCount: 43,
      questionOrder: 26,
    }));
  });
});

describe('TrainingController — 判题模式 / 云端同意', () => {
  function make() {
    const judgeMode = {
      status: vi.fn().mockResolvedValue({
        mode: 'self_assess', localAvailable: false, cloudConfigured: true,
        cloudModelKey: 'qwen3.8-max', needsConsent: true,
      }),
    };
    const ctrl = new TrainingController(
      {} as any, {} as any, {} as any, {} as any, undefined, undefined, judgeMode as any,
    );
    return { ctrl, judgeMode };
  }

  it('GET /judge-mode 只按 subjectId 查状态（不再按学生读同意）', async () => {
    const { ctrl, judgeMode } = make();
    expect(await ctrl.judgeMode(1)).toMatchObject({ needsConsent: true });
    expect(judgeMode.status).toHaveBeenCalledWith(1, { forceProbe: false });
  });

  it('GET /judge-mode?refresh=1 强制重探本地', async () => {
    const { ctrl, judgeMode } = make();
    await ctrl.judgeMode(1, '1');
    expect(judgeMode.status).toHaveBeenCalledWith(1, { forceProbe: true });
  });

  it('judge-mode：subjectId 非专项学科 400，且不查询', async () => {
    const { ctrl, judgeMode } = make();
    await expect(ctrl.judgeMode(6)).rejects.toThrow('subjectId');
    expect(judgeMode.status).not.toHaveBeenCalled();
  });

  it('judge：judgeConsent 非 allowed|denied 一律 400，且不判题', async () => {
    const service = { judgeTraining: vi.fn() };
    const ctrl = new TrainingController(
      service as any, {} as any, {} as any, {} as any,
    );
    for (const judgeConsent of ['unknown', 'ALLOWED', 1]) {
      await expect(ctrl.judge({
        questionId: 1, subjectId: 1, studentAnswer: 'A', source: 'targeted',
        judgeConsent: judgeConsent as any,
      }, USER)).rejects.toThrow('judgeConsent');
    }
    expect(service.judgeTraining).not.toHaveBeenCalled();
  });

  it('judge：合法 judgeConsent 原样透传给 service；缺省不带该字段', async () => {
    const service = { judgeTraining: vi.fn().mockResolvedValue({}) };
    const ctrl = new TrainingController(
      service as any, {} as any, {} as any, {} as any,
    );
    await ctrl.judge({ questionId: 1, subjectId: 1, studentAnswer: 'A', source: 'targeted', judgeConsent: 'allowed' }, USER);
    expect(service.judgeTraining).toHaveBeenCalledWith(expect.objectContaining({ judgeConsent: 'allowed' }));
    await ctrl.judge({ questionId: 1, subjectId: 1, studentAnswer: 'A', source: 'targeted' }, USER);
    expect(service.judgeTraining).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ judgeConsent: expect.anything() }),
    );
  });
});

describe('TrainingController 按题型专项', () => {
  function make() {
    const service = {
      listPaperTypePapers: vi.fn().mockResolvedValue({ papers: [] }),
      countPaperTypeQuestions: vi.fn().mockResolvedValue({ counts: {}, total: 0 }),
      startPaperTypePractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }),
    };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(['1', '3', '5', '10']) };
    const controller = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    return { controller, service, pointRulesService };
  }

  it('options/counts 透传 subjectId 与解析后的 paperIds', async () => {
    const { controller, service } = make();
    await controller.getPaperTypeOptions(9, USER);
    expect(service.listPaperTypePapers).toHaveBeenCalledWith(7, 9);

    await controller.getPaperTypeCounts(9, '433,862', USER);
    expect(service.countPaperTypeQuestions).toHaveBeenCalledWith(7, 9, [433, 862]);
  });

  it('counts 的 paperIds 空 / 非整数 / 超 200 都 400', async () => {
    const { controller } = make();
    await expect(controller.getPaperTypeCounts(9, '', USER)).rejects.toThrow('paperIds 不能为空');
    await expect(controller.getPaperTypeCounts(9, '433,x', USER)).rejects.toThrow('paperIds 格式错误');
    const many = Array.from({ length: 201 }, (_, i) => String(i + 1)).join(',');
    await expect(controller.getPaperTypeCounts(9, many, USER)).rejects.toThrow('paperIds 最多 200 个');
  });

  it('start：按学科取档位并传给 service', async () => {
    const { controller, service, pointRulesService } = make();
    await controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [433, 862], types: ['true_false'] }, USER,
    );
    expect(pointRulesService.listTierKeys).toHaveBeenCalledWith(7, 'politics_targeted');
    expect(service.startPaperTypePractice).toHaveBeenCalledWith({
      studentId: 7, subjectId: 9, paperIds: [433, 862],
      types: ['true_false'], enabledTiers: ['1', '3', '5', '10'],
    });
  });

  it('start：学科 / paperIds / types 非法都 400', async () => {
    const { controller } = make();
    await expect(controller.startPaperTypePractice(
      { subjectId: 6, paperIds: [1], types: ['choice'] }, USER,
    )).rejects.toThrow('subjectId 仅支持');

    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [], types: ['choice'] }, USER,
    )).rejects.toThrow('paperIds 不能为空');

    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [1], types: ['essay'] }, USER,
    )).rejects.toThrow('types 含非法题型');
  });

  it('start：家长未开启任何档位 -> 400', async () => {
    const service = { startPaperTypePractice: vi.fn() };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue([]) };
    const controller = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    await expect(controller.startPaperTypePractice(
      { subjectId: 9, paperIds: [433], types: ['true_false'] }, USER,
    )).rejects.toThrow('家长未开启本学科专项档位');
    expect(service.startPaperTypePractice).not.toHaveBeenCalled();
  });

  it('KP 模式白名单包含 multi_choice（物理多选可筛）', async () => {
    // startTargetedPractice 走既有路径：给 kpId + type=multi_choice 不应 400
    const service = { startTargetedPractice: vi.fn().mockResolvedValue({ questions: [], sessionId: null }) };
    const pointRulesService = { listTierKeys: vi.fn().mockResolvedValue(['1', '3', '5']) };
    const c = new TrainingController(
      service as never, {} as never, {} as never, pointRulesService as never,
    );
    await c.startTargetedPractice(
      { subjectId: 4, kpId: 900, type: 'multi_choice', count: 3 }, USER,
    );
    expect(service.startTargetedPractice).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'multi_choice' }),
    );
  });
});
