import { Injectable, BadRequestException } from '@nestjs/common';
import { ExamSessionsRepository } from '../../database/repositories/exam-sessions.repo.js';
import { SpecialPracticeSessionsRepository } from '../../database/repositories/special-practice-sessions.repo.js';
import { SpecialAnswerRecordsRepository } from '../../database/repositories/special-answer-records.repo.js';
import { PaperPracticeBatchRecordsRepository } from '../../database/repositories/paper-practice-batch-records.repo.js';
import { QuestionSelfAssessmentsRepository } from '../../database/repositories/question-self-assessments.repo.js';
import {
  ChinesePassagesRepository, toSentences, toKeyTerms, toSentenceMeanings,
  type PassageSentence,
} from '../../database/repositories/chinese-passages.repo.js';
import { QuestionsRepository } from '../../database/repositories/questions.repo.js';
import {
  SUBJECT_CHINESE, SUBJECT_MATH, SUBJECT_PHYSICS, materialPositionFor,
  paperPracticeModuleFor,
} from '../../common/subject-config.js';
import { chineseSimilarKpId } from '../../common/chinese-similar.util.js';
import { examPracticeTitle, examScopeOf } from '../../common/exam-scope.util.js';
import type { HistoryRunQuestion, SimilarPracticeResult } from '../training/history-practice.service.js';
import { HistoryPracticeService } from '../training/history-practice.service.js';
import type {
  PracticeHistoryQueryDto,
  PracticeHistoryItem,
  PracticeHistoryDetail,
  PracticeHistoryListResult,
  PracticeHistoryQuestion,
} from './practice-history.dto.js';

/**
 * 含义专项的标准答案（历史回放用）。
 *
 * 判题时标准答案本来就来自题库（`key_terms` / `sentence_meanings`），**不复制进
 * 作答记录**——题库才是唯一真源，复制一份会随内容修订漂移。历史详情按句回查题库重建。
 *
 * 与 `MeaningService` 同一安全口径：`sentence_meanings` 与 `sentences` 长度不等时
 * **整篇不取含义**（下标可能串句），只保留年级无关的字词标准。
 */
function buildMeaningStandards(
  row: { key_terms: unknown; sentence_meanings: unknown },
  sentences: PassageSentence[],
): Array<string | null> {
  const meanings = toSentenceMeanings(row.sentence_meanings);
  const aligned = meanings.length === sentences.length ? meanings : [];
  const terms = toKeyTerms(row.key_terms);
  return sentences.map((_, index) => {
    const meaning = aligned[index] ?? null;
    const sentenceTerms = terms.filter((t) => t.sentenceIndex === index && t.gloss.trim() !== '');
    const lines: string[] = [];
    if (sentenceTerms.length > 0) {
      lines.push('**重点字词**', sentenceTerms.map((t) => `- ${t.term}：${t.gloss}`).join('\n'));
    }
    if (meaning) {
      if (meaning.meaning.trim() !== '') lines.push('**深层含义**', meaning.meaning);
      if (meaning.emotion.trim() !== '') lines.push('**作者情感**', meaning.emotion);
    }
    return lines.length > 0 ? lines.join('\n\n') : null;
  });
}

function parseQuestionIds(raw: number[] | string): number[] {
  try {
    const parsed = Array.isArray(raw) ? raw : JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is number => Number.isInteger(id) && id > 0)
      : [];
  } catch {
    return [];
  }
}

/**
 * 练习记录查询（Task 4，2026-11-01）。
 *
 * 列表把考试与专项练习合成一个视角（spec §4.2）。**只读**，不改任何学生状态。
 * 归属校验一律按 JWT 的 studentId 过滤（防 IDOR）。
 * 2026-11-06 增加 `redo`（单题重做）：同样只读——回放原题；不发分（会话/作答记录由答题页判题时写，2026-12-14 起）。
 */
@Injectable()
export class PracticeHistoryService {
  constructor(
    private readonly examSessionsRepo: ExamSessionsRepository,
    private readonly specialSessionsRepo: SpecialPracticeSessionsRepository,
    private readonly specialAnswersRepo: SpecialAnswerRecordsRepository,
    private readonly selfAssessRepo: QuestionSelfAssessmentsRepository,
    private readonly passagesRepo: ChinesePassagesRepository,
    private readonly questionsRepo: QuestionsRepository,
    private readonly historyPractice: HistoryPracticeService,
    private readonly paperBatchRecordsRepo: PaperPracticeBatchRecordsRepository,
  ) {}

  async list(query: PracticeHistoryQueryDto & { studentId: number }): Promise<PracticeHistoryListResult> {
    const page = Math.max(1, Math.floor(query.page ?? 1) || 1);
    const pageSize = Math.min(50, Math.max(1, Math.floor(query.pageSize ?? 20) || 20));
    const offset = (page - 1) * pageSize;
    // 跨两张表分页：两端各取 offset+pageSize 条，合并排序后再 slice，保证第 N 页不丢不重。
    const fetchLimit = offset + pageSize;

    const [exams, specials, paperBatches] = await Promise.all([
      this.examSessionsRepo.listSubmittedByStudent({
        studentId: query.studentId, subjectId: query.subjectId,
        limit: fetchLimit, offset: 0,
      }),
      this.specialSessionsRepo.listByStudent(query.studentId, {
        subjectId: query.subjectId, limit: fetchLimit, offset: 0,
        excludePaperPractice: true,
      }),
      this.paperBatchRecordsRepo.listByStudent(query.studentId, {
        subjectId: query.subjectId, limit: fetchLimit, offset: 0,
      }),
    ]);

    const examItems = await Promise.all(exams.map(async (e): Promise<PracticeHistoryItem> => {
      const [c, questionIds] = await Promise.all([
        this.examSessionsRepo.countAnswerBreakdownBySession(e.id, e.student_id),
        this.examSessionsRepo.findQuestionIdsBySession(e.id),
      ]);
      const scopeKey = e.scope_key ?? 'full';
      return {
        source: 'exam',
        sessionId: e.id,
        subjectId: e.subject_id,
        title: examPracticeTitle(e.title, scopeKey),
        examScope: examScopeOf(scopeKey),
        module: null,
        startedAt: e.started_at,
        completedAt: e.submitted_at,
        totalCount: c.total,
        correctCount: c.correct,
        unscoredCount: c.unscored,
        objectiveCount: c.objectiveCount,
        objectiveCorrectCount: c.objectiveCorrectCount,
        selfAssessCount: c.selfAssessCount,
        selfAssessedCount: c.selfAssessedCount,
        selfAssessCorrectCount: c.selfAssessCorrectCount,
        questionIds,
      };
    }));
    const specialItems = await Promise.all(specials.map(async (s): Promise<PracticeHistoryItem> => {
      const [c, questionIds] = await Promise.all([
        this.specialAnswersRepo.countBySession(s.id),
        this.specialAnswersRepo.findQuestionIdsBySession(s.id),
      ]);
      return {
        source: 'special',
        sessionId: s.id,
        subjectId: s.subject_id,
        title: s.title,
        module: s.module,
        startedAt: s.started_at,
        completedAt: s.completed_at,
        totalCount: c.total,
        correctCount: c.correct,
        unscoredCount: 0,
        questionIds,
      };
    }));
    const paperItems: PracticeHistoryItem[] = paperBatches.map((record) => ({
      source: 'paper_practice',
      sessionId: Number(record.id),
      subjectId: Number(record.subject_id),
      title: record.title,
      module: paperPracticeModuleFor(Number(record.subject_id)) ?? 'math_paper_practice',
      startedAt: record.completed_at,
      completedAt: record.completed_at,
      totalCount: Number(record.total_count),
      correctCount: Number(record.correct_count),
      unscoredCount: Number(record.unscored_count),
      questionIds: parseQuestionIds(record.question_ids),
    }));

    const items = [...examItems, ...specialItems, ...paperItems]
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(offset, offset + pageSize);

    const [examTotal, specialTotal, paperTotal] = await Promise.all([
      this.examSessionsRepo.countSubmittedByStudent(query.studentId, query.subjectId),
      this.specialSessionsRepo.countByStudent(query.studentId, {
        subjectId: query.subjectId,
        excludePaperPractice: true,
      }),
      this.paperBatchRecordsRepo.countByStudent(query.studentId, query.subjectId),
    ]);

    return { items, total: examTotal + specialTotal + paperTotal, page, pageSize };
  }

  async getDetail(input: {
    studentId: number; source: 'exam' | 'special' | 'paper_practice'; sessionId: number;
  }): Promise<PracticeHistoryDetail | null> {
    if (input.source !== 'exam' && input.source !== 'special' && input.source !== 'paper_practice') {
      throw new BadRequestException({
        code: 400,
        message: 'source 仅允许 exam | special | paper_practice',
      });
    }
    if (!Number.isInteger(input.sessionId) || input.sessionId < 1) {
      throw new BadRequestException({ code: 400, message: 'sessionId 须为正整数' });
    }

    if (input.source === 'exam') {
      const session = await this.examSessionsRepo.findByIdOwned(input.sessionId, input.studentId);
      if (!session) return null;
      const [answers, count] = await Promise.all([
        this.examSessionsRepo.findAnswersWithQuestions(input.sessionId),
        this.examSessionsRepo.countAnswersBySession(input.sessionId),
      ]);
      const questionIds = answers
        .map((a) => a.question_id)
        .filter((id): id is number => id != null);
      const selfAssessed = await this.selfAssessRepo.findLatestByStudentAndQuestionIds(
        input.studentId,
        answers
          .filter((a) => a.question_id != null && a.method === 'self_assess')
          .map((a) => a.question_id as number),
      );
      // 语文按「知识点顶层模块」判定（阅读/写作不开放）；数学/物理仍按「有知识点」。
      const isChinese = session.subject_id === SUBJECT_CHINESE;
      const kpMap = isChinese
        ? new Map<number, number>()
        : await this.questionsRepo.findKpIdsByQuestionIds(questionIds);
      const kpRefs = isChinese
        ? await this.questionsRepo.findKpRefsByQuestionIds(questionIds)
        : null;
      const scopeKey = session.scope_key ?? 'full';
      return {
        session: {
          source: 'exam', sessionId: session.id, subjectId: session.subject_id,
          title: examPracticeTitle(session.title ?? '', scopeKey),
          examScope: examScopeOf(scopeKey),
          module: null, startedAt: session.started_at,
          completedAt: session.submitted_at, totalCount: count.total, correctCount: count.correct,
          unscoredCount: count.unscored, questionIds,
        },
        questions: answers.map((a): PracticeHistoryQuestion => {
          const qid = a.question_id;
          const canRedo = qid != null && a.is_active === 1;
          const canSimilar = canRedo && (
            isChinese
              ? chineseSimilarKpId(kpRefs?.get(qid as number) ?? []) != null
              : (session.subject_id === SUBJECT_MATH || session.subject_id === SUBJECT_PHYSICS)
                && kpMap.has(qid as number)
          );
          return {
            questionId: a.question_id,
            questionOrder: a.question_order,
            answerText: a.answer_text,
            isCorrect: a.is_correct === null ? null : a.is_correct === 1,
            score: a.score !== null ? Number(a.score) : null,
            method: a.method,
            selfAssessment: a.question_id == null
              ? null
              : selfAssessed.get(a.question_id) ?? null,
            analysis: a.analysis,
            judgedAt: a.judged_at,
            questionContent: a.text,
            materialText: a.material_text,
            materialUrl: a.material_url ?? null,
            materialPosition: materialPositionFor(a.subject_id),
            questionAnswer: a.answer,
            questionAnalysis: a.explanation,
            questionApproach: a.question_approach ?? null,
            questionSource: a.question_source ?? null,
            // 考试题的 question_order 本身就是卷内题号（已在卡片头显示「第 N 题」），这里不重复透传
            questionNo: null,
            refType: 'question',
            refId: null,
            sentenceIndex: null,
            passageTitle: null,
            passageSentence: null,
            canRedo,
            canSimilar,
          };
        }),
      };
    }

    if (input.source === 'paper_practice') {
      const record = await this.paperBatchRecordsRepo.findByIdOwned(
        input.sessionId,
        input.studentId,
      );
      if (!record) return null;
      const session = await this.specialSessionsRepo.findByIdOwned(
        Number(record.session_id),
        input.studentId,
      );
      if (!session) return null;
      const allAnswers = await this.specialAnswersRepo.listBySession(Number(record.session_id));
      const batchQuestionIds = new Set(parseQuestionIds(record.question_ids));
      const answers = allAnswers.filter(
        (answer) => answer.question_id != null && batchQuestionIds.has(Number(answer.question_id)),
      );
      const questions = await this.buildSpecialQuestions(session, answers, input.studentId);
      return {
        session: {
          source: 'paper_practice',
          sessionId: Number(record.id),
          subjectId: Number(record.subject_id),
          title: record.title,
          module: session.module,
          startedAt: record.completed_at,
          completedAt: record.completed_at,
          totalCount: Number(record.total_count),
          correctCount: Number(record.correct_count),
          unscoredCount: Number(record.unscored_count),
          questionIds: questions
            .map((q) => q.questionId)
            .filter((id): id is number => id != null),
        },
        questions,
      };
    }

    const session = await this.specialSessionsRepo.findByIdOwned(input.sessionId, input.studentId);
    if (!session) return null;
    const [answers, count] = await Promise.all([
      this.specialAnswersRepo.listBySession(input.sessionId),
      this.specialAnswersRepo.countBySession(input.sessionId),
    ]);
    const questions = await this.buildSpecialQuestions(session, answers, input.studentId);
    return {
      session: {
        source: 'special', sessionId: session.id, subjectId: session.subject_id,
        title: session.title, module: session.module, startedAt: session.started_at,
        completedAt: session.completed_at, totalCount: count.total, correctCount: count.correct,
        unscoredCount: 0,
        questionIds: questions
          .map((q) => q.questionId)
          .filter((id): id is number => id != null),
      },
      questions,
    };
  }

  private async buildSpecialQuestions(
    session: { subject_id: number; module: string },
    answers: Array<{
      question_id: number | null;
      question_order: number;
      answer_text: string | null;
      is_correct: number | null;
      score: string | number | null;
      method: string | null;
      analysis: string | null;
      judged_at: Date | null;
      question_content: string | null;
      question_material_text: string | null;
      question_subject_id: number | null;
      question_answer: string | null;
      question_analysis: string | null;
      question_approach: string | null;
      question_source: string | null;
      question_paper_no: number | null;
      question_is_active: number | null;
      ref_type: string | null;
      ref_id: number | null;
      sentence_index: number | null;
    }>,
    studentId: number,
  ): Promise<PracticeHistoryQuestion[]> {
    const questionIds = answers
      .map((a) => a.question_id)
      .filter((id): id is number => id != null);
    const selfAssessed = await this.selfAssessRepo.findLatestByStudentAndQuestionIds(
      studentId,
      answers
        .filter((a) => a.question_id != null && a.method === 'self_assess' && a.is_correct === null)
        .map((a) => a.question_id as number),
    );
    const isChinese = session.subject_id === SUBJECT_CHINESE;
    const kpMap = isChinese
      ? new Map<number, number>()
      : await this.questionsRepo.findKpIdsByQuestionIds(questionIds);
    const kpRefs = isChinese
      ? await this.questionsRepo.findKpRefsByQuestionIds(questionIds)
      : null;
    const isMeaningSession = session.module === 'chinese_meaning';
    const passageCache = new Map<
      number,
      { title: string; sentences: string[]; standards: Array<string | null> }
    >();
    const loadPassage = async (id: number) => {
      if (passageCache.has(id)) return passageCache.get(id)!;
      const row = await this.passagesRepo.findById(id);
      const sentences = row ? toSentences(row.sentences) : [];
      const entry = row
        ? {
            title: row.work_title,
            sentences: sentences.map((s) => s.text),
            standards: buildMeaningStandards(row, sentences),
          }
        : { title: '', sentences: [], standards: [] };
      passageCache.set(id, entry);
      return entry;
    };

    return Promise.all(answers.map(async (a): Promise<PracticeHistoryQuestion> => {
      let passageTitle: string | null = null;
      let passageSentence: string | null = null;
      let standardAnswer: string | null = null;
      if (a.ref_type === 'passage' && a.ref_id !== null) {
        const p = await loadPassage(a.ref_id);
        passageTitle = p.title || null;
        passageSentence = a.sentence_index !== null ? (p.sentences[a.sentence_index] ?? null) : null;
        if (isMeaningSession && a.sentence_index !== null) {
          standardAnswer = p.standards[a.sentence_index] ?? null;
        }
      }
      const qid = a.question_id;
      const canRedo = qid != null && a.question_is_active === 1;
      const canSimilar = canRedo && (
        isChinese
          ? chineseSimilarKpId(kpRefs?.get(qid as number) ?? []) != null
          : (session.subject_id === SUBJECT_MATH || session.subject_id === SUBJECT_PHYSICS)
            && kpMap.has(qid as number)
      );
      // 未作答占位行（answer_text/method 均 NULL）：只回显题面与「未作答」，不回填题库标准答案/思路/解析，
      // 避免整条板块题单未做的题提前泄题。已结束的未作答（method='unanswered'/'not_answered'，如超时/跳过）
      // 与已作答一样可回放答案、思路和解析。
      const placeholder = a.method == null && a.answer_text == null;
      return {
        questionId: a.question_id,
        questionOrder: a.question_order,
        answerText: a.answer_text,
        isCorrect: a.is_correct === null ? null : a.is_correct === 1,
        score: a.score !== null ? Number(a.score) : null,
        method: a.method,
        selfAssessment: a.method !== 'self_assess'
          ? null
          : a.is_correct === 1
            ? 'correct'
            : a.is_correct === 0
              ? 'incorrect'
              : a.question_id == null
                ? null
                : selfAssessed.get(a.question_id) ?? null,
        analysis: a.analysis,
        judgedAt: a.judged_at,
        questionContent: a.question_content,
        materialText: a.question_material_text ?? null,
        materialPosition: materialPositionFor(a.question_subject_id),
        materialUrl: null,
        questionAnswer: placeholder ? null : (standardAnswer ?? a.question_answer),
        questionAnalysis: placeholder ? null : a.question_analysis,
        questionApproach: placeholder ? null : (a.question_approach ?? null),
        questionSource: a.question_source ?? null,
        questionNo: a.question_paper_no ?? null,
        refType: a.ref_type,
        refId: a.ref_id,
        sentenceIndex: a.sentence_index,
        passageTitle,
        passageSentence,
        canRedo,
        canSimilar,
      };
    }));
  }

  /**
   * 单题重做（2026-11-06）。
   *
   * 归属双校验：先 `findByIdOwned`（会话必须是本人的），再确认该 questionId 确实出现在
   * 这个会话的作答行里——只凭 sessionId 换 questionId 就能重做别人的题（IDOR）。
   * 任一步不通过 → null（controller 转 404，不泄露存在性）。
   * **不建会话、不写作答、不发分**。
   */
  async redo(input: {
    studentId: number; source: 'exam' | 'special' | 'paper_practice';
    sessionId: number; questionId: number;
  }): Promise<{ questions: HistoryRunQuestion[]; title: string } | null> {
    const found = await this.loadSessionQuestion(input);
    if (!found) return null;
    const question = await this.historyPractice.loadRedoQuestion(input.questionId);
    // 题目下架 / 被删：会话里有作答行但题已不可练，属可重试的无效请求
    if (!question) throw new BadRequestException({ code: 400, message: '题目已下架' });
    // 重做记录自身的标题是「重做：… · 第 N 题」（2026-12-14 起重做也落记录），
    // 对重做记录再重做时剥掉旧前缀/题号后缀，避免标题无限嵌套成「重做：重做：… · 第 1 题 · 第 1 题」。
    const rawTitle = found.title ?? '练习';
    const baseTitle = (rawTitle.startsWith('重做：')
      ? rawTitle.slice('重做：'.length).replace(/ · 第 \d+ 题$/, '')
      : rawTitle) || '练习';
    return {
      questions: [question],
      title: `重做：${baseTitle} · 第 ${found.order} 题`,
    };
  }

  /**
   * 同类型练习（2026-11-06）。
   *
   * 归属校验与 redo 同源（`loadSessionQuestion`）：会话必须属于本人，且 questionId 必须在
   * 这个会话的作答行里，否则 null（controller 转 404，不泄露存在性）。
   * 通过后把会话学科交给 `HistoryPracticeService` 抽题 + 建训练会话。
   */
  async similar(input: {
    studentId: number; source: 'exam' | 'special' | 'paper_practice';
    sessionId: number; questionId: number; count: number;
  }): Promise<SimilarPracticeResult | null> {
    const found = await this.loadSessionQuestion(input);
    if (!found) return null;
    return this.historyPractice.startSimilar({
      studentId: input.studentId,
      subjectId: found.subjectId,
      questionId: input.questionId,
      count: input.count,
    });
  }

  private async loadSessionQuestion(input: {
    studentId: number; source: 'exam' | 'special' | 'paper_practice';
    sessionId: number; questionId: number;
  }): Promise<{ subjectId: number; title: string | null; order: number } | null> {
    if (input.source === 'exam') {
      const session = await this.examSessionsRepo.findByIdOwned(input.sessionId, input.studentId);
      if (!session) return null;
      const answers = await this.examSessionsRepo.findAnswersBySession(input.sessionId);
      const row = answers.find((a) => a.question_id === input.questionId);
      if (!row) return null;
      return { subjectId: session.subject_id, title: session.title, order: row.question_order };
    }

    if (input.source === 'paper_practice') {
      const record = await this.paperBatchRecordsRepo.findByIdOwned(
        input.sessionId,
        input.studentId,
      );
      if (!record) return null;
      const questionIds = new Set(parseQuestionIds(record.question_ids));
      if (!questionIds.has(input.questionId)) return null;
      const session = await this.specialSessionsRepo.findByIdOwned(
        Number(record.session_id),
        input.studentId,
      );
      if (!session) return null;
      const rows = await this.specialAnswersRepo.listBySession(Number(record.session_id));
      const row = rows.find((answer) => answer.question_id === input.questionId);
      if (!row) return null;
      return { subjectId: Number(record.subject_id), title: record.title, order: row.question_order };
    }

    const session = await this.specialSessionsRepo.findByIdOwned(input.sessionId, input.studentId);
    if (!session) return null;
    const rows = await this.specialAnswersRepo.listBySession(input.sessionId);
    const row = rows.find((a) => a.question_id === input.questionId);
    if (!row) return null;
    return { subjectId: session.subject_id, title: session.title, order: row.question_order };
  }
}
