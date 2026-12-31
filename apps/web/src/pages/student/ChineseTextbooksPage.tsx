import { PageHeader } from '@/components/base';
import { StudentAccountActions, SubjectGlyph } from '@/components/business';

/** 统编版初中语文课本，文件落在 tools/crawler/data/语文/初中/统编版，由后端挂到 /textbooks/。 */
const textbooks = [
  { name: '七年级上册', file: '七上.pdf' },
  { name: '七年级下册', file: '七下.pdf' },
  { name: '八年级上册', file: '八上.pdf' },
  { name: '八年级下册', file: '八下.pdf' },
  { name: '九年级上册', file: '九上.pdf' },
  { name: '九年级下册', file: '九下.pdf' },
];

const PDF_BASE = '/textbooks/';

export default function ChineseTextbooksPage() {
  const openPdf = (file: string) => {
    window.open(encodeURI(PDF_BASE + file), '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      data-theme="student-day"
      className="min-h-screen flex flex-col items-center p-6 md:p-12"
      style={{ backgroundColor: 'var(--bg-page)' }}
    >
      <div className="w-full max-w-xl">
        <PageHeader
          to="/student/subjects"
          title="语文课本"
          titleClassName="text-4xl font-extrabold"
          actions={<StudentAccountActions />}
        />

        <div className="flex flex-col gap-3 mt-12">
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
                  background: 'linear-gradient(to top right, #FF6B35, #FF8C61)',
                }}
                aria-hidden="true"
              >
                <SubjectGlyph name="chinese" className="w-7 h-7" />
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
