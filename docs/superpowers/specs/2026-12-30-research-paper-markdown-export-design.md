# 教研试卷 Markdown 导出设计

日期：2026-12-30 ｜ 状态：已与用户确认设计

## 1. 背景与目标

教研员在试卷详情页查看题目时，需要把试卷或选中的题目导出成可离线保存、可拷贝转发的 Markdown 文件。导出内容需要保留题面里的 Markdown、LaTeX、原生 HTML 与内联 SVG，并把本地配图一并打包成单个可完整显示的文件。

本期目标：

1. 试卷详情页支持「导出全卷」与「导出所选题目」。
2. 试卷列表页每套试卷支持快捷「导出」全卷。
3. 导出单个 `.md` 文件，位图配图以 base64 内嵌；LaTeX、HTML、SVG 原样保留。
4. 公共材料（`materialUrl`）放在题干前，私有材料（`materialText`）放在题干后，随后是原位配图与选项。
5. 公共材料在同一道题内重复输出（每题都带），不做跨题去重。
6. 不导出答案、解析、思路。

## 2. 已确认的决策

| 决策点 | 结论 |
|---|---|
| 实现位置 | 纯前端拼装 Markdown，不新增后端接口，不改数据库/API 文档 |
| 文件形态 | 单个 `.md` 文件；本地 PNG/JPG 等位图转 base64 data URL 内嵌 |
| 导出范围 | 只导题面：公共材料、题干、私有材料、原位配图、选项；不导答案/解析/思路 |
| 配图位置 | 原位保留，不抽出独立配图区；不拆散 HTML 表格里的图文 |
| 公共材料重复 | 每题都重复输出同一份公共材料，即使多题共用同一 `materialUrl` |
| 题序 | 按卷内题目顺序（接口返回顺序：`question_no, sub_no`），不按勾选顺序 |
| 题号展示 | 与详情页一致：`questionNo`，有 `subNo` 时为 `questionNo(subNo)` |
| 失败处理 | 任一本地公共材料或图片加载失败则中止导出，不生成残缺文件 |
| 权限 | 沿用现有 `/research` 页面鉴权，不新增服务端权限逻辑 |

## 3. 页面交互

### 3.1 试卷详情页 `ResearchPaperDetailPage`

- 题目表格最左侧新增勾选列：
  - 表头复选框支持全选/取消全选；部分选中时显示半选态（`indeterminate`）。
  - 每行复选框绑定题目 `id`，`data-testid="question-select-${id}"`。
  - 显示当前已选数量（如 `已选 3 题`）。
- 顶部操作区新增两个按钮：
  - `导出全卷`（`data-testid="paper-export-all"`）：导出该卷全部题目。
  - `导出所选（N）`（`data-testid="paper-export-selected"`）：`N=0` 时禁用，导出勾选的题目。
  - 导出进行中两个按钮均禁用，文案显示「导出中…」，防止重复触发。
- 导出成功后直接触发浏览器下载 `<试卷标题>.md`；失败用 toast 提示错误信息，保留当前勾选。
- 详情重新加载（保存、新增、引用、删除后）时，从已选集合中剔除已不存在的题目 id。
- 表格新增勾选列后需同步调整列宽与现有测试。

### 3.2 试卷列表页 `ResearchPapersPage`

- 操作列在「删除」旁新增「导出」按钮（`data-testid="paper-export-${id}"`）。
- 点击后按试卷 id 调 `getResearchPaper(id)` 获取详情，再导出全卷。
- 导出中该行按钮禁用并显示「导出中…」，失败 toast 提示。
- 与详情页共用同一个导出模块，不重复实现 Markdown 生成与下载逻辑。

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
2. 公共材料：`materialUrl` 非空时读取对应 `content.md` 全文，放在题干前；每道题都独立输出，即使相邻题共用同一 `materialUrl`。
3. 题干：`content` 原文放在公共材料之后。
4. 私有材料：`materialText` 非空时放在题干之后。
5. 选项：`options` 按数组顺序逐项输出为独立段落 `**{label}.** {text}`；`options` 为空则不输出选项块。不自动补判断题的「对/错」选项。
6. 原文中的 Markdown、LaTeX（`$...$` / `$$...$$`）、原生 HTML、内联 SVG 原样保留；不调用 `preprocessMarkdown` / `renderToString` 等渲染转换，不转成 KaTeX HTML。
7. 不输出 `answer`、`explanation`、`approach`、题型、来源、知识点等其它字段。
8. 文末不追加答案页或其它内容。

## 5. 资源处理

### 5.1 公共材料读取

- 通过 `resolveAsset(materialUrl)` 得到 `/assets/...` 地址，直接 `fetch` 取文本，使用 `cache: 'no-store'`，避免保存材料后的旧缓存影响导出。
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

- Markdown 图片替换后保留原 `alt`，形如 `![alt](data:image/...;base64,...)`；HTML 图片只替换 `src` 属性值，其余属性保留。
- 同一次导出内按已解析地址缓存读取 Promise，同一图片只请求一次。
- 任一本地图片读取失败（非 2xx / 网络错误 / 空文件 / 无可用 MIME）则中止导出，错误信息包含题号与图片地址。
- 不引入大小上限；单文件大小由原题图片总量决定。

### 5.3 文件名与下载

- 文件名取 `paper.title`，将 `\ / : * ? " < > |` 与换行替换为 `_`，去掉首尾空白与末尾点号，最长 80 字符；为空时回退为 `试卷-${paper.id}`；统一追加 `.md`。
- 下载实现：`new Blob([markdown], { type: 'text/markdown;charset=utf-8' })` → `URL.createObjectURL` → 临时 `<a download>` 点击 → 移除并 `revokeObjectURL`。

## 6. 代码结构

新增 `apps/web/src/pages/research/researchPaperExport.ts`：

- `buildResearchPaperMarkdown(input, deps?)`：纯拼装逻辑；输入试卷标题、题目列表、已选 id（可选，缺省为全卷）；依赖可注入（fetch/资源读取）便于单测。
- `exportResearchPaperMarkdown(input, deps?)`：调用拼装逻辑并触发下载；返回文件名与题目数供页面使用。
- 复用 `resolveAsset`（`@/components/markdown`）和题号格式口径，不复制第二套路径解析规则。
- 公共材料读取直接走 `fetch`，不复用页面级 `useMaterialDoc` 缓存。

修改：

- `apps/web/src/pages/research/ResearchPaperDetailPage.tsx`：勾选列、全选、导出按钮、导出中状态、选择集合清理。
- `apps/web/src/pages/research/ResearchPapersPage.tsx`：行内「导出」按钮与加载态。
- 对应页面测试与新增导出模块测试。

不改：

- 后端 `apps/server/src/modules/research/*`；
- `docs/api/openapi.yaml` 与 API 接口文档（无接口变更）；
- 题目数据结构、编辑抽屉、学生端任何逻辑。

## 7. 异常处理

| 场景 | 行为 |
|---|---|
| 未选任何题点「导出所选」 | 按钮禁用，不可点击 |
| 试卷无题目点「导出全卷」 | 按钮禁用，不生成空文件 |
| 公共材料读取失败 | 中止导出，toast 报错含题号，不下载文件 |
| 本地图片读取失败 | 中止导出，toast 报错含题号与图片地址，不下载文件 |
| 外链图片 / data URL | 不请求，原样写入 md |
| 重复点击导出 | 导出中按钮禁用，避免并发重复下载 |
| 删除题目后原勾选仍含该 id | 详情刷新后剔除不存在的 id |
| 文件名含非法字符或为空 | 清洗后回退 `试卷-${paper.id}.md` |

## 8. 测试

新增 `researchPaperExport.test.ts`（或同目录 `__tests__`）：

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

页面测试：

- `ResearchPaperDetailPage.test.tsx`：表格含勾选列（九列）；全选/单选与已选计数；未选时「导出所选」禁用；点「导出全卷」传全部题 id、点「导出所选」传已选 id；导出中禁用；失败 toast；删除/重拉后剔除失效 id。
- `ResearchPapersPage.test.tsx`：每行出现「导出」按钮；点击拉取详情并调用导出；失败 toast。

验证命令（`apps/web`）：`npm test`、`npm run lint`、`npm run build`。

## 9. 文档同步

- `docs/K12智学系统-产品需求文档.md`：教研职责补充试卷 Markdown 导出说明（全卷/所选、单文件内嵌图片、材料与配图顺序、不含答案）。
- `docs/UX-UI设计文档.md`：补充教研试卷详情页勾选导出与列表页快捷导出交互。
- `docs/ai-core-changelog.md`：记录本次教研导出功能。

## 10. 不在本次范围

- 不导出答案、解析、思路；不提供「带答案」开关。
- 不导出 zip 压缩包或单独图片目录。
- 不新增后端导出接口、不签名下载、不写审计日志。
- 不支持自定义导出模板、题号重排、跨卷合并导出。
- 不改变题目展示页与作答页的任何渲染逻辑。
