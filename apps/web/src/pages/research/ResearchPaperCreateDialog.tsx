import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from '@/components/base';
import { createResearchPaper } from '@/services/api';
import { TRAINING_SUBJECTS } from '@/subjectConfig';

const GRADE_BAND_OPTIONS = [
  { value: '', label: '请选择' },
  { value: 'primary', label: '小学' },
  { value: 'junior', label: '初中' },
  { value: 'senior', label: '高中' },
] as const;

const SEMESTER_OPTIONS = [
  { value: '', label: '不限' },
  { value: 'first', label: '上学期' },
  { value: 'second', label: '下学期' },
] as const;

const GRADE_OPTIONS: Record<string, readonly string[]> = {
  primary: ['一年级', '二年级', '三年级', '四年级', '五年级', '六年级'],
  junior: ['初一', '初二', '初三'],
  senior: ['高一', '高二', '高三'],
};
const ALL_GRADE_OPTIONS = [
  ...GRADE_OPTIONS.primary,
  ...GRADE_OPTIONS.junior,
  ...GRADE_OPTIONS.senior,
];

const EXAM_TYPE_OPTIONS = ['月考', '期中', '期末', '模拟一', '模拟二', '零模', '中考', '高考'];

const DISTRICT_OPTIONS = [
  '东城', '西城', '海淀', '朝阳', '丰台',
  '石景山', '通州', '昌平', '大兴', '顺义',
];

interface FormDraft {
  title: string;
  subjectId: string;
  gradeBand: string;
  grade: string;
  semester: string;
  year: string;
  district: string;
  examType: string;
}

const EMPTY_DRAFT: FormDraft = {
  title: '',
  subjectId: '',
  gradeBand: '',
  grade: '',
  semester: '',
  year: String(new Date().getFullYear()),
  district: '',
  examType: '',
};

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : '操作失败';
}

export interface ResearchPaperCreateDialogProps {
  onClose: () => void;
  onCreated: (paper: { id: number; title: string }) => void;
}

/**
 * 创建空白试卷弹窗：标题/学科/学段必填，年级/年份/学期/区县/考试类型可选。
 * 创建成功后由父组件跳转详情页，在那里引用其它试卷题目或新增题目。
 */
export default function ResearchPaperCreateDialog({
  onClose,
  onCreated,
}: ResearchPaperCreateDialogProps) {
  const [draft, setDraft] = useState<FormDraft>(EMPTY_DRAFT);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  // 背景关闭只认「按下就在遮罩上」：拖选文字松手落在遮罩上时浏览器把 click 派发到
  // 共同祖先（遮罩），用 onClick 无差别判定会被拖拽误关。
  const backdropDownRef = useRef(false);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  const update = (key: keyof FormDraft, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const title = draft.title.trim();
    if (!title) {
      setError('请输入试卷名称');
      return;
    }
    if (!draft.subjectId) {
      setError('请选择学科');
      return;
    }
    if (!draft.gradeBand) {
      setError('请选择学段');
      return;
    }
    const yearText = draft.year.trim();
    let year: number | undefined;
    if (yearText) {
      year = Number(yearText);
      if (year < 2000 || year > 2100) {
        setError('年份应为 2000–2100 的四位数字');
        return;
      }
    }
    const payload: Parameters<typeof createResearchPaper>[0] = {
      title,
      subjectId: Number(draft.subjectId),
      gradeBand: draft.gradeBand as 'primary' | 'junior' | 'senior',
    };
    if (draft.grade.trim()) payload.grade = draft.grade.trim();
    if (draft.semester) payload.semester = draft.semester as 'first' | 'second';
    if (year !== undefined) payload.year = year;
    if (draft.district.trim()) payload.district = draft.district.trim();
    if (draft.examType.trim()) payload.examType = draft.examType.trim();

    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const res = await createResearchPaper(payload);
      toast('success', `已创建《${res.title}》`);
      onCreated(res);
    } catch (err) {
      const msg = errMessage(err);
      setError(msg);
      toast('error', msg);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const fieldClass = 'mt-1 block w-full rounded-lg border border-gray-200 px-3 py-2 text-sm';
  const labelClass = 'text-sm';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="创建试卷"
      onMouseDown={(e) => { backdropDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropDownRef.current && !submitting) onClose();
        backdropDownRef.current = false;
      }}
    >
      <div className="w-[min(96vw,36rem)] overflow-hidden rounded-2xl bg-white shadow-xl">
        <header className="flex items-center justify-between border-b border-gray-200 px-5 py-4">
          <h2 className="text-lg font-bold" style={{ color: 'var(--text-primary)' }}>
            创建试卷
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            title="关闭"
            aria-label="关闭"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-gray-100 disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        <form onSubmit={(e) => void submit(e)} className="space-y-4 px-5 py-4">
          <label className={`${labelClass} block`} style={{ color: 'var(--text-secondary)' }}>
            试卷名称
            <input
              data-testid="paper-create-title"
              value={draft.title}
              maxLength={200}
              disabled={submitting}
              onChange={(e) => update('title', e.target.value)}
              placeholder="如 孩子数学专项卷"
              className={fieldClass}
              style={{ color: 'var(--text-primary)' }}
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              学科
              <select
                data-testid="paper-create-subject"
                value={draft.subjectId}
                disabled={submitting}
                onChange={(e) => update('subjectId', e.target.value)}
                className={`${fieldClass} bg-white`}
                style={{ color: 'var(--text-primary)' }}
              >
                <option value="">请选择</option>
                {TRAINING_SUBJECTS.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>

            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              学段
              <select
                data-testid="paper-create-grade-band"
                value={draft.gradeBand}
                disabled={submitting}
                onChange={(e) => update('gradeBand', e.target.value)}
                className={`${fieldClass} bg-white`}
                style={{ color: 'var(--text-primary)' }}
              >
                {GRADE_BAND_OPTIONS.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>
            </label>

            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              年级
              <input
                data-testid="paper-create-grade"
                list="paper-create-grade-options"
                autoComplete="off"
                value={draft.grade}
                maxLength={20}
                disabled={submitting}
                onChange={(e) => update('grade', e.target.value)}
                placeholder="如 初三"
                className={fieldClass}
                style={{ color: 'var(--text-primary)' }}
              />
            </label>

            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              年份
              <input
                data-testid="paper-create-year"
                value={draft.year}
                disabled={submitting}
                onChange={(e) => update('year', e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="如 2026"
                className={fieldClass}
                style={{ color: 'var(--text-primary)' }}
              />
            </label>

            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              学期
              <select
                data-testid="paper-create-semester"
                value={draft.semester}
                disabled={submitting}
                onChange={(e) => update('semester', e.target.value)}
                className={`${fieldClass} bg-white`}
                style={{ color: 'var(--text-primary)' }}
              >
                {SEMESTER_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </label>

            <label className={labelClass} style={{ color: 'var(--text-secondary)' }}>
              考试类型
              <input
                data-testid="paper-create-exam-type"
                list="paper-create-exam-type-options"
                autoComplete="off"
                value={draft.examType}
                maxLength={30}
                disabled={submitting}
                onChange={(e) => update('examType', e.target.value)}
                placeholder="如 期末"
                className={fieldClass}
                style={{ color: 'var(--text-primary)' }}
              />
            </label>

            <label className={`${labelClass} col-span-2`} style={{ color: 'var(--text-secondary)' }}>
              区县
              <input
                data-testid="paper-create-district"
                list="paper-create-district-options"
                autoComplete="off"
                value={draft.district}
                maxLength={50}
                disabled={submitting}
                onChange={(e) => update('district', e.target.value)}
                placeholder="如 海淀"
                className={fieldClass}
                style={{ color: 'var(--text-primary)' }}
              />
            </label>
          </div>

          <datalist id="paper-create-grade-options">
            {(GRADE_OPTIONS[draft.gradeBand] ?? ALL_GRADE_OPTIONS).map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <datalist id="paper-create-exam-type-options">
            {EXAM_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <datalist id="paper-create-district-options">
            {DISTRICT_OPTIONS.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>

          {error && (
            <p data-testid="paper-create-error" className="text-sm" style={{ color: 'var(--error)' }}>
              {error}
            </p>
          )}

          <footer className="flex items-center justify-end gap-3 border-t border-gray-100 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg border border-gray-200 px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="paper-create-submit"
              disabled={submitting}
              className="rounded-lg bg-[var(--brand-500)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? '创建中…' : '创建'}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
