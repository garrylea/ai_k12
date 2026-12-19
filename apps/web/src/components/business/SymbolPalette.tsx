export interface SymbolDef {
  label: string;
  latex: string;
  group: string;
  /** 悬浮提示；缺省时显示 latex（多行模板需自备简短说明） */
  title?: string;
}

// 分类讨论（分段函数）模板。三个约束都不能改：
//   1. $$ 必须独占一行——预览区 LatexPreview 的逐行补 $ 逻辑不会碰它，
//      remark-math 才会识别为 display 公式（居中放大，cases 才好看）；
//      `$$` 与内容同行会被当行内公式解析并报 KaTeX 错。
//   2. $0 是光标标记，由 LatexEditor 消费后丢弃；光标落在第一行空位。
//   3. 模板末尾必须带换行——否则紧跟后续文字（如 `$$def`）会报 KaTeX 错。
const CASES_TEMPLATE = '$$\n\\begin{cases}\n  $0 & \\\\\n   & \n\\end{cases}\n$$\n';

const SYMBOLS: SymbolDef[] = [
  { group: '运算', label: '÷', latex: '\\div' },
  { group: '运算', label: '×', latex: '\\times' },
  { group: '运算', label: '±', latex: '\\pm' },
  { group: '运算', label: '≤', latex: '\\leq' },
  { group: '运算', label: '≥', latex: '\\geq' },
  { group: '运算', label: '≠', latex: '\\neq' },
  { group: '幂根', label: '√', latex: '\\sqrt{}' },
  { group: '幂根', label: '½', latex: '\\frac{}{}' },
  { group: '几何', label: '∵', latex: '\\because' },
  { group: '几何', label: '∴', latex: '\\therefore' },
  { group: '几何', label: '△', latex: '\\triangle' },
  { group: '几何', label: '∠', latex: '\\angle' },
  { group: '几何', label: '∥', latex: '\\parallel' },
  { group: '几何', label: '⊥', latex: '\\perp' },
  { group: '几何', label: '°', latex: '^{\\circ}' },
  { group: '几何', label: '≅', latex: '\\cong' },
  { group: '几何', label: '∼', latex: '\\sim' },
  { group: '其它', label: '->', latex: '\\rightarrow' },
  { group: '其它', label: 'π', latex: '\\pi' },
  { group: '物理', label: 'Ω', latex: '\\Omega' },
  { group: '分段', label: '{', latex: CASES_TEMPLATE, title: '分类讨论（分段函数）\\begin{cases}…\\end{cases}' },
];

/** 21 个符号固定 11 列 → 永远两行；等宽单元格按列对齐，窄容器里也只收缩不换行。 */
const PALETTE_COLUMNS = 11;

export function SymbolPalette({ onInsert, disabled = false }: {
  onInsert: (latex: string) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="grid gap-1 px-1.5 py-1.5 border-b border-[var(--bg-subtle)]"
      style={{ gridTemplateColumns: `repeat(${PALETTE_COLUMNS}, minmax(0, 1fr))` }}
    >
      {SYMBOLS.map(s => (
        <button
          key={s.label}
          type="button"
          disabled={disabled}
          onClick={() => onInsert(`${s.latex} `)}
          className={[
            'flex items-center justify-center w-full min-w-0 h-7 px-0 rounded-md text-xs leading-none',
            'bg-[var(--bg-subtle)] hover:bg-[var(--brand-500)] hover:text-white',
            'border border-[var(--bg-subtle)] transition-colors',
          ].join(' ')}
          title={s.title ?? s.latex}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}
