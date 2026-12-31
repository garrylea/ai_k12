import { PageHeader } from '@/components/base';
import { StudentAccountActions, SubjectGlyph } from '@/components/business';

/** 人教版初中物理课本，文件落在 tools/crawler/data/物理/初中/人教版，由后端挂到 /textbooks/physics/。 */
const textbooks = [
  { name: '八年级上册', file: '八上.pdf' },
  { name: '八年级下册', file: '八下.pdf' },
  { name: '九年级全一册', file: '九年级.pdf' },
];

const PDF_BASE = '/textbooks/physics/';

export default function PhysicsTextbooksPage() {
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
          title="物理"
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
                  background: 'linear-gradient(to top right, #4A9B6E, #6FBE92)',
                }}
                aria-hidden="true"
              >
                <SubjectGlyph name="physics" className="w-7 h-7" />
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
