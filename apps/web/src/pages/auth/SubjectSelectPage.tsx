import { useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Subject } from '@/types';
import { fetchSubjects } from '@/services/api';
import { getAuthItem } from '@/services/authStorage';
import { PageHeader } from '@/components/base';
import { StudentAccountActions, SubjectGlyph } from '@/components/business';
import type { SubjectIconName } from '@/subjectConfig';

interface SubjectConfig {
  key: Subject;
  name: string;
  available: boolean;
  /** 学科图标；三科各不同，别再共用一枚书本。 */
  icon: SubjectIconName;
  /** 点击后直达的路径（语文=课本列表，数学=开始学习+数学课本）；不填则走星图。 */
  to?: string;
}

const subjects: SubjectConfig[] = [
  { key: 'chinese', name: '语文', available: true, icon: 'chinese', to: '/student/chinese-textbooks' },
  { key: 'math', name: '数学', available: true, icon: 'math', to: '/student/math-textbooks' },
  { key: 'physics', name: '物理', available: true, icon: 'physics', to: '/student/physics-textbooks' },
  { key: 'english', name: '英语', available: false, icon: 'english' },
];

export default function SubjectSelectPage() {
  const navigate = useNavigate();
  const [username, setUsername] = useState('同学');
  // Map subject code -> numeric id from the server, so we pass a real subjectId
  // to the star map instead of a hardcoded value.
  const [subjectIdByCode, setSubjectIdByCode] = useState<Record<string, number>>({});

  useEffect(() => {
    const stored = getAuthItem('username');
    if (stored) setUsername(stored);
    fetchSubjects()
      .then((list) => {
        const map: Record<string, number> = {};
        for (const s of list) map[s.code] = s.id;
        setSubjectIdByCode(map);
      })
      .catch(() => {
        // leave empty; handleSelect guards against missing id
      });
  }, []);

  const handleSelect = (subject: SubjectConfig) => {
    if (!subject.available) return;
    if (subject.to) {
      navigate(subject.to);
      return;
    }
    const subjectId = subjectIdByCode[subject.key];
    if (!subjectId) return; // subjects not loaded yet
    navigate('/student/star-map', { state: { subjectId } });
  };

  return (
    <div
      data-theme="student-day"
      className="min-h-screen flex flex-col items-center justify-center p-4"
      style={{ backgroundColor: 'var(--bg-page)' }}
    >
      <div className="w-full max-w-4xl px-4 sm:px-8">
        {/* 返回按钮与问候语作为兄弟元素，参照 StarMapPage header 模式；
            底边框即分割线（贴近标题、远离下方选科卡片） */}
        <PageHeader
          to="/student/entry"
          title={`你好，${username}！`}
          titleClassName="text-4xl font-extrabold"
          actions={<StudentAccountActions />}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-12">
          {subjects.map((subject) =>
            subject.available ? (
              <button
                key={subject.key}
                onClick={() => handleSelect(subject)}
                className="h-64 rounded-3xl bg-white p-8 flex flex-col items-center justify-center gap-4 transition-all duration-300 hover:-translate-y-1 focus:outline-none focus:ring-4 focus:ring-[var(--brand-500)]/20"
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
                aria-label={`选择${subject.name}`}
              >
                <div
                  className="w-20 h-20 rounded-2xl flex items-center justify-center text-white shadow-sm"
                  style={{
                    background: 'linear-gradient(to top right, #FF6B35, #FF8C61)',
                  }}
                  aria-hidden="true"
                >
                  <SubjectGlyph name={subject.icon} />
                </div>
                <span className="text-3xl font-black tracking-tight text-[var(--text-primary)]">
                  {subject.name}
                </span>
              </button>
            ) : (
              <div
                key={subject.key}
                className="h-64 rounded-3xl bg-white p-8 flex flex-col items-center justify-center gap-4 cursor-not-allowed"
                style={{
                  border: '1px solid rgb(241, 245, 249)',
                  backgroundColor: 'rgba(248, 250, 252, 0.3)',
                  opacity: 0.55,
                }}
                aria-label={`${subject.name}暂未开放`}
              >
                <div
                  className="w-20 h-20 rounded-2xl flex items-center justify-center text-slate-500 shadow-sm"
                  style={{
                    background: 'linear-gradient(to top right, #f1f5f9, #e2e8f0)',
                  }}
                  aria-hidden="true"
                >
                  <SubjectGlyph name={subject.icon} />
                </div>
                <span className="text-3xl font-black tracking-tight text-slate-500">
                  {subject.name}
                </span>
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
