// apps/web/src/components/business/answer/types.ts
// QuestionRunner 的对外类型（计划 2/3 的考试/专项/错题页消费）。

/** 答题组件的题目输入。n 为展示题号（考试用 question_no，错题用 questionN）。 */
export interface RunnerQuestion {
  n: string;
  /** 题面（Markdown+LaTeX） */
  text: string;
  /** 'choice' | 'multi_choice'（多选，可同时选多项）| 'true_false' | 'fill_blank' | 'short_answer' | 'proof' | 'calculation'
   *  | 'geometry_synthesis'（几综）| 'algebra_synthesis'（代综）| 'new_definition'（新定义）| 'circle_synthesis'（圆综） */
  type?: string;
  /** 选择题选项；true_false 可缺省，缺省时组件渲染 对/错 两个选项 */
  options?: Array<{ label: string; text: string }>;
  /** 同节共享材料（语文阅读/文段题，Markdown+图片）；数学题通常缺省 */
  material?: string | null;
  /** 文章文档（Markdown）地址；由前端按 URL 取文 */
  materialUrl?: string | null;
  /** 题目来源（专项练习传 questions.source）；有值时作答页/自评页展示，便于溯源 */
  source?: string | null;
  /** 该题在原试卷中的题号（paper_questions.question_no）；与来源同行展示 */
  questionNo?: number | null;
  /** 小问序号（0/空 = 无小问）；与 questionNo 组成唯一标识 */
  subNo?: number | null;
  /** 材料位置：'before'=题干上方；空=题干下方 */
  materialPosition?: string | null;
}

/** 单题作答记录：onFinish 快照交给父层，由父层决定后续（结果页/错题本等）。 */
export interface RunnerAnswerRecord {
  isCorrect: boolean;
  method: string;
  errorType?: string | null;
  /** 模型判错时的出错原因（简答/证明等非客观题，来自判题 analysis）。 */
  analysis?: string | null;
  /** 道法简答题按采分点逐点核对（仅 politics + short_answer 判错时有值） */
  hitPoints?: string[] | null;
  missingPoints?: string[] | null;
  wrongPoints?: string[] | null;
  studentAnswer: string;
  /** 题目标答（客观题是选项字母，主观题是参考答案）：结果页展示「正确答案」用 */
  referenceAnswer?: string | null;
  /** 判题请求失败（网络/服务端错误），区别于答错 */
  failed?: boolean;
  /** 训练轨延迟自评：该题待结果页自评 */
  needsSelfAssess?: boolean;
  /** 结果页已自评结论 */
  selfAssessment?: 'correct' | 'incorrect' | null;
}

/** onSubmit 的最小返回契约（JudgeResult 的结构子集；method 宽化为 string 以兼容旧 AnswerModal 回调签名）。 */
export interface RunnerJudgeOutcome {
  isCorrect: boolean | null;
  method: string;
  errorType?: string | null;
  analysis?: string | null;
  /** 道法简答题按采分点逐点核对（仅 politics + short_answer 判错时有值） */
  hitPoints?: string[] | null;
  missingPoints?: string[] | null;
  wrongPoints?: string[] | null;
  /** 主观题 self_assess 模式：true 时 Runner 进入自评视图（同步等待，不 fire-and-forget） */
  needsSelfAssessment?: boolean;
  referenceAnswer?: string | null;
  explanation?: string | null;
  noStandardAnswer?: boolean;
  /** 判题结果对应的题目 id（self_assess 即时返回时回传，自评落库用） */
  questionId?: number | null;
}

/** 自评提交上下文：Runner 把判题返回的 questionId 与学生作答文本回传给父层落库。 */
export interface RunnerSelfAssessContext {
  questionId: number | null;
  studentAnswer: string;
}
