# 教研试卷 Markdown 导出设计

日期：2026-12-30 ｜ 状态：已与用户确认设计（2026-12-30 修订：入口改为详情页右上角「导出」文字按钮 → 导出对话框；列表页快捷导出移出本期；题目表格保持 8 列不动；下载改为图标按钮；失败在弹窗内显示原因，确认后关闭并停留详情页）

## 1. 背景与目标

教研员在试卷详情页查看题目时，需要把试卷或选中的题目导出成可离线保存、可拷贝转发的 Markdown 文件。导出内容需要保留题面里的 Markdown、LaTeX、原生 HTML 与内联 SVG，并把本地配图一并打包成单个可完整显示的文件。

本期目标：

1. 试卷详情页右上角新增「导出」文字按钮，点开导出对话框，在弹窗内勾选题目后点下载图标按钮开始下载。
2. 导出单个 `.md` 文件，本地配图以 base64 内嵌；LaTeX、HTML、SVG 原样保留。外链图片保持原地址（离线打开不显示，「完整显示」仅对本地配图成立）。
3. 公共材料（`materialUrl`）放在题干前，私有材料（`materialText`）放在题干后，随后是原位配图与选项。
4. 公共材料在同一道题内重复输出（每题都带），不做跨题去重。
5. 不导出答案、解析、思路。

## 2. 已确认的决策

| 决策点 | 结论 |
|---|---|
| 入口形态 | 详情页右上角「导出」文字按钮 → 导出对话框；全选=全部、部分勾选=选题。题目表格不加勾选列、保持现有 8 列 |
| 实现位置 | 纯前端拼装 Markdown，不新增后端接口，不改数据库/API 文档 |
| 文件形态 | 单个 `.md` 文件；本地 PNG/JPG 等位图转 base64 data URL 内嵌 |
| 导出范围 | 只导题面：公共材料、题干、私有材料、原位配图、选项；不导答案/解析/思路 |
| 配图位置 | 原位保留，不抽出独立配图区；不拆散 HTML 表格里的图文 |
| 公共材料重复 | 每题都重复输出同一份公共材料，即使多题共用同一 `materialUrl`（体积后果见 §5.2） |
| 题序 | 按卷内题目顺序（接口返回顺序：`question_no, sub_no`），不按勾选顺序 |
| 题号展示 | 与详情页一致：`questionNo`，有 `subNo` 时为 `questionNo(subNo)` |
| 失败处理 | 任一本地公共材料或图片加载失败则中止导出，不生成残缺文件 |
| 权限 | 沿用现有 `/research` 页面鉴权，不新增服务端权限逻辑 |

## 3. 页面交互

### 3.1 试卷详情页 `ResearchPaperDetailPage`

入口：右上角操作区（现「新增 / 引用」所在的 `ml-auto` 区）新增一个「导出」文字按钮。

- 文字按钮：显示「导出」两字，样式与同区「引用」按钮一致（圆角描边、无 emoji）；`title` / `aria-label` 为「导出 Markdown」，`data-testid="paper-export"`。
- 试卷无题目时禁用；对话框打开期间由模态遮罩阻止页面操作，不再单独维护详情页级导出中状态。
- **题目表格不加勾选列**，保持现有 8 列与列宽，现有表格测试不动。

点击「导出」文字按钮打开「导出 Markdown」对话框（`ResearchPaperExportDialog`，复用 `components/base/Modal` 但不传 `title`，由弹窗内容自行渲染标题「导出 Markdown」，因此右上角不再有额外的 X 关闭按钮）：

- 题目列表按卷内顺序（接口返回 `question_no, sub_no`）逐行展示：复选框 + 题号（`questionNo`，有 `subNo` 时 `questionNo(subNo)`）+ 题干摘要。
- 题干摘要取 `content` 压缩空白后的前 80 字，超出补 `…`；不渲染富文本与图片。
- 列表区限高可滚动（`max-h-[50vh] overflow-y-auto`），不撑破视口。
- 列表顶部「全选」复选框：全选=导出全部，部分勾选=导出所选；部分选中时半选态（`indeterminate`）。**打开时默认全选**。
- 底部显示已选数量（如 `已选 3 / 共 20 题`）。
- 底部按钮：右侧两枚圆形图标按钮——取消（线性 SVG X，`title` / `aria-label` 为「取消」，无文字）与下载（线性 SVG 向下箭头 + 托盘，`title` / `aria-label` 为「下载」，`data-testid="export-download"`，无文字；已选 N=0 时禁用）；两者均用 `rounded-full` 圆形样式。
- 下载进行中：下载图标按钮禁用并切换为旋转 spinner，旁侧显示「导出中…」，防重复触发；同时**禁止关闭对话框**（取消图标按钮禁用、遮罩点击的 `onClose` 忽略），导出完成或失败后恢复可关闭。
- 成功：Markdown 与资源处理完成、触发浏览器下载 `<试卷标题>.md` 后关闭对话框。
- 失败：不触发下载、不关闭对话框；弹窗内显示错误原因（含题号/资源），底部操作区切换为单个「确认」按钮（`data-testid="export-error-confirm"`）。用户点「确认」后关闭对话框，**停留在当前试卷详情页，不跳转试卷列表页**。
- 勾选状态为对话框本地态：打开时按当前题目快照默认全选，关闭即丢弃。模态期间详情数据不变，无需跨重拉清理失效 id。
- 导出逻辑复用 §6 的 `researchPaperExport.ts`，对话框只负责选择与触发，不重复实现 Markdown 生成与下载。

## 4. Markdown 输出格式

每道题按固定顺序输出：公共材料 → 题干 → 私有材料 → 选项。各块之间空一行，不添加「公共材料」/「私有材料」等额外小标题或说明文字，避免污染题面原文。

````markdown
# 试卷标题

## 第 1 题

<公共材料原文，materialUrl 有值时输出>

<题干原文 content，原位图片已内嵌>

<私有材料原文，materialText 有值时输出>

**A.** 选项 A 原文

**B.** 选项 B 原文
````

规则：

1. 文件开头为 `# {paper.title}`，之后每题一个二级标题：
   - 无 `subNo`：`## 第 {questionNo} 题`
   - 有 `subNo`：`## 第 {questionNo}({subNo}) 题`
2. 公共材料：`materialUrl` 非空时读取其指向文档的全文（路径口径见 §5.1），放在题干前；每道题都独立输出，即使相邻题共用同一 `materialUrl`。
3. 题干：`content` 原文放在公共材料之后。
4. 私有材料：`materialText` 非空时放在题干之后。
5. 选项：`options` 按数组顺序逐项输出为独立段落 `**{label}.** {text}`；`options` 为空则不输出选项块。不自动补判断题的「对/错」选项。
6. 原文中的 Markdown、LaTeX（`$...$` / `$$...$$`）、原生 HTML、内联 SVG 原样保留；不调用 `preprocessMarkdown` / `renderToString` 等渲染转换，不转成 KaTeX HTML。
7. 不输出 `answer`、`explanation`、`approach`、题型、来源、知识点等其它字段。
8. 文末不追加答案页或其它内容。

注：私有材料固定放题干后，与既有渲染规则 `materialSlots`（`components/business/answer/materialPlacement.ts`，`materialPosition='before'` 时放题干前，道法小问）**有意不一致**——`ResearchQuestionDetail` 不返回 `materialPosition`，本期不加后端字段，接受固定顺序。教研真题库以数/语/英为主，影响面有限；若后续要覆盖道法小问再评估补字段。

## 5. 资源处理

### 5.1 公共材料读取

- `materialUrl` 本身已是 `materials/.../content.md` 全路径（见 `api.ts` `ResearchQuestionDetail.materialUrl` 注释），**不要再拼 `/content.md`**。直接 `fetch(resolveAsset(materialUrl))` 取文本，使用 `cache: 'no-store'`，避免保存材料后的旧缓存影响导出（对齐 2026-12-10 旧缓存事故）。
- 读取失败（非 2xx / 网络错误 / 空内容）时抛出带题号与资源定位的错误，整次导出中止。

### 5.2 图片内嵌

处理四个文本来源中的图片：

1. 公共材料正文；
2. 题干 `content`；
3. 私有材料 `materialText`；
4. 每个选项的 `text`。

识别两类引用：

- Markdown 图片：`![alt](ref)`、`![alt](<ref>)`、带可选标题的 `![alt](ref "title")`；
- 原生 HTML：`<img ... src="ref" ...>`（单双引号均支持）。

转换规则：

| 引用类型 | 处理 |
|---|---|
| 相对路径（如 `questions/math/x/1.jpg`、`materials/.../fig_01.jpg`） | 经 `resolveAsset` 转为 `/assets/...`，读取后转 data URL 替换原引用 |
| `/uploads/...` | 原地址读取后转 data URL 替换原引用 |
| `data:` | 保持原样 |
| `http://` / `https://` / `//` 外链 | 保持原样，不请求 |
| 内联 `<svg>...</svg>` | 保持原样，不做转换 |

- Markdown 图片替换后保留原 `alt` 与可选 `title`，形如 `![alt](data:image/...;base64,... "title")`；HTML 图片只替换 `src` 属性值，其余属性保留。
- 同一次导出内按已解析地址缓存读取 Promise，同一图片只请求一次。
- 任一本地图片读取失败（非 2xx / 网络错误 / 空文件 / 无可用 MIME）则中止导出，错误信息包含题号与图片地址。
- 不引入大小上限；单文件大小由原题图片总量决定。**注意体积乘数**：公共材料每题重复输出（§2），其正文与内嵌 base64 图片也随之每题重复——同一份带图文章被 N 道题共用时，文件里会出现 N 份相同 base64。「同一图片只 fetch 一次」省的是请求、不是输出字节。语文共享阅读卷等场景可能导出较大的 .md，此为知情接受的取舍（换取单题拷贝自包含）。
- 外链图片（`http(s)://` / `//`）保持原地址、不内嵌：离线打开时不显示。§1「可完整显示」仅对本地配图成立。

### 5.3 文件名与下载

- 文件名取 `paper.title`，将 `\ / : * ? " < > |` 与换行替换为 `_`，去掉首尾空白与末尾点号，最长 80 字符；为空时回退为 `试卷-${paper.id}`；统一追加 `.md`。
- 下载实现：`new Blob([markdown], { type: 'text/markdown;charset=utf-8' })` → `URL.createObjectURL` → 临时 `<a download>` 点击 → 移除并 `revokeObjectURL`。

## 6. 代码结构

新增 `apps/web/src/pages/research/researchPaperExport.ts`：

- `buildResearchPaperMarkdown(input, deps?)`：纯拼装逻辑；输入试卷标题、题目列表、已选 id（可选，缺省为全卷）；依赖可注入（fetch/资源读取）便于单测。
- `exportResearchPaperMarkdown(input, deps?)`：调用拼装逻辑并触发下载；返回文件名与题目数供页面使用。
- 复用 `resolveAsset`（`@/components/markdown`）和题号格式口径，不复制第二套路径解析规则。
- 公共材料读取直接走 `fetch`，不复用页面级 `useMaterialDoc` 缓存。

新增 `apps/web/src/pages/research/ResearchPaperExportDialog.tsx`：

- 导出对话框（全选/部分勾选、半选态、已选计数、下载图标/取消、导出中态、错误态与「确认」关闭）。
- 详情页仅在打开时条件挂载该组件（关闭即卸载）；组件内用 `useState` 以当前题目 id 列表初始化全选，状态随卸载丢弃。
- 只负责选择与触发，Markdown 生成与下载调用 `researchPaperExport.ts`。

修改：

- `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`：右上角操作区新增「导出」文字按钮（无题目时禁用）、挂载导出对话框。**不改题目表格**（保持 8 列与现有列宽/测试）。
- 对应页面测试与新增导出模块、对话框测试。

不改：

- 后端 `apps/server/src/modules/research/*`；
- `docs/api/openapi.yaml` 与 API 接口文档（无接口变更）；
- 题目数据结构、编辑抽屉、学生端任何逻辑；
- 试卷列表页 `ResearchPapersPage`（本期不加快捷导出）、题目表格列结构（保持 8 列）。

## 7. 异常处理

| 场景 | 行为 |
|---|---|
| 对话框内未勾选任何题 | 下载图标按钮禁用（N=0），不可点击 |
| 试卷无题目 | 右上角「导出」文字按钮禁用，不打开对话框、不生成空文件 |
| 公共材料读取失败 | 中止导出，不下载文件；弹窗内显示错误原因（含题号），点「确认」后关闭并停留详情页 |
| 本地图片读取失败 | 中止导出，不下载文件；弹窗内显示错误原因（含题号与图片地址），点「确认」后关闭并停留详情页 |
| 外链图片 / data URL | 不请求，原样写入 md（外链离线不显示） |
| 重复点击下载 | 导出中下载图标按钮禁用并显示 spinner 与「导出中…」，避免并发重复下载 |
| 导出进行中关闭/取消对话框 | 取消图标按钮禁用，遮罩点击忽略；导出完成或失败后恢复，避免关闭后仍触发下载 |
| 下载成功 | 触发浏览器下载后关闭弹窗，停留详情页 |
| 文件名含非法字符或为空 | 清洗后回退 `试卷-${paper.id}.md` |

## 8. 测试

新增 `apps/web/src/pages/research/__tests__/researchPaperExport.test.ts`：

1. 单题输出顺序：公共材料 → 题干 → 私有材料 → 选项；无材料时对应块不出现。
2. 公共材料在同卷多题间每题重复输出（相同 `materialUrl` 不合并）。
3. 只含题面：答案、解析、思路不出现在输出中。
4. LaTeX、原生 HTML、内联 SVG 原样保留，不出现 KaTeX 渲染结果。
5. Markdown 图片与 HTML `<img src>` 的本地相对路径、`/uploads/...` 转为 data URL；`data:` 与外链保持原样。
6. 公共材料与题干/私有材料/选项内的图片均被内嵌。
7. 相同图片资源在一次导出内只 fetch 一次。
8. 公共材料或图片读取失败时 reject，错误信息带题号。
9. 题号含 `subNo` 时输出 `第 N(M) 题`。
10. 文件名清洗与空标题回退。

页面/对话框测试：

- `apps/web/src/pages/research/__tests__/ResearchPaperDetailPage.test.tsx`：右上角出现「导出」文字按钮（`title="导出 Markdown"`、无 SVG）；试卷无题目时禁用；点击打开导出对话框；**题目表格仍为 8 列**（不因导出改列）。
- `apps/web/src/pages/research/__tests__/ResearchPaperExportDialog.test.tsx`：打开默认全选；顶部无关闭 X；全选/取消全选/部分勾选与半选态；已选计数；N=0 时下载图标按钮禁用；全选下载传全部题 id、部分勾选传已选 id（按卷内顺序）；取消与下载为圆形图标按钮（`aria-label="取消"` / `"下载"`，`rounded-full`、无文字）；导出中禁用并显示「导出中…」；导出中遮罩不关闭；成功后关闭；失败时在弹窗内显示错误原因且不关闭，点「确认」后关闭、不跳转页面；取消关闭。

验证命令（`apps/web`）：`npm test`、`npm run lint`、`npm run build`。

## 9. 文档同步

- `docs/K12智学系统-产品需求文档.md`：教研职责补充试卷 Markdown 导出说明（导出图标入口、全部/所选、下载图标、单文件内嵌本地图片、材料与配图顺序、不含答案、失败弹窗确认后留详情页）。
- `docs/UX-UI设计文档.md`：补充教研试卷详情页右上角「导出」文字按钮与导出对话框交互（全选/选题、下载图标、导出中态、错误态确认关闭）。
- `docs/ai-core-changelog.md`：记录本次教研导出功能。

## 10. 不在本次范围

- 不导出答案、解析、思路；不提供「带答案」开关。
- 不导出 zip 压缩包或单独图片目录。
- 不新增后端导出接口、不签名下载、不写审计日志。
- 不支持自定义导出模板、题号重排、跨卷合并导出。
- 不改变题目展示页与作答页的任何渲染逻辑。
- 不在试卷列表页加行内快捷导出（本期只做详情页「导出」文字按钮入口；需要时再评估）。
- 不内嵌外链图片（保持原地址，离线不显示）。
