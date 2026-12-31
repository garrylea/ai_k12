import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchSubjects } from '@/services/api';
import { PageHeader } from '@/components/base';
import { StudentAccountActions, SubjectGlyph } from '@/components/business';

/** 人教版初中数学九年级课本，文件落在 tools/crawler/data/数学/初中/人教版/九年级，由后端挂到 /textbooks/math/。 */
const textbooks = [
  { name: '九年级上册', file: '数学九年级上册.pdf' },
  { name: '九年级下册', file: '数学九年级下册.pdf' },
];

const PDF_BASE = '/textbooks/math/';

export default function MathTextbooksPage() {
  const navigate = useNavigate();
  const [subjectId, setSubjectId] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSubjects()
      .then((list) => {
        if (cancelled) return;
        const math = list.find((s) => s.code === 'math');
        if (math) setSubjectId(math.id);
      })
      .catch(() => {
        // 拿不到 subjectId 时按钮保持禁用，避免跳到没有学科的星图
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const startLearning = () => {
    if (subjectId == null) return;
    navigate('/student/star-map', { state: { subjectId } });
  };

  const openPdf = (file: string) => {
    window.open(encodeURI(PDF_BASE + file), '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      data-theme="student-day"
      className="min-h-screen flex flex-col items-center p-6 md:p-12"
      style={{ backgroundColor: 'var(--bg-page)' }}
    >
      <div className="w-full max-w-3xl">
        <PageHeader
          to="/student/subjects"
          title="数学"
          titleClassName="text-4xl font-extrabold"
          actions={<StudentAccountActions />}
        />

        <button
          onClick={startLearning}
          disabled={subjectId == null}
          aria-label="开始学习"
          className="w-full mt-12 rounded-2xl px-8 py-5 text-white text-2xl font-black tracking-tight flex items-center justify-center gap-3 transition-all duration-200 hover:-translate-y-0.5 focus:outline-none focus:ring-4 focus:ring-[var(--brand-500)]/25 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:translate-y-0"
          style={{
            background: 'linear-gradient(to right, #FF6B35, #FF8C61)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          开始学习
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="5" y1="12" x2="19" y2="12" />
            <polyline points="13 6 19 12 13 18" />
          </svg>
        </button>

        <div
          className="my-10 h-px"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
          aria-hidden="true"
        />

        <div className="flex flex-col gap-3">
          {textbooks.map((book) => (
            <button
              key={book.file}
              onClick={() => openPdf(book.file)}
              aria-label={`打开${book.name}`}
              className="w-full flex items-center gap-5 rounded-2xl bg-white px-6 py-3 text-left transition-all duration-200 hover:-translate-y-0.5 focus:outline-none focus:ring-4 focus:ring-[var(--brand-500)]/20"
              style={{
                border: '1px solid rgba(226, 232, 240, 0.8)',
                boxShadow: 'var(--shadow-card)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.boxShadow = 'var(--shadow-elevated)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.boxShadow = 'var(--shadow-card)';
              }}
            >
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center text-white shadow-sm shrink-0"
                style={{
                  background: 'linear-gradient(to top right, #4A7BA6, #6B9BC4)',
                }}
                aria-hidden="true"
              >
                <SubjectGlyph name="math" className="w-7 h-7" />
              </div>
              <span className="text-xl font-black tracking-tight text-[var(--text-primary)] flex-1">
                {book.name}
              </span>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--text-secondary)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
