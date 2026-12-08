import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getPaperTypeCounts,
  getPaperTypePapers,
  startPaperTypePractice,
  type PointRuleTier,
  type TrainingPaperExamType,
  type TrainingPaperTypePaper,
  type TrainingSemester,
} from '@/services/api';
import { getTrainingSubject } from '@/subjectConfig';
import type { SubjectTypeOption } from '@/subjectConfig';
import { pickAwardTier } from './point-tiers';
import type { RunGroupSize, TargetedRunHandoff } from './run-handoff';

const DEBOUNCE_MS = 250;
const MAX_PAPERS = 200;
const MAX_QUESTIONS = 300;

export type PaperTypeFilterValue = string | '全部';
export interface PaperTypeFilters {
  grade: string | '全部';
  semester: TrainingSemester | '全部';
  year: number | '全部';
  examType: TrainingPaperExamType | '全部';
}

type Status = 'idle' | 'loading' | 'ok' | 'error';

export function usePaperTypeMode(
  subjectId: number,
  active: boolean,
  tiers: PointRuleTier[] | null,
) {
  const subject = getTrainingSubject(subjectId);
  const typeOptions: readonly SubjectTypeOption[] = useMemo(
    () => (subject?.typeOptions ?? []).filter((o) => o.value !== ''),
    [subject],
  );

  const [papers, setPapers] = useState<TrainingPaperTypePaper[]>([]);
  const [papersStatus, setPapersStatus] = useState<Status>('idle');
  const [papersError, setPapersError] = useState<string | null>(null);
  const papersReqId = useRef(0);

  const [filters, setFilters] = useState<PaperTypeFilters>({
    grade: '全部', semester: '全部', year: '全部', examType: '全部',
  });
  const [selectedPaperIds, setSelectedPaperIds] = useState<Set<number>>(new Set());
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [countsStatus, setCountsStatus] = useState<Status>('idle');
  const [countsError, setCountsError] = useState<string | null>(null);
  const countsReqId = useRef(0);
  const [countsReloadKey, setCountsReloadKey] = useState(0);

  const [selectedTypes, setSelectedTypes] = useState<Set<string>>(new Set());
  const [groupSize, setGroupSize] = useState<RunGroupSize>(3);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [emptyHint, setEmptyHint] = useState(false);

  useEffect(() => {
    papersReqId.current += 1;
    countsReqId.current += 1;
    setPapers([]); setPapersStatus('idle'); setPapersError(null);
    setFilters({ grade: '全部', semester: '全部', year: '全部', examType: '全部' });
    setSelectedPaperIds(new Set());
    setCounts({}); setCountsStatus('idle'); setCountsError(null);
    setSelectedTypes(new Set());
    setGroupSize(3);
    setStarting(false); setStartError(null); setEmptyHint(false);
  }, [subjectId]);

  useEffect(() => {
    if (!active || papersStatus !== 'idle') return;
    const reqId = ++papersReqId.current;
    setPapersStatus('loading');
    setPapersError(null);
    getPaperTypePapers(subjectId).then((data) => {
      if (reqId !== papersReqId.current) return;
      setPapers(data.papers);
      setPapersStatus('ok');
    }).catch(() => {
      if (reqId !== papersReqId.current) return;
      setPapersError('试卷加载失败，请重试');
      setPapersStatus('error');
    });
  }, [active, papersStatus, subjectId]);

  const reloadPapers = useCallback(() => {
    setPapersStatus('idle');
    setPapersError(null);
  }, []);

  useEffect(() => {
    const ids = [...selectedPaperIds];
    if (ids.length === 0) {
      countsReqId.current += 1;
      setCounts({});
      setCountsStatus('idle');
      setCountsError(null);
      setSelectedTypes(new Set());
      return;
    }
    // 超过 200 张不发请求（服务端也 400）；保留旧计数，由 tooManyPapers 文案 + canStart 拦截。
    if (ids.length > MAX_PAPERS) {
      countsReqId.current += 1;
      setCountsStatus('ok');
      setCountsError(null);
      return;
    }
    const reqId = ++countsReqId.current;
    setCountsStatus('loading');
    setCountsError(null);
    const timer = setTimeout(() => {
      getPaperTypeCounts(subjectId, ids).then((data) => {
        if (reqId !== countsReqId.current) return;
        setCounts(data.counts);
        setCountsStatus('ok');
        setSelectedTypes((prev) => new Set(
          [...prev].filter((t) => (data.counts[t] ?? 0) > 0),
        ));
      }).catch(() => {
        if (reqId !== countsReqId.current) return;
        setCountsStatus('error');
        setCountsError('题型计数加载失败，请重试');
      });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [subjectId, selectedPaperIds, countsReloadKey]);

  const setFilter = useCallback(<K extends keyof PaperTypeFilters>(
    key: K,
    value: PaperTypeFilters[K],
  ) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  }, []);

  const togglePaper = useCallback((id: number) => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setEmptyHint(false);
  }, []);

  const filteredPapers = useMemo(() => papers.filter((p) =>
    (filters.grade === '全部' || p.grade === filters.grade)
    && (filters.semester === '全部' || p.semester === filters.semester)
    && (filters.year === '全部' || p.year === filters.year)
    && (filters.examType === '全部' || p.examType === filters.examType)
  ), [papers, filters]);

  const allFilteredSelected = filteredPapers.length > 0
    && filteredPapers.every((p) => selectedPaperIds.has(p.id));

  const selectAllFiltered = useCallback(() => {
    setSelectedPaperIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) filteredPapers.forEach((p) => next.delete(p.id));
      else filteredPapers.forEach((p) => next.add(p.id));
      return next;
    });
    setEmptyHint(false);
  }, [allFilteredSelected, filteredPapers]);

  const toggleType = useCallback((value: string) => {
    if ((counts[value] ?? 0) <= 0) return;
    setSelectedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value); else next.add(value);
      return next;
    });
    setEmptyHint(false);
  }, [counts]);

  const orderedSelectedTypes = useMemo(
    () => typeOptions.map((o) => o.value).filter((v) => selectedTypes.has(v)),
    [typeOptions, selectedTypes],
  );

  const total = useMemo(
    () => orderedSelectedTypes.reduce((sum, t) => sum + (counts[t] ?? 0), 0),
    [orderedSelectedTypes, counts],
  );

  const awardTier = useMemo(() => pickAwardTier(total, tiers ?? []), [total, tiers]);
  const points = awardTier?.points ?? null;
  const capError = total > MAX_QUESTIONS;
  const tooManyPapers = selectedPaperIds.size > MAX_PAPERS;
  const canStart = selectedPaperIds.size > 0 && !tooManyPapers
    && orderedSelectedTypes.length > 0 && total > 0 && !capError
    && tiers != null && awardTier != null && !starting && countsStatus === 'ok';

  const start = useCallback(async (): Promise<TargetedRunHandoff | null> => {
    if (!canStart) return null;
    setStarting(true);
    setStartError(null);
    setEmptyHint(false);
    try {
      const res = await startPaperTypePractice({
        subjectId,
        paperIds: [...selectedPaperIds],
        types: orderedSelectedTypes,
      });
      if (res.questions.length === 0) {
        setEmptyHint(true);
        return null;
      }
      const labels = typeOptions
        .filter((o) => selectedTypes.has(o.value))
        .map((o) => o.label);
      return {
        sessionId: res.sessionId,
        questions: res.questions,
        title: `按题型：${labels.join('/')} · ${selectedPaperIds.size} 张卷 · ${res.questions.length} 题`,
        groupSize,
      };
    } catch (err) {
      setStartError(err instanceof Error ? err.message : '开练失败，请重试');
      return null;
    } finally {
      setStarting(false);
    }
  }, [
    canStart, subjectId, selectedPaperIds, orderedSelectedTypes,
    typeOptions, selectedTypes, groupSize,
  ]);

  return {
    typeOptions,
    papers, papersStatus, papersError, reloadPapers,
    filters, setFilter,
    filteredPapers, allFilteredSelected, selectAllFiltered,
    selectedPaperIds, togglePaper,
    counts, countsStatus, countsError,
    reloadCounts: () => setCountsReloadKey((n) => n + 1),
    selectedTypes, toggleType,
    groupSize, setGroupSize,
    total, awardTier, points, capError, tooManyPapers,
    canStart, starting, startError, emptyHint, start,
  };
}
