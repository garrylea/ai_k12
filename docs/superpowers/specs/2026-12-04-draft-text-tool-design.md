# 草稿白板：文本工具 — 设计文档

日期：2026-12-04
状态：已确认（用户确认方案）
关联：

- PRD §7.12（数学答题草稿白板）
- `docs/superpowers/specs/2026-11-27-draft-shape-copy-paste-design.md`
- `docs/superpowers/specs/2026-11-03-draft-undo-drag-rotate-design.md`
- `apps/web/src/components/markdown.tsx`（Markdown + LaTeX + HTML + SVG 渲染管线）
- `docs/constraints/做题入口.md`（草稿白板挂载与「附上草稿」约定）

## 1. 目标

在草稿白板工具栏中增加「文本」工具，让学生可以直接在演算草稿上写带格式的说明，而不是只能手写。

- 选中「文本」工具后，**点画布的任意位置，就在落点弹出输入框**。
- 输入框接受纯文本、Markdown、LaTeX（`$...$` / `$$...$$` / `\[...\]` / `\(...\)`）、原生 HTML 和内联 SVG。
- `Enter` 确认输入，`Shift+Enter` 换行；中文输入法选词时的 `Enter` 不得误确认；`Esc` 取消。
- 确认后按 Markdown + LaTeX + HTML + SVG 渲染，渲染结果与题面/答案使用同一套渲染管线。
- 在「选中」工具下，**双击（触屏为 350ms 内双击轻点）已有文本**进入编辑模式，预填原文，确认后原地替换。
- 选中文本后 `Ctrl/Cmd+C` 复制、`Ctrl/Cmd+V` 粘贴；从别处复制的纯文本也可以直接粘贴成文本元素。
- 文本参与选中、框选、拖动、Delete 删除、撤销/重做、清空、判题快照。

非目标：

- 不做富文本所见即所得编辑器（不使用 `contenteditable`）；输入仍然是源码框。
- 不做字体、字号、颜色、对齐、文本旋转、文本缩放（本期只负责「能写、能渲染、能移动、能复制」）。
- 不做跨题、跨设备、跨标签页的草稿同步；文本仍随题存在内存中。
- 不改变笔迹/贴图既有交互，不引入服务端字段或接口。

## 2. 方案选型

| 方案 | 结论 | 理由 |
|---|---|---|
| **DOM 覆盖层 + ReactMarkdown 渲染** | 选定 | 复用 `markdown.tsx` 现成管线，Markdown/LaTeX/HTML/SVG 一次到位；文本层不接指针，选中/移动仍由 canvas 统一命中；与贴图层结构一致 |
| canvas `fillText` 直接绘制 | 否决 | Markdown/KaTeX/HTML/SVG 都需要解析与排版，自己画等于重写渲染器；输入后无法选中编辑 |
| `contenteditable` 富文本 | 否决 | 保存的是 HTML 而不是可复现的源码；IME、粘贴清洗、撤销栈与现有画布历史互相冲突；渲染口径不可控 |

文本层位于**贴图之上、笔迹 canvas 之下**：学生可以用笔在文字上批注，文字本身不接收指针事件。命中、选中、拖动由 canvas 用文本元素的 DOM 尺寸做矩形判定。

## 3. 数据模型

### 3.1 类型

```ts
// draft-store.ts
export interface DraftText {
  id: string;       // 前端唯一标识（crypto.randomUUID 不可用时降级随机串）
  x: number;        // board 坐标（与笔迹/贴图同坐标系；scroll-y 模式 y 可超一屏）
  y: number;
  source: string;   // 原始输入：Markdown / LaTeX / HTML / SVG
}
```

不存宽高：渲染宽度由 CSS 约束（`max-width: 280px`，短内容按内容宽），高度由 DOM 自适应。选中框、框选、快照都通过已挂载元素的 `offsetWidth/offsetHeight` 读取；元素尚未挂载（刚创建、正在编辑隐藏）时退回常量 `DEFAULT_TEXT_WIDTH = 280` / `DEFAULT_TEXT_HEIGHT = 40`。

### 3.2 存储

`draft-store.ts` 增加第三个并行 Map，生命周期与笔迹/贴图完全一致：

```ts
const textStore = new Map<string, DraftText[]>();
export function getDraftTexts(key: string): DraftText[];
export function setDraftTexts(key: string, texts: DraftText[]): void;
```

`clearDraft(key)` 同时删除 `textStore` 与历史（沿用现有约定：提交答案、换题时草稿与撤销栈一起清）。

### 3.3 历史

`DraftState` 从 `{ strokes, images }` 扩展为 `{ strokes, images, texts }`：

- `pushState` 的内容去重同时比较三个数组（`sameArray` 按引用）。
- `initHistory` 初始态包含 `texts`。
- `undo/redo` 返回的快照包含 `texts`；`DraftWhiteboard.applyHistoryState` 一并写回视图与 store。
- 写时复制不变量继续有效：**任何修改文本的操作都必须产生新数组 + 新对象**（`{ ...t, source }` / `{ ...t, x, y }`），不得原地改 `DraftText`。已进历史的文本对象只读。

## 4. 组件与渲染

### 4.1 文件划分

| 文件 | 职责 |
|---|---|
| `apps/web/src/components/business/draft-text.ts` | 纯函数：`newDraftTextId()`、`DEFAULT_TEXT_WIDTH`、`copyPlainTextToClipboard()`、`sourceToPlainText()`、`DEFAULT_TEXT_HEIGHT` |
| `apps/web/src/components/business/draft-text-sanitize.ts` | rehype 插件：清洗草稿文本里的危险 HTML/SVG |
| `apps/web/src/components/business/DraftTextLayer.tsx` | 绝对定位文本层；每个文本用 `ReactMarkdown` 渲染；向上登记 DOM 元素用于测尺寸；内部 `TextBody` 用 `React.memo` 只依赖 `source` |
| `apps/web/src/components/business/DraftTextEditor.tsx` | 原位输入框：textarea + 确认/取消 + 快捷键 + 自动高度 |
| `apps/web/src/components/markdown.tsx` | 新增 `draftMarkdownRehypePlugins`（在 `rehypeRaw` 之后插入 sanitizer，再接现有 KaTeX/SVG 管线） |
| `apps/web/src/components/business/DraftWhiteboard.tsx` | 工具、手势、选中、复制粘贴、历史、快照入口 |
| `apps/web/src/components/business/draft-render.ts` | 快照里按纯文本绘制文本块 |

### 4.2 渲染管线

`DraftTextLayer` 每个文本渲染：

```tsx
<ReactMarkdown
  remarkPlugins={markdownRemarkPluginsWithBreaks}
  rehypePlugins={draftMarkdownRehypePlugins}
  components={draftTextComponents}
>
  {preprocessMarkdown(text.source)}
</ReactMarkdown>
```

- `markdownRemarkPluginsWithBreaks`：保留单换行，避免学生一行一段的输入被软换行挤成一段。
- `draftMarkdownRehypePlugins` = `[rehypeRaw, rehypeSanitizeDraftText, rehypeMathInHtml, [rehypeKatex, { output: 'html' }], rehypeSvgAttrNames]`。顺序必须是 **raw → sanitize → 公式 → KaTeX → SVG 属性名**：sanitize 必须在 raw 之后才能看到真实元素，又必须在 KaTeX 之前，不能把 KaTeX 生成的节点当外来 HTML。
- `draftTextComponents` 从 `markdownComponents` 扩展，`img` 走 `MarkdownImg` 且 `zoomable={false}`（文本层不接指针，放大浮层没有意义）。保留表格边框与 `MarkdownParagraph` 图注逻辑。
- 容器类名 `md-prose`，颜色 `var(--text-primary)`，字号 14px、行高 1.6；`max-width: 280px`、`word-break: break-word`。
- 文本层整体 `pointer-events: none`；`user-select: none` 避免拖动时选中文字。

### 4.3 安全清洗

草稿文本可能来自系统剪贴板，必须当作不可信 HTML 处理。`rehypeSanitizeDraftText` 采用**黑名单 + 属性过滤**：

- 整棵删除的元素：`script`、`style`、`iframe`、`frame`、`frameset`、`object`、`embed`、`link`、`meta`、`base`、`form`、`input`、`button`、`select`、`textarea`、`template`、`noscript`、`video`、`audio`、`source`、`track`。
- 删除所有以 `on` 开头的属性（`onerror`、`onclick`、`onload`…）。
- 删除 `srcdoc`、`formaction`、`action`、`method`、`id`。
- 删除 `style` 属性：不解析 CSS，直接丢弃，避免 `position: fixed`、`z-index` 逃出画板或遮盖页面。
- `href` / `xlink:href` / `src`：仅允许 `http:`、`https:`、`mailto:`、`data:image/` 与相对路径；出现 `javascript:`、`vbscript:`、`data:text/html` 等一律删除该属性。
- `svg` 本身与 `path/circle/line/rect/polygon/polyline/text/ellipse/g/defs/use/marker` 等几何元素保留；KaTeX 的 `span/math` 结构不主动删除。

清洗只作用于草稿文本，不修改 `markdown.tsx` 现有题面/解析渲染的插件数组，避免影响题库内容。

## 5. 工具与手势

### 5.1 工具

`Tool` 增加 `'text'`；工具栏在「手写笔」后放置文本按钮（线性 T 图标，`title="文本（点画布输入 Markdown/LaTeX/HTML/SVG）"`）。`cursorForTool('text')` 返回 `text`。

### 5.2 创建流程

状态机（`editing` 状态）：

```ts
interface EditingText {
  id: string | null;  // null = 新建
  x: number;
  y: number;
  source: string;
  width: number;      // 编辑器宽度（夹在画板内）
}
```

1. `tool === 'text'` 且画布 `pointerdown`：不落笔、不进入任何图形手势，计算落点与宽度后 `setEditing({ id: null, x, y, source: '', width })`。
2. 落点夹取：`width = min(280, max(120, boardW - 16))`；`x = clamp(p.x, 0, max(0, boardW - width))`；`y = max(0, p.y)`。scroll-y 的 `p.y` 已是板坐标，不额外加滚动。
3. `Enter`（非 Shift、非 IME 组合）：若 `source.trim()` 为空 → 直接关闭，不创建；否则创建 `DraftText`，追加新数组、落 store、`pushHistory`、关闭编辑器。
4. `Shift+Enter`：插入换行，不提交。
5. `Esc`：取消，不创建。
6. 编辑器下方的「取消 / 确认」按钮与遮罩层点击：确认按 Enter 同口径处理（空白即取消），取消直接关闭。按钮供 iPad 无实体键盘时使用。

### 5.3 编辑已有文本

在「选中」工具下命中文本后：

- 记录本次点按（`{ id, at }`）；若 350ms 内再次点按同一文本，视为双击，打开编辑器，`id` 为该文本、`source` 为原文、位置为该文本的 `x/y`、宽度取实测宽（夹在画板内）。
- 打开编辑器时该文本从 `DraftTextLayer` 隐藏（避免原文与输入框重叠）；确认后替换为新对象，取消则原样显示。
- 确认时 `source.trim()` 为空 → 删除该文本（记一步历史）；内容未变 → 只关闭，不记历史。
- 双击判定只在「选中」工具生效；「文本」工具单击画布永远新建（避免和「点一下已有文本却新建重叠元素」混淆）。

### 5.4 选中与移动

- 命中优先级：笔迹 → 文本 → 贴图（与图层顺序一致，canvas 笔迹在最上层）。
- 文本命中 = 点落在 `{ x, y, offsetWidth, offsetHeight }` 矩形内（外扩 4px 与贴图一致）。
- 文本参与框选（包围盒相交）与 Shift 加选。
- 拖动：起手记录每个选中文本的原 `x/y`；`pointermove` 用「起点快照 + 总位移」绝对定位，`Math.max(0, Math.round(...))`；逐帧 `setDraftTexts`，抬手时 `pushHistory` 一次（与贴图相同）。
- 文本不参与旋转：`drawSelectionOverlay` 增加文本虚线框；当选中集合包含文本时**不绘制旋转手柄**，避免只旋转笔迹造成文字与图形错位。
- Delete/Backspace：删除选中文本；清空按钮同时清空文本。

### 5.5 文本层尺寸登记

`DraftTextLayer` 通过 `onEl(id, el | null)` 维护 `Map<string, HTMLDivElement>`。父级 `textElsRef` 用于：

- 选中框/框选/拖动命中；
- 旋转手柄抑制判断（不需要高度，但统一取）；
- 快照时导出 `offsetWidth/offsetHeight` 与 `innerText`。

## 6. 复制、粘贴与快捷键

### 6.1 内部剪贴板

```ts
const textClipboardRef = useRef<{ source: string; x: number; y: number } | null>(null);
const textPasteGenerationRef = useRef(0);
```

复制多个文本时，源码按 `\n\n` 连接成一个元素（本期不保持多元素相对布局）；`x/y` 取选区中最小 `x`、最小 `y`。

### 6.2 复制

`document.keydown`（仅在 `tool === 'select'`）：

- 焦点在可编辑元素（`isEditableTarget`）→ 放行。
- 有手势进行中（`gestureBusy`）→ 忽略。
- 选中文本非空：
  - `textClipboardRef = { source, x, y }`，清空 `strokeClipboardRef`，`textPasteGenerationRef = 0`。
  - 调用 `copyPlainTextToClipboard(source)`：优先 `navigator.clipboard.writeText`；不可用（HTTP 局域网、权限拒绝）时用临时 `textarea + document.execCommand('copy')` 兜底；失败只 `console.warn`，不影响内部剪贴板。
  - `preventDefault()`。
- 没有选中文本、选中笔迹非空 → 走现有图形复制逻辑，同时清空 `textClipboardRef`。
- 两者都没有 → 放行原生复制。

复制不写 store、不记历史。

### 6.3 粘贴优先级

统一到一个 `document.paste` 监听（替换现有「选中图形粘贴」effect，并让图片粘贴监听感知内部文本剪贴板）：

1. `gestureBusy()` → 忽略。
2. 内部图形剪贴板非空且 `tool === 'select'` → 现有图形粘贴逻辑（**优先于图片**：既有行为/回归测试要求，即使焦点在输入框、系统剪贴板仍是旧图片也先粘图形）。
3. `isEditableTarget(e.target)` → 放行（输入框/textarea 内原生粘贴）。
4. 剪贴板含图片文件 → 放行给现有图片粘贴监听（图片监听只在内部图形剪贴板存在时跳过；内部文本不与图片争用）。
5. 内部文本剪贴板非空：
   - `preventDefault()`；`textPasteGenerationRef += 1`；
   - 新文本位置 `x + 20 * gen`、`y + 20 * gen`；连续粘贴形成 20/40/60px 台阶；
   - 追加、落 store、`pushHistory` 一次、选中新文本。
6. 系统剪贴板 `text/plain` 非空：
   - `preventDefault()`；
   - 在「最后指针位置」创建文本元素；没有指针位置时取当前视口中央（scroll-y 用 `wrap.scrollTop + wrap.clientHeight / 2`）；
   - 位置夹在画板内；`pushHistory`；选中新文本。
7. 其它 → 放行。

### 6.4 与现有快捷键的关系

| 按键 | 行为 |
|---|---|
| `Ctrl/Cmd+C` | 选中文本 → 复制文本源码；没有文本选区 → 现有图形复制；都没有 → 原生 |
| `Ctrl/Cmd+V` | 内部文本 → 粘贴文本；否则内部图形 → 粘贴图形；否则系统纯文本 → 粘贴成文本；系统图片 → 现有图片粘贴 |
| `Enter` | 编辑器内确认（非 IME、非 Shift） |
| `Shift+Enter` | 编辑器内换行 |
| `Esc` | 编辑器内取消 |
| `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` / `Ctrl+Y` | 文本创建/编辑/移动/粘贴/删除都各记一步，可撤销重做 |
| `Delete/Backspace` | 删除选中文本（焦点不在输入框时） |

## 7. 判题快照

`renderDraftSnapshot` 增加可选的 `texts` 参数：

```ts
texts?: Array<{ x: number; y: number; w: number; text: string }>;
```

- 空草稿判定改为「笔迹、贴图、文本三者都为空」才返回 `null`。
- 绘制顺序：白底 → 贴图 → 文本 → 笔迹（与页面图层顺序一致）。
- 文本绘制：黑色 14px system-ui 字体、行高 22px、按 `w` 逐字符/逐词换行；保留 `\n`；超出画板高度的行自然裁掉。
- 文本内容来源：优先 `DraftTextLayer` 已挂载元素的 `innerText`（学生看到的可见文本，KaTeX 会给出可见符号）；元素不存在时用 `sourceToPlainText(source)`（`DOMParser` 去标签、`<br>`/块级闭合转换行、去多余空行）。
- 快照只用于 AI 判题，允许「纯文本近似」而不追求与页面像素一致；此口径写入文档，避免后续误判为 bug。

## 8. 边界与错误

- **空内容**：`trim()` 为空不创建；编辑已有文本清空后确认 = 删除该文本。
- **超长文本**：不做硬截断；文本层 `max-width` 固定、高度自适应，画板 `overflow` 裁剪；快照按画板高度裁掉超出部分。
- **IME**：`Enter` 处理必须检查 `e.nativeEvent.isComposing || e.keyCode === 229`，输入法选词的回车不能提交。
- **剪贴板 API 不可用**：`copyPlainTextToClipboard` 吞异常，内部复制粘贴仍可用。
- **切题/卸载时正在编辑**：编辑器随 `questionId` effect 关闭并清空，不写入新题；文本层按题 key 重新加载。
- **元素未挂载时命中**：`textBounds` 退回默认宽高，避免刚创建后第一帧无法选中。
- **手势中被切工具**：沿用现有「按起手手势收尾」约定；文本移动手势在 `selectUp/cancelSelect` 中收尾，不在 `pointerup` 时按当前 `tool` 分发。
- **文本层与 canvas 指针**：文本层 `pointer-events: none`，所有命中/拖动仍由 canvas 处理；编辑器期间用全画板透明遮罩接住点击，避免误落笔。
- **旋转**：选中集合含文本时不给旋转手柄；文本 `x/y` 不随笔迹旋转。

## 9. 测试

### 9.1 组件交互（`DraftWhiteboard.test.tsx` 或新增 `DraftWhiteboard.text.test.tsx`）

1. 文本工具点画布 → 出现 textarea；输入 `**粗体**` 后 Enter → `getDraftTexts('q1')` 有一条，页面出现 `<strong>粗体</strong>`。
2. `Shift+Enter` 只换行不提交；随后 Enter 才提交，源码保留换行。
3. `Esc` 取消后不新增文本。
4. 空白内容 Enter 不新增。
5. 选中工具下 350ms 内双击文本 → 编辑器预填原文；修改后 Enter → 原文被替换，历史只多一步。
6. 选中文本后 `Ctrl+C`、`Ctrl+V` → 新增一条文本，位置相对原文本 `(+20, +20)`；再次粘贴 `(+40, +40)`。
7. 系统剪贴板只有 `text/plain` 时 `Ctrl+V` → 在最后指针位置新增文本。
8. 粘贴系统图片时不生成文本元素（图片链路不回归）。
9. 选中文本拖动 → 坐标改变，抬手后一步撤销可回到原位。
10. Delete 删除选中文本；撤销恢复。
11. 清空按钮同时清空文本，撤销可恢复。
12. 切题后不显示上一题文本。

### 9.2 安全与快照（纯函数测试）

1. `rehypeSanitizeDraftText`：`<script>`、`<iframe>`、`style`、`onerror`、`javascript:` 链接全部被移除；普通 `<b>`、`<table>`、`<svg><circle/></svg>` 保留。
2. `sourceToPlainText`：HTML 标签去掉、`<br>`/`</p>` 转换行、实体解码。
3. `renderDraftSnapshot`：只有文本（无笔迹/贴图）时不再返回 `null`；文本按 `texts` 绘制，空文本不绘制。
4. 现有 `renderDraftSnapshot` 回归：无笔迹/贴图/文本仍返回 `null`，尺寸为 0 仍返回 `null`。

### 9.3 验证命令

```bash
cd apps/web && npx vitest run src/components/business/DraftWhiteboard.test.tsx src/components/business/DraftWhiteboard.text.test.tsx src/components/business/draft-render.test.ts
cd apps/web && npm test
cd apps/web && npm run build
cd apps/web && npm run lint
```

## 10. 文档同步

- PRD §7.12「功能范围（第一版）」增加「文本」条目；「撤销/重做」条目补文本创建/编辑/移动/粘贴/删除；「复制粘贴」条目补文本源码复制与系统纯文本粘贴。
- `docs/constraints/做题入口.md` 草稿白板相关段落补「文本工具复用 Markdown 管线、文本层在 canvas 之下、文本不参与旋转」。
- `docs/ai-core-changelog.md` 记录本次功能、快捷键、快照口径与验证结果。
- 本设计文档作为实现计划与验收依据。

## 11. 验收标准

1. 工具栏出现「文本」工具；点画布弹出输入框，输入 Markdown + LaTeX + HTML + SVG，Enter 后按同一套管线渲染。
2. `Shift+Enter` 换行、`Esc` 取消、中文输入法回车不误提交。
3. 选中工具双击文本进入编辑，确认后原地更新；清空后确认删除该文本。
4. 文本可点选、框选、拖动、Delete 删除；撤销/重做/清空行为与笔迹/贴图一致。
5. 选中文本 `Ctrl/Cmd+C` 复制源码到系统剪贴板；`Ctrl/Cmd+V` 生成偏移副本；系统纯文本可直接粘贴成文本元素。
6. 文本不参与旋转；选中文本时不出现旋转手柄。
7. 判题快照包含文本的纯文本近似；没有内容时仍不附草稿图。
8. `script`/`onerror`/`javascript:` 等危险内容不会执行、不会进入 DOM。
9. 现有笔迹、贴图、图形复制粘贴、图片粘贴、撤销重做全部回归通过。
