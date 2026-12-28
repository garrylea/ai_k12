# K12 数据管线使用手册

> **适用于**：数据工程师、开发者
> **最后更新**：2026-09-12
> **关联文档**：[管线总结](./data-refinery-管线总结与后续.md) | [TOC 设计](./data-refinery-TOC目录优先管线设计.md) | [DB 设计](./K12智学系统-数据库设计文档.md)

---

## 1. 管线总览

```
┌──────────┐    ┌──────────────┐    ┌──────────────┐    ┌───────────┐    ┌────────┐
│ crawler  │ →  │  convert_cli │ →  │ extract_cli  │ →  │ publish   │ →  │ MySQL  │
│ (爬虫)   │    │ PDF/Office→MD│    │  MD→JSONL    │    │ _cli      │    │        │
│ PDF/JPG  │    │  (MinerU)    │    │  (LLM标注)   │    │ 图片物化   │    │        │
└──────────┘    └──────────────┘    └──────────────┘    └───────────┘    └────────┘
                                         ↑                                 ↑
                                    toc_parse_cli                  db_loader_cli
                                    (目录→TOC JSON)                (JSONL→MySQL)
                                          ↘ toc_merge ↗
                                       (card标签合并进TOC)

              pipeline_cli（总控：toc_parse → extract → publish → toc_merge → db_loader）
```

> **素材格式**：crawler 自动产出的仍是 PDF / 拆页 JPG；Word（`.doc`/`.docx`）、PPT（`.ppt`/`.pptx`）可**手工放进** `tools/crawler/data`，convert 阶段由 `src/scanner.py` 一并发现、交给 MinerU `extract` 转成 Markdown（该命令原生支持 Office）。发现层与执行层的后缀集合必须一致，见 `docs/constraints/数据管线.md`。

| 步骤 | 工具 | 输入 | 输出 | 核心依赖 |
|------|------|------|------|----------|
| 0 | `crawler` | 网站 URL | PDF / JPG | requests, bs4 |
| 1 | `convert_cli` | PDF / Office / JPG | Markdown (.md) | MinerU CLI |
| 1.5 | `toc_parse_cli` | 目录页 MD | TOC JSON | LLM |
| 2 | `extract_cli` | Markdown (.md) | Cards JSONL | LLM |
| 3 | `publish_cli` | Cards JSONL | Published JSONL + assets | — |
| 3.5 | `toc_merge` | TOC JSON + published JSONL | merged TOC + merge report | — |
| 4 | `db_loader_cli` | Published JSONL | MySQL (cards/questions) | pymysql |
| — | `pipeline_cli` | — | — | 总控 1.5~4（convert 之后一站式） |
| — | `refinery_cli` | — | — | 串联 3+4（旧入口，保留） |

---

## 2. 环境准备

### 2.1 配置文件

所有配置通过 `tools/data-refinery/.env` 设置：

**首跑引导**：无需手写。若 `.env` 缺失，`pipeline_cli` 首次运行时会读取
`apps/server/.env`（deploy.sh 生成，含各 provider 的 BASE_URL/API_KEY 和 DB_*）、
`model-routes.yaml`（模型名）或 `tools/deploy/runtime/deploy.state.json`，
列出已配置的 provider 让你选择一个，自动生成 `.env`（之后再运行不再询问）。
没有这些源文件时会报错提示先运行 `tools/deploy.sh`，或参照
`tools/data-refinery/.env.example` 手动配置。也可以设置环境变量
`REFINERY_PROVIDER=kimi` 跳过交互直接指定。

```bash
# === LLM 配置（extract / toc_parse 共用）===
LLM_PROVIDER=openai                  # openai | kimi | qwen | glm | deepseek | gemini | local | anthropic
LLM_MODEL=deepseek-flash             # 推荐 DeepSeek reasoner
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_AUTH_TOKEN=sk-xxx                # refinery 专属鉴权变量，勿用 ANTHROPIC_* 会被 shell 覆盖
                                     #（fallback 链：LLM_API_KEY -> OPENAI_API_KEY -> ANTHROPIC_API_KEY；
                                     #   token：LLM_AUTH_TOKEN -> ANTHROPIC_AUTH_TOKEN）
LLM_MAX_TOKENS=65536                 # 默认 16384；DeepSeek reasoner 建议 65536
LLM_TIMEOUT=120                      # 秒
LLM_MAX_RETRIES=3                    # LLM 请求失败重试次数（默认 3）
LLM_THINKING=false                   # 开启 thinking 模式（部分 provider 支持）
LLM_ENABLE_CACHE=false               # 开启 provider 侧 prompt 缓存

# === MinerU 配置（convert）===
MINERU_BIN=mineru-open-api           # MinerU CLI 命令（外部依赖，需单独安装）
MINERU_TIMEOUT=300
MINERU_TOKEN=xxx                     # MinerU API token（见下方格式说明）

# === MySQL 配置（db_loader）===
DB_HOST=localhost
DB_PORT=3306
DB_USER=ai_k12
DB_PASS=ai_k12
DB_NAME=ai_k12

# === 路径覆盖（可选）===
REFINERY_INPUT_DIR=tools/crawler/data       # 默认（convert 的素材输入目录）
REFINERY_OUTPUT_DIR=tools/data-refinery/output  # 默认（输出根：md/extracted/toc/published 都在其下）
```

**MINERU_TOKEN 格式（2026-10-28 实测）**：控制台现在发的是 `sk-` 开头的 API Key（约 50 字符），旧版是 `eyJ` 开头的 JWT（约 400 字符，90 天有效），两种都能用。注意：从某些客户端配置页复制到的可能是 `mineru-api/sk-...`（带 provider 前缀），**必须裁掉 `mineru-api/` 只留 `sk-...`**，否则 MinerU 返回 `401 A0202 user authenticate failed`。`convert` 启动时会本地校验格式并给出提示。

### 2.2 依赖安装

```bash
# Crawler
cd tools/crawler && pip install -r requirements.txt

# Data Refinery
cd tools/data-refinery && pip install -r requirements.txt
```

**MinerU CLI（convert 依赖，需单独安装）**：`convert_cli` 调用 `mineru-open-api`
（MinerU 官方免费 CLI，文档转 Markdown）。安装与鉴权：

```bash
pip install mineru          # 安装（提供 mineru-open-api 命令）
mineru-open-api auth         # 首次使用前登录鉴权（Precision Extraction 需要；
                            #   token 写入 MINERU_TOKEN 或由 CLI 自行管理）
```

本项目用的是 `mineru-open-api extract <files> -o <dir>` 精确提取模式（批量上限见
`convert.py` `_BATCH_SIZE`）。详见 https://mineru.net 。

### 2.3 数据库初始化

```bash
cd tools/db && bash install_mysql.sh
```

---

## 3. 爬虫（Crawler）

**位置**：`tools/crawler/`  
**入口**：`python src/crawler_cli.py --site <zgkao|smartedu> [options]`

### 3.1 通用参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--site` | zgkao / smartedu | **必填** | 站点适配器 |
| `--output` | path | `./data` | 输出根目录 |
| `--force` | flag | 否 | 忽略 checkpoint，强制重下 |
| `--dry-run` | flag | 否 | 只检查不下载 |

### 3.2 zgkao — 试卷下载

从 zgkao.com 抓取试卷 PDF（含试卷和答案）。

```bash
# 下载 2024-2025 年海淀区数学试卷
python src/crawler_cli.py --site zgkao \
  --url https://www.zgkao.com/shitiku/89047.html \
  --subject 数学 \
  --year 2024,2025 \
  --district 海淀 \
  --output ./data

# 试运行：查看可下载内容
python src/crawler_cli.py --site zgkao --url https://www.zgkao.com/shitiku/89047.html --dry-run
```

| 参数 | 说明 |
|------|------|
| `--url` | **必填**。zgkao 试卷索引页 URL |
| `--subject` | 学科过滤（如 数学、英语、语文） |
| `--year` | 年份过滤，逗号分隔（如 2024,2025） |
| `--district` | 区县过滤（如 海淀、西城、东城、朝阳） |
| `--grade` | 年级过滤，逗号分隔（zgkao 用 初一/初二/初三/高一/高二/高三） |

**输出结构**：`data/{学科}/初中/{first|second}/{年份}/{试卷名}.pdf`（学期由页面自动识别，判不出时交互询问）

> **迁移提示（破坏性变更，2026-09-12）**：本管线默认输入 `tools/crawler/data`。2026-09-12 前
> 抓取的数据把初三（上）期末错归档到 `second/`、文件名带 `--2025学年-`。修正两步：
>
> ```bash
> cd tools/crawler
> # 1) 先列出来确认，再删（名字里的 `--20xx学年` 是这个 bug 留下的痕迹）
> find data -type f -name '*--20*学年*'
> find data -type f -name '*--20*学年*' -delete
> # 2) 重抓受影响页面。checkpoint 以 PDF URL 为键、与落盘路径无关，
> #    不加 --force 会静默跳过旧 PDF、产出 0 个修正文件
> python src/crawler_cli.py --site zgkao \
>   --url https://www.zgkao.com/shitiku/87761.html --subject 数学 --output ./data --force
> ```
>
> `--force` 只作用于本次运行，比清空 `data/.checkpoint.json` 更精准（后者会让之后每个页面都重下）。
> 也别 `rm -rf data/*/*/second`——`second/` 里还有本来就正确的一模/二模数据。
>
> 目录契约 `{base}/{subject}/{level}/{semester}/{year}/` 不变，仅学期归类更正确；
> `src/toc_parse_cli.py` 同时接受 `first` 与 `second` 作为学期路径段，**下游无需改代码**。

### 3.3 smartedu — 教材下载

从国家中小学智慧教育平台抓取教材预览图。

```bash
# 下载人教版九年级上册数学教材
python src/crawler_cli.py --site smartedu \
  --subject 数学 \
  --level 初中 \
  --grade 九年级 \
  --semester 上册 \
  --publisher 人教版 \
  --output ./data

# 只打印不下载
python src/crawler_cli.py --site smartedu --subject 数学 --level 初中 --dry-run
```

| 参数 | 说明 |
|------|------|
| `--subject` | 学科（数学、语文、英语……） |
| `--level` | 学段（小学 / 初中 / 高中） |
| `--grade` | 年级（如 九年级） |
| `--semester` | 册次（上册 / 下册） |
| `--publisher` | 版本（如 人教版） |
| `--latest-only` | 同书只取最新版（默认开启）。`--no-latest-only` 关闭 |
| `--crawl-delay` | 礼貌延时秒数（默认 smartedu=0.5, zgkao=0） |

**输出结构**：`data/{学科}/初中/{版本}/{年级}/{册次}/{书名}/page_001.jpg …`

### 3.4 断点续传

爬虫自动在 `data/.checkpoint.json` 记录已下载项，下次运行自动跳过。用 `--force` 强制重下。

---

## 4. 数据精炼（Data Refinery）

**位置**：`tools/data-refinery/`  
**工作目录**：所有命令从 `tools/data-refinery/` 运行

### 4.0 统一范围参数（所有阶段同名同义，2026-10-28）

从 convert 到入库的各阶段支持**同一套**范围参数，逗号分隔可多值，参数之间取交集：

| 参数 | 取值 | 说明 |
|---|---|---|
| `--subject` | `语文` / `chinese`（可混写） | 学科（按素材路径第 1 段匹配） |
| `--stage` | `初中` / `junior`（`小学/小学 primary`、`高中/senior`） | 学段 |
| `--term` | `上/下`、`first/second`；教材也可写 `上册/下册` | 学期 |
| `--year` | 4 位年份，如 `2025` | 仅试卷有该维度 |
| `--file` | 关键词，空格等分隔符分词、**所有词都命中**，如 `2026 海淀` | 单卷/单书 |
| `--pages` | `1-6` / `1,3,5-8` | 仅 extract/publish |

- `--questions-only` / `--cards-only` 是入库阶段（db_loader）专属的题/卡类型过滤。
- 干跑时各阶段会打印 `[scope] subject=语文 year=2025 -> N 个文件`，可先确认范围。
- `--file` 是关键词不是文件路径：`--file "2026 海淀"` 会拆成 `2026` 与 `海淀`，两者都在相对路径里才命中（顺序无关、不分大小写）。`import_cli` 会在入口先解析一次——命中 0 份直接报「在 某个目录 下没有同时含「2026」「海淀」的素材」并退出，命中 1 份打印命中的是哪份，命中多份列编号让你选一份（非交互终端直接报错，不猜）。
- 交互选择或单命中解析完成后，后续阶段改用**精确相对路径**，不再把选中的完整路径重新当关键词分词；因此两个卷名互为关键词子集时（如“西城-期末-试卷”与“西城·三帆中学-期末-试卷”），也只会处理选中的那一份。该精确选择器由 `import_cli` 内部透传，`--file` 的公开关键词语义不变。
- 示例：`python src/extract_cli.py --subject 语文 --year 2025 --dry-run`
- 注：`answer_extract_cli` 的 `--subject` 是「覆盖学科识别」（文件名不规范时用），不是过滤条件；它同样支持 `--stage/--term/--year` 过滤定位。

### 4.1 convert_cli — PDF/Office/图片转 Markdown

调用 MinerU 将 PDF / Word / PPT / 拆页 JPG 转为 Markdown。`src/scanner.py` 是唯一素材发现入口：整份文档认 `.pdf` / `.doc` / `.docx` / `.ppt` / `.pptx`，教材拆页图片认 `page_*.jpg`；MinerU `extract` 原生支持这些 Office 格式，命令层不做扩展名过滤。手工放进 `tools/crawler/data` 的 Word 卷子用默认 `--source all` 即可（`--source smartedu` 只认拆页图片，`--source zgkao` 按卷名「试卷/答案」匹配）。同目录同名不同后缀（`foo.pdf` + `foo.docx`）时 PDF 保留原名、Office 那份 rel_path 加 `_docx` 后缀，避免输出目录撞车。

```bash
# 转换所有素材
python src/convert_cli.py

# 只转换 smartedu 教材
python src/convert_cli.py --source smartedu

# 只转换指定书目（关键词分词匹配；逗号分隔多条，条目之间 OR；一条命中多本则全转）
python src/convert_cli.py --source smartedu --materials "（根据2022年版课程标准修订）义务教育教科书·数学九年级上册"

# 批量：列表文件，一行一个关键词（可含空格），# 注释，空行忽略
python src/convert_cli.py --source smartedu --materials-file books.txt

# 按维度精确筛：2025 年 · 下学期 · 全部试卷
python src/convert_cli.py --source zgkao --year 2025 --term 下

# 多值逗号分隔（同参数内取并集）：2026 与 2024 两年
python src/convert_cli.py --source zgkao --year 2026,2024

# 再叠学科/学段；--reconvert 只重转筛出的素材
python src/convert_cli.py --source zgkao --subject 物理 --year 2026 --reconvert
python src/convert_cli.py --source smartedu --stage junior --term 下册

# 重新转换（删除已有输出 + 清 checkpoint）
python src/convert_cli.py --reconvert

# 指定 MinerU 模型版本（vlm / pipeline；不传用 CLI 默认）
python src/convert_cli.py --source zgkao --materials "202407 西城 模拟二" --reconvert --model vlm

# 试运行：查看待处理素材（配合 --materials 可先确认命中哪些书）
python src/convert_cli.py --dry-run
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--input-dir` | path | `tools/crawler/data` | 素材输入目录 |
| `--output-dir` | path | `output`（输出根） | **输出根目录**：MD 落 `{该目录}/md/` 下，不是直接落该目录 |
| `--source` | all / zgkao / smartedu | `all` | 按来源过滤 |
| `--materials` | str | 空 | 只处理命中的素材：逗号分隔多条（条目间 OR），单条内空格等分词、所有词都命中；与 `--materials-file` 取并集 |
| `--materials-file` | path | 空 | 素材列表文件，一行一个关键词，`#` 开头为注释，空行忽略 |
| `--subject` | str | 空 | 学科过滤，精确匹配目录第 1 段（如 `数学`、`语文`），逗号分隔多个 |
| `--stage` | str | 空 | 学段过滤，第 2 段（`初中`/`小学`/`高中`，或 `junior`/`primary`/`senior`），逗号分隔多个 |
| `--term` | str | 空 | 学期过滤：试卷用 `first`/`second`（可写 `上`/`下`），教材用 `上册`/`下册`，逗号分隔多个 |
| `--year` | str | 空 | 年份过滤（4 位，仅试卷，如 `2025`），逗号分隔多个（如 `2026,2024`） |
| `--model` | vlm / pipeline | 空（用 MinerU CLI 默认） | MinerU 模型版本；`import_cli` 调用转换时固定传 `--model vlm` |
| `--force` | flag | 否 | 忽略 checkpoint，处理所有未完成的 |
| `--reconvert` | flag | 否 | 删除已有输出 + 清 checkpoint，全部重转 |
| `--dry-run` | flag | 否 | 只打印不转换 |

**维度过滤（`--subject`/`--stage`/`--term`/`--year`）**：按素材 rel_path 的目录段精确匹配
（试卷 `{学科}/{学段}/{first|second}/{年份}/{试卷名}`，教材 `{学科}/{学段}/{出版社}/{年级}/{上册|下册}/{书名}`），
与 `--materials` 关键词过滤**取交集**。每个参数都可用逗号分隔多个值——**同参数内取并集，参数之间取交集**，
`--materials` 单条内部再按空格等分词、**所有词都命中**（条目之间仍是 OR）。
如 `--year 2026,2024 --subject 数学,物理` = 这两年的数学和物理试卷。学期中英文互通
（`下` = `second` = `下册`，`上` = `first` = `上册`），学段中英文互通（`初中` = `junior`）。
`--year` 只对试卷有效——教材路径不含年份，带 `--year` 筛教材必为空。
`--reconvert` 只作用于筛出的素材，所以「只重转 2025 年下学期的试卷」= `--year 2025 --term 下 --reconvert`。
几个组合的实测命中（2026-09-12，本仓数据，zgkao 共 123 份）：`--year 2025` → 26、
`--year 2026,2024` → 97（26+97=123 互不重叠）；`--term 上`/`--term 下` → 77/46。

**未命中警告**：`--materials` / `--materials-file` 中命中 0 本的条目会打印 `[WARN] 未命中素材: <条目>`
（判定基于全量扫描结果，因此条目只是被 `--source` 排除时不会误报）；任何过滤条件（含 `--source`）
叠加后一个素材都不剩时打印 `[WARN] 过滤条件未命中任何素材`。列表内已转换的书仍按 checkpoint 跳过，
需重转用 `--reconvert`。

**输出**：`output/md/{学科}/{学段}/{版本}/{年级}/{册次}/{书名}/page_001.md …`

### 4.2 toc_parse_cli — 目录解析

用 LLM 从教材目录页 MD 提取完整的章→节→子节层级，输出结构化 TOC JSON。

```bash
# 扫描所有教材的目录页（默认只处理教材，排除试卷）
python src/toc_parse_cli.py

# 指定年级+学期（支持简写）
python src/toc_parse_cli.py --grade 九上                  # 九年级上册
python src/toc_parse_cli.py --grade 9上                   # 同上
python src/toc_parse_cli.py --grade 七下                  # 七年级下册

# 指定学科+出版社
python src/toc_parse_cli.py --subject 数学 --publisher 人教版

# 组合过滤：数学 人教版 九年级上册
python src/toc_parse_cli.py --subject 数学 --publisher 人教版 --grade 九上

# 关键词分词匹配（如 `--book "九年级 下册"`，所有词都命中）
python src/toc_parse_cli.py --book "九年级/下册"

# 重新解析
python src/toc_parse_cli.py --reconvert

# 试运行
python src/toc_parse_cli.py --dry-run
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--input-dir` | path | `output/md` | MD 输入目录 |
| `--output-dir` | path | `output/toc` | TOC JSON 输出目录 |
| `--source` | all / zgkao / smartedu | `smartedu` | 来源过滤（默认 smartedu。只有教材有目录，自动排除试卷） |
| `--subject` | str | — | 学科过滤（如 数学、语文） |
| `--publisher` | str | — | 出版社过滤（如 人教版） |
| `--grade` | str | — | 年级过滤，支持简写：`九上`→九年级上册、`9上`→九年级上册 |
| `--term` | str | — | 学期过滤：上册/下册。`--grade` 简写已含学期时无需单独指定 |
| `--book` | str | — | 关键词分词匹配，如 `九年级 下册`（所有词都命中） |
| `--reconvert` | flag | 否 | 清 checkpoint + 删已有 JSON，重新解析 |
| `--dry-run` | flag | 否 | 只打印目录页不解析 |

**输出**：`output/toc/{学科}/{学段}/{版本}/{年级}/{册次}/{书名}.json`（如 `output/toc/数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册.json`）

**TOC JSON 格式**：见 [TOC 设计文档](./data-refinery-TOC目录优先管线设计.md) §4.1。

**重新解析**：如果 TOC JSON 内容有误（LLM 标错章节），用 `--reconvert` 配合过滤条件重新生成：

```bash
# 重新解析单本教材（推荐：用 --grade 简写定位）
python src/toc_parse_cli.py --reconvert --grade 九下

# 重新解析全部教材
python src/toc_parse_cli.py --reconvert

# 试运行看会清理哪些 checkpoint
python src/toc_parse_cli.py --reconvert --grade 九下 --dry-run
```

### 4.3 extract_cli — Markdown 提取卡片

从 MD 正文页拆分卡片，LLM 标注 card_type/lesson_id/title，输出 JSONL。

> 文件名含「试卷」的走独立切题路径（`question_extract`，按题号切分而非按字数）。
> 该路径在切题前会剔除页面里的公众号二维码图片（`qr_detect.strip_qr_images`）：
> 二维码独占一行则删行，与正文同行则只摘掉引用本身。判定规则是
> `cv2.QRCodeDetector` 解码成功 **且** 二维码占图面积 ≥ 0.3——护栏用于避免
> 「真实配图角落里恰好有一个二维码」被整张误删（实测这类图二维码仅占 0.014）。
> 教材卡路径不走这个过滤器（实测 733 张卡片资源里零二维码）。
> 详见 `docs/superpowers/specs/2026-09-12-qr-code-image-filter-design.md`。

```bash
# 提取所有已转 MD
python src/extract_cli.py

# 只提取 smartedu 教材
python src/extract_cli.py --source smartedu

# 只提取第 8-20 页
python src/extract_cli.py --pages "8-20"

# 只提取指定教材
python src/extract_cli.py --book "九年级/上册"

# 带 TOC 校验 + 自动修正
python src/extract_cli.py --toc output/toc/数学/初中/人教版/九年级/上册/义务教育教科书·数学九年级上册.json

# LLM 节流：每次 LLM 调用后间隔 2 秒
python src/extract_cli.py --interval 2

# LLM 节流：每 10 页一批，批次间停 60 秒（应对 API 限流）
python src/extract_cli.py --batch-size 10 --batch-sleep 60

# 重新提取指定页（清 checkpoint + 删 JSONL）
python src/extract_cli.py --reconvert --pages "8-20"

# 试运行
python src/extract_cli.py --dry-run
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--input-dir` | path | `output/md` | MD 输入目录 |
| `--output-dir` | path | `output`（输出根） | **输出根目录**：JSONL 落 `{该目录}/extracted/` 下，不是直接落该目录 |
| `--source` | all / zgkao / smartedu | `all` | 来源过滤 |
| `--file` | str | — | 关键词匹配（空格等分词、所有词都命中相对路径） |
| `--pages` | str | — | 页码过滤，如 `1-6` 或 `1,3,5-8` |
| `--book` | str | — | 教材路径关键词匹配，如 `九年级 上册` |
| `--force` | flag | 否 | 忽略 checkpoint，不删已有输出 |
| `--reconvert` | flag | 否 | 清 checkpoint + 删已有 JSONL，重新提取 |
| `--toc` | path | — | TOC JSON 路径，启用 lesson_id 校验+修正（单文件模式） |
| `--toc-dir` | path | — | TOC 目录（如 `output/toc`）：按书自动匹配，把合法章节列表注入 LLM prompt（减少标签漂移）+ 逐书后置校验。优先于 `--toc` |
| `--interval` | float | `0` | 每次 LLM 调用后 sleep 秒数（限速节流） |
| `--batch-size` | int | `0` | 每处理 N 页（发生 LLM 调用的页）后进入批次间歇（`0`=不分批） |
| `--batch-sleep` | float | `0` | 批次之间 sleep 秒数（配合 `--batch-size`） |
| `--dry-run` | flag | 否 | 只打印不提取 |

**输出**：`output/extracted/{学科}/…/page_001.jsonl …`  
**TOC 模式额外输出**：`output/extracted/diff_report.json`（`--toc` 单文件模式的差异报告；`--toc-dir` 模式不写此文件，由 toc_merge 的 merge_report 取代）  
**文本归一**：读取每页 MD 后自动把全角括号 `（）` 统一为半角 `()`（OCR 原文同页混用导致题号括号展示不一致；只动括号，`。，；！？` 等其它全角标点保留——详见管线总结 §3 extract 约定）。已抽取的旧 JSONL 不会自动重做，需 `--reconvert` 重抽才吃到归一。

### 4.4 publish_cli — 图片物化与路径改写

读 extracted JSONL，把 MinerU 图片引用物化到 `output/assets/`，改写为规范相对路径。

```bash
# 发布所有
python src/publish_cli.py

# 只发布 smartedu
python src/publish_cli.py --source smartedu

# 只发布某一卷试卷 / 某一本教材（关键词分词匹配）
python src/publish_cli.py --book "数学-初三(上)-202507-海淀-（上）期末考-试卷"

# 只发布指定页（如教材第 8-20 页）
python src/publish_cli.py --pages "8-20"

# 发布指定单页 / 多页
python src/publish_cli.py --pages "12,20"

# 重新发布
python src/publish_cli.py --reconvert

# 试运行
python src/publish_cli.py --dry-run
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--input-dir` | path | `output/extracted` | extracted JSONL 目录 |
| `--output-dir` | path | `output/published` | published 输出目录 |
| `--source` | all / zgkao / smartedu | `all` | 来源过滤 |
| `--book` | str | — | 教材/试卷关键词匹配（空格等分词、所有词都命中），如 `2025 海淀 期末考` |
| `--pages` | str | — | 页码过滤，如 `1-6` 或 `1,3,5-8`（仅 page_*.jsonl，试卷/答案聚合文件不受影响） |
| `--force` | flag | 否 | 忽略 checkpoint |
| `--reconvert` | flag | 否 | 清 checkpoint + 删已有输出 |
| `--dry-run` | flag | 否 | 只打印不发布（与正式发布同口径应用 `--source`/`--pages`/`--book`） |

**输出**：`output/published/…`（JSONL，图片路径已改写）+ `output/assets/…`（物化图片）

### 4.5 db_loader_cli — MySQL 入库

将 published JSONL 加载进 MySQL。支持四种模式。

**版次（edition）维度**：同一出版社不同课标版次的教材（如人教版 2012 课标 vs「（根据2022年版课程标准修订）」2024 新版九上数学）会入库为**各自独立的 textbook_version**（4 元组 `(subject_id, publisher, grade_band, edition)` 唯一），互不覆盖、骨架不混淆。版次标记从**书名前导括号**自动提取（TOC 文件名/书的 rel_path 均可），无前导括号 = 旧版（edition=''）。九上/九下书名不同但前导括号相同 -> 归同一版次，无需为不同册建不同版次。

#### 模式 A：全量重载（默认，向后兼容）

```bash
# 全部入库（先删后插，幂等）
python src/db_loader_cli.py

# 只入库 smartedu cards
python src/db_loader_cli.py --source smartedu

# 试运行
python src/db_loader_cli.py --dry-run

# 库里有业务数据（错题本/answers/progress 等）时，显式清空后重载（不可恢复！）
python src/db_loader_cli.py --purge-business-data
```

**业务数据守卫（FK 保护）**：`answers`/`main_error_books`/`aux_error_books`/`variation_questions`
等业务表对 `questions` 有 `ON DELETE RESTRICT` 外键，`progress`/`homework_submissions`
会挡住 `textbook_versions` 级联删除。full-reload 会先预检这些表：有数据且未传
`--purge-business-data` 时**报错退出**（防止误删学生数据），提示两条出路：
1. 加 `--purge-business-data` 清空上述业务表后重载（学生侧数据不可恢复）
2. 改用模式 C（`--load-cards`，增量入库，不动业务数据）

#### 模式 B：仅建 TOC 骨架

先跑 `toc_parse_cli` 产出 TOC JSON，再用此模式建章节目录。

```bash
# 只建骨架，不入 card
python src/db_loader_cli.py --load-toc --toc-path output/toc/数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册.json
```

#### 模式 C：仅 card 入库（TOC 模式下）

骨架已由 TOC 建好，此模式只把 card 挂到已有 lesson 下。挂卡前会先做**页码锚定**（2026-09-02，`lesson_anchor.py`）：按卡片 `textbook_page`（md 页码）与 TOC 章区间确定性修正章归属（错章重写/「小结」等同名消歧/「复习题 N」归一到该章「小结」），日志输出 `[anchor] offset/corrected/disambiguated/normalized` 便于观测；无 TOC 或偏移推不出时退化为纯按标签匹配。

```bash
# card 入库，不清表，带 TOC 匹配
python src/db_loader_cli.py --load-cards --toc-path output/toc/数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册.json
```

#### 模式 D：单卷重载（试卷）

只重载某一张试卷的题——新增一张卷、或改卷后重发时用（试卷没有像 TOC 骨架那样的增量入口）。

```bash
# 按文件名 stem 找 output/published/ 下的该卷 jsonl，删旧题后重插
python src/db_loader_cli.py --reload-source "数学-初三(上)-202507-海淀-（上）期末考-试卷"

# 试运行：只打印题数，不入库
python src/db_loader_cli.py --reload-source "数学-初三(上)-202507-海淀-（上）期末考-试卷" --dry-run
```

流程：文件名去扩展名匹配 `published/**/<stem>.jsonl` → `parse_paper_meta` 解析卷元数据并 find-or-create `exam_papers`（source_key = 相对路径去 `.jsonl`）→ 按 `paper_id` 删该卷 `paper_questions` 关联 + 孤立 `questions` → 重插。

- **不 reset 其他表**：不像模式 A 那样 `DELETE questions` 全量，其余卷与教材骨架都不受影响。
- **业务数据保护**：该卷题被 `answers`/错题本/变式题引用时，默认**保留旧题行**（仅清 `paper_questions` 关联后重插，日志会列出被挡住的表与行数，跨卷共享的题也保留）；要连旧题行一起删再加 `--purge-paper-data`（学生数据不可恢复）。
- 元数据解析失败时会打印 `[WARN] 无法解析试卷元数据，跳过删除直接重插`——题照样入库但不归组，此时重复跑会产生重复题。
- **与模式 E 的区别**：模式 E 的 `--load-cards` 按 `(paper_id, question_no)` 原址更新（2026-10-28 起），改题不会插重复行；但它**不会删除**新文件里已不存在的题号——整卷重排/删题仍需本模式。

#### 模式 E：范围过滤（单科 / 单卷增量，2026-10-28 推荐）

默认模式会扫 `published/` 全库并把所有学科都处理一遍；只想导某一科/某一卷时加范围过滤，**只碰指定素材，其他学科完全不参与**（不会重载、不会重写）。

```bash
# 只导语文的试卷题（不碰任何教材卡）
python src/db_loader_cli.py --load-cards --subject 语文 --questions-only

# 只导某一张卷 / 某一本书（关键词分词匹配）
python src/db_loader_cli.py --load-cards --file "202507-海淀-模拟二-试卷"

# 只导数学教材卡
python src/db_loader_cli.py --load-cards --subject 数学 --cards-only

# 先看范围（不入库）
python src/db_loader_cli.py --load-cards --subject 语文 --questions-only --dry-run
```

- `--subject` 接受学科 code（`chinese`）或中文目录名（`语文`），按**素材路径首段**匹配，逗号分隔可多选。
- 卡片入库改为**原地 upsert**（唯一键 `lesson_id + sort_order`）：已有卡片 `id` 不变、内容没变就跳过，只有变化行才 UPDATE——不会因为重跑而重写已完成的数据，也不会破坏 `practice_results` / `ai_dialogues` 对 `card_id` 的引用。
- 题目入库按 `(paper_id, question_no)` 原址更新；`answer_verified=1` 的题**不覆盖**（人工核验优先）。
- **范围过滤只能配 `--load-cards`**：默认 full-reload 会 `DELETE` 全库卡片/题目，二者语义冲突，CLI 会直接拒绝执行。

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--input-dir` | path | `output/published` | published 目录 |
| `--source` | all / zgkao / smartedu | `all` | 来源过滤 |
| `--load-toc` | flag | 否 | TOC 模式：只建骨架不入 card（需 `--toc-path` 或 `--toc-dir`） |
| `--load-cards` | flag | 否 | Card 模式：只入库 card，不 reset（可选 `--toc-path`/`--toc-dir`） |
| `--toc-path` | path | — | TOC JSON 路径（单文件） |
| `--toc-dir` | path | — | TOC 目录（如 `output/toc`）：按书自动匹配 merged TOC（优先 `.merged.json`，fallback 初始 `.json`）；`--load-cards` 时对命中的书先建骨架（幂等）再挂卡。优先于 `--toc-path` |
| `--reload-source` | str | — | 模式 D：只重载该卷（文件名去扩展名）；published 下找不到则报错退出 |
| `--purge-paper-data` | flag | 否 | 配合 `--reload-source`：该卷题被业务表引用时，显式删这些业务记录后重载（**不可恢复**） |
| `--subject` | str | — | 模式 E：只加载指定学科（code 或中文名，逗号分隔），按素材路径首段匹配 |
| `--file` | str | — | 模式 E：只加载命中的素材（空格等分词、所有词都命中相对路径；单卷/单书，如 `2025 海淀`） |
| `--questions-only` | flag | 否 | 模式 E：只加载试卷题，不碰教材卡 |
| `--cards-only` | flag | 否 | 模式 E：只加载教材卡，不碰试卷题 |
| `--purge-business-data` | flag | 否 | full-reload 前清空引用 cards/questions 的业务数据（answers/错题本/变式题/作业提交/progress，**不可恢复**）；默认遇业务数据报错退出 |
| `--dry-run` | flag | 否 | 只打印不入库 |

**不传 `--load-*` 时**，行为与旧版完全一致（full-reload：DELETE + 重插）。

### 4.6 refinery_cli — 后段管线串联

一键串联 publish + db_loader。

```bash
# 完整后段
python src/refinery_cli.py

# 指定来源 + 试运行
python src/refinery_cli.py --source smartedu --dry-run

# 只 publish（跳过入库）
python src/refinery_cli.py --skip-load

# 只入库（跳过 publish，要求 published 已存在）
python src/refinery_cli.py --skip-publish

# 库里有业务数据时，清空后全量重载（透传给 db_loader_cli，不可恢复！）
python src/refinery_cli.py --purge-business-data
```

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--source` | all / zgkao / smartedu | `all` | 来源过滤 |
| `--dry-run` | flag | 否 | publish + db_loader 都只打印 |
| `--skip-publish` | flag | 否 | 跳过 publish，直接 db_loader |
| `--skip-load` | flag | 否 | 跳过 db_loader，只 publish |
| `--purge-business-data` | flag | 否 | 透传给 db_loader_cli：full-reload 前清空业务数据（否则遇业务数据报错） |

> 旧入口，保留用于单跑后段。新工作流请用 `pipeline_cli`（§4.7）。

### 4.7 pipeline_cli — 总控管线（推荐入口）

convert 之后的一站式入口：`toc_parse → extract（目录注入）→ publish → toc_merge → db_loader`。

```bash
python src/pipeline_cli.py                          # 无参数：交互式向导（见下）
python src/pipeline_cli.py --source all             # 直接执行全流程（增量入库）
python src/pipeline_cli.py --source smartedu --book "九年级/下册" --pages "8-30"  # 部分提取
python src/pipeline_cli.py --interval 2 --batch-size 10 --batch-sleep 60         # LLM 节流
python src/pipeline_cli.py --purge-business-data   # 全量重载（清学生侧业务数据）
python src/pipeline_cli.py --dry-run                # 试运行
```

**交互式向导**：不带参数运行时逐项询问——

1. **素材来源**：全部 / 仅教材 / 仅试卷
2. **目录提取**：是否跑 toc_parse（试卷来源自动跳过）
3. **卡片范围**：全部 / 部分（列出已转 MD 的书目供选择，教材可再指定页码范围）/ 跳过；
   未跳过时追问**是否强制重做**——选是则忽略已提取记录，重新切割 + LLM 标注 + 重新发布
   （等价 `--reconvert`，仅作用 extract/publish，不动目录）
4. **LLM 模型**：默认用 `.env` 当前配置；列出 deploy 产物（`apps/server/.env` /
   `model-routes.yaml`）中已配置的其他 provider 可选；也可**手动输入自定义模型**
   （provider + 模型名 + Key + Base URL，适合任何未配置的模型，如自建代理）。
   选择**仅本次运行生效，不写入 .env**
5. **入库模式**：增量（默认）/ 全量重载（需二次确认清业务数据）/ 跳过
6. **执行计划**：显示完整计划，`Y` 执行 / `d` 仅试运行（dry-run）/ `n` 取消

带任何参数运行时跳过向导直接执行（兼容脚本化调用）。

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `--source` | all / zgkao / smartedu | `all` | 来源过滤（zgkao 自动跳过 toc/merge——试卷无目录） |
| `--book` | str | — | 只处理指定书目（关键词分词匹配，所有词都命中），作用于 toc_parse 和 extract |
| `--pages` | str | — | 只提取指定页码（如 `8-30`），作用于 extract 和 publish |
| `--reconvert` | flag | 否 | 忽略已提取/已发布记录，重新切割 + 标注 + 发布（仅作用 extract/publish；作用域由 `--book`/`--pages` 限定，未限定则全量重做；目录重解析用 `toc_parse_cli --reconvert` 单独跑） |
| `--dry-run` | flag | 否 | 所有步骤只打印 |
| `--purge-business-data` | flag | 否 | 全量重载前清空业务数据（不可恢复）；默认增量入库（`--load-cards` + merged TOC 建骨架） |
| `--skip-toc` | flag | 否 | 跳过 toc_parse |
| `--skip-extract` | flag | 否 | 跳过 extract |
| `--skip-publish` | flag | 否 | 跳过 publish |
| `--skip-load` | flag | 否 | 跳过 toc_merge + db_loader |
| `--interval` / `--batch-size` / `--batch-sleep` | float/int | `0` | extract 节流透传 |

**内置的目录合并（toc_merge）**：extract 阶段 LLM 标注时已注入初始目录的合法章节列表；
card 分析发现的、目录页没有的新小节（如 `26.1.1`）由 `toc_merge` 在入库前合并进
`output/toc/{书名}.merged.json`（不回写初始 `toc.json`），db_loader 用合并版建骨架后挂卡——
新小节会建成自己的 lesson 行（不再是旧 TOC 模式的「折叠进父节/WARN 跳过」）。
合并报告在同名 `.merge_report.json`（含新增小节/补齐章标题/未解析标签），其中
`section_created_from_subsection`（子节补建父节）与 `unresolved` 项建议人工复核。

---

### 4.8 answer_importer — 题目内容回写（答案/解题思路/解析/题型）

把人工或 AI 产出的题目内容回写 `questions` 表：`answer`（答案）、`approach`（解题思路）、`explanation`（详细解析）、`type`（题型）。默认 dry-run 只出 diff 报告，`--apply` 才写入；幂等可重跑。

> **从试卷自动生成答案文档（2026-10-28）**：`import_cli` 第 5 步已自动完成这一步（默认只补空答案）；需要单独重跑或人工修正时，再按本节两段式操作：先跑 `python src/answer_extract_cli.py --file "<试卷关键词，如 2026 海淀>"`，按学科 case 从「参考答案」段提取（纯程序，不调 LLM），产出 `output/answers/<卷名>.md`，再用本文档的 `--doc --paper-id` 回写。语文/数学走各自 case；提取不到的答案留空并记 `output/answer_issues.jsonl`，绝不猜。完整命令见 `docs/data-refinery-管线总结与后续.md` §4。

> **英语区间答案（2026-11-24）**：`answer_extract_cli` 支持英语答案区的 `1-5 CBBCD`、`6-10 CBABC`、`11-12 BB` 形式，按区间逐题展开并要求答案数严格匹配。答案数不匹配时整行不展开，issue 写入 `output/answer_issues.jsonl`。答案解析独立于切题：即使某题号因题干未切出而不在 questions 中，区间里的答案仍保留在答案文档里，交给 importer 时明确报告为定位失败。

**输入一：JSONL（推荐，可编程批量）** 每行一条记录：

```jsonl
{"question_id": 12345, "answer": "B", "approach": "先配方求顶点，再取对称轴处最值", "explanation": "完整过程…"}
{"paper_id": 3, "question_no": 17, "approach": "利用相似三角形转化", "type": "calculation"}
{"content_hash": "ab12…（64 位十六进制）", "explanation": "……"}
```

- 定位键三选一：`question_id` ｜ `paper_id` + `question_no` ｜ `content_hash`。
- 内容字段至少一个：`answer` / `approach` / `explanation` / `type`；`note` 可选（只回显报告）。
- `null`/空串=不改（不提供「清空字段」）。

**输入二：Markdown 按卷文档**

```markdown
# 试卷：2024 海淀 初三 模拟二

## 1
答案：B
思路：由顶点式 $y=(x-2)^2+3$ 知顶点为 $(2,3)$，开口向上故在对称轴处取最小值。
解析：完整分步过程……

## 17
答案：解：设……所以 $x=2$。
题型：calculation
```

每题必写「答案」；「思路」「解析」「题型」可选；多行内容直接换行续写，空行保留；围栏 ``` 代码块（如内嵌 SVG）原样保留；公式用 `$...$`。字段名允许 Markdown 强调与列表前缀（LLM 生成的文档常见）：`**答案：** A`、`**答案**：A`、`- **答案：** A` 均可识别，值整体被 `**…**` 包住会剥成纯文本。

`--doc` / `--answers` 还认「裸题号 + `###` 字段小标题」写法（即 README §0.1 `--self-built` 的手写样式，答案 PDF 经 MinerU 直转的 md 也常如此），两种写法可混用：

```markdown
# 试卷

1.
### 答案
B
### 思路
代入顶点式。
### 解析
完整分步过程……

2.
### 答案
D
```

题号识别三种：`## <题号>` / `### <题号>` / 独立一行 `<题号>.`（后者后面不能有正文，否则当作解析正文的编号列表）；字段识别 `答案：`（冒号版）与 `### 答案`（小标题版，冒号可有可无），`思路`/`解析`/`题型` 同理。两种写法的题号都对应 `paper_questions.question_no`。

**常用命令**：

```bash
python src/answer_importer_cli.py --records edits.jsonl                 # dry-run：diff 报告，不写库
python src/answer_importer_cli.py --records edits.jsonl --apply         # 确认后写入（输 yes）
python src/answer_importer_cli.py --records edits.jsonl --apply --yes   # 跳过交互确认（编排调用用）
python src/answer_importer_cli.py --doc 答案.md --paper-id 3
python src/answer_importer_cli.py --export --where answer_empty --out to_fill.jsonl
python src/answer_importer_cli.py --list-papers 海淀                    # 列候选（title 或素材原名命中）
```

**选择器 `--where`（只圈范围，不承载内容）**：`--question-id 1,2,10-20`、`--paper-id` / `--paper-title`（+`--question-no`）、`--where answer_empty,approach_empty,explanation_empty`、`--source`（LIKE）/`--type`/`--difficulty`/`--content-hash`。

**导出待补模板 → 外部模型作答 → 回导**（批量补缺口的推荐做法，脚本本身不调模型）：

```bash
# 1. 导出：只圈语文、只圈空答案，limit 要大于缺口数（默认 500 会截断）
python src/answer_importer_cli.py --export --where answer_empty --subject chinese \
  --limit 2000 --out output/answers_to_fill_chinese.jsonl

# 2. 把整个 jsonl 交给外部模型，要求「返回同样的 JSONL，只把顶层 answer 填上，
#    _ref 原样保留、question_id 不得改」；_ref 里含题干、material_text（阅读材料）、
#    options、题型，模型据此作答。

# 3. 回导：默认 dry-run 打印逐题 diff，确认后加 --apply（需输 yes）
python src/answer_importer_cli.py --records output/answers_to_fill_chinese.filled.jsonl \
  --subject chinese --where answer_empty
python src/answer_importer_cli.py --records output/answers_to_fill_chinese.filled.jsonl \
  --subject chinese --where answer_empty --apply
```

- `--subject` 同时用于**导出范围**和**回导护栏**：记录里若混入别的学科的 question_id，不在范围内会跳过并报告，不会串科。
- `_ref.material_text` 是语文阅读题的共享材料；缺了它模型看不到文章，无法作答（导出时自动带上）。
- 回导时 `--where answer_empty` 会再校验一次目标题仍为空答案，已被别处补上的题不会覆盖。
- 顶层留空（`""`）表示「不修改」，所以可以只填一部分题。
- 未填写/答案非法的记录不会写库；写成功的记录会让 `answer_verified=1`（标记为已核验来源）。

导入时 `--where` 会校验每条记录的目标题仍满足条件，不满足的跳过并报告。

**回写语义**：`answer`/`approach`/`explanation` 提供了非空值即覆盖；`type` 仅在标注且与原值不同时改；任一字段实际写入 → `answer_verified=1`（人工/AI 核验标记）；无变化的记录不发 UPDATE（幂等）。

**安全须知**：默认 dry-run；`--apply` 默认需交互输 `yes`（编排场景显式加 `--yes` 跳过）；`--limit` 默认 500——**导入**时超过即拒绝，**导出**时取前 N 条（达到上限会打印截断警告，需调大后重导）；**全量导入前先做快照**——`mysqldump -u ai_k12 -pai_k12 ai_k12 questions > questions_snapshot.sql`；首次请先小批（2-3 题）验证匹配无误再放量。另注：`db_loader` 的 full-reload 会把 `answer_verified=1` 计入守卫，未被 purge 时中止，不会静默覆盖已核验内容。

#### 4.8.1 题解内嵌分段整理

答案区里常带 `【答案】【分析】【详解】`、`答案：/解析：/详解：` 等完整题解。
管线会先按题号归属答案，再用 `src/answer_sections.py` 拆分：

| 源标题 | 目标字段 |
|---|---|
| `答案 / 正确答案 / 参考答案` | `answer` |
| `解析 / 分析 / 思路 / 解题思路` | `approach` |
| `详解 / 解答 / 点睛` | `explanation` |

裸 `解：/证明：` 不单独迁移。存量数据整理只跑一条命令：

```bash
cd tools/data-refinery
python3 src/normalize_embedded_answers_cli.py --apply
```

**一题一解析（汇编解析版，2026-12-02）**：全卷没有卷末统一答案区、而是每题后紧跟一段
`【解析】/【分析】/【解答】/【答案】` 时（含解析标题与题干挤在同一行），切题阶段会先按
题号把解析块从题干切出，再按上表拆字段，解析正文不会留在 `content`。证明题通常没有
独立短答案，`answer` 会留空（不写「见解析」占位），内容进 `approach`/`explanation`；
预览里显示 `解析✓`。`answer_missing` 报出的题表示源文件本身没有该题解析。

**汇编/题集模式（2026-12-02）**：同一份卷里原卷题号反复出现（如 8、16、26、27、28 各出现多次），
代表不同学校的不同题，不是 OCR 重复。切题阶段会自动识别这种卷并**按出现顺序重编号 1..N**，
原题号写入 JSONL 的 `original_no`（仅元数据；`group_id` 仍是大题分组「一/二/三/四」，
不影响题型归类与复核）；答案按 `答案：` 切块，短答案进 `answer`，多行证明过程进 `approach`；
没有 `答案：` 的解答题按「题目小问后再次出现（1）」或行首 `解：/证明：` 识别答案起点。
文件名带「有答案 / 含答案 / 答案版」视为**带答案的试卷**，不会被当成纯答案文件跳过。

命令先打印候选、学科分布、旧字段追加数和异常跳过项，输入 `yes` 后把原值
备份到 `output/backups/embedded_answers_<timestamp>.jsonl`。已有目标字段不覆盖：
旧内容在前，新拆出的内容追加在后；`answer_verified` 和 `content_hash` 不变。
疑似混入多题答案、只有解析/详解而没有答案正文、或代码围栏未闭合的题会跳过并列出。

### 4.9 dictation_cli — 语文古诗文默写采集入库（旁路管线）

> **2026-12-21 起新入口**：语文古诗文课本导入改走
> `python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"`
> （deepseek-flash 直读图片；正文+字词+逐句译文/整篇译文同一次提取；默认跳过已有篇目、
> 默认 `memorize_required=1`、`genre` 由模型给出）。本节旧的 `dictation_cli.py` / MinerU
> 流程与脚本暂保留待讨论，见 §4.14。

> **这条旁路只服务「训练 → 语文 → 专项 → 古诗文默写」**，产物进 `chinese_passages`
> （2026-09-15 独立化改造已实施：由 `dictation_passages` 改名而来、摘除 `question_id`），
> **既不接进 4.1–4.5 的四阶段主线，也不写 `questions` 表**（避免动到 cards/questions 的既有语义）。
> 前 3 步（爬 / 转 / 目录）复用 §3.3、§4.1、§4.2；后 3 步是本 CLI 新建。
> 设计与实测结论见 `docs/superpowers/specs/2026-09-13-chinese-dictation-content-pipeline-design.md`。

**先看清分工**（决定了哪些步骤要人工介入）：

| 环节 | 谁做 |
|---|---|
| 哪些篇目、在第几页 | **程序**（目录 + 印刷页偏移，自动算） |
| 正文起止 | **程序**（版面规则：标题行 → 跳过编者导语/作者/题解/图片 → 终止符） |
| 尾部编者赏析 / 词前小序 | **程序**（按格律/版面切） |
| 作者 | **程序**（取目录 label 里的「/作者」——教材权威源） |
| 朝代 / 体裁 | **LLM**（目录没有；会把作者钉住再问） |
| 正文纠正 | **LLM**（本地模型优先、`LLM_FALLBACK_*` 兜底） |
| 通过与否 | **程序**（纯程序自检，含词牌格律） |

#### 采集一本新书（6 步）

以 **七年级上册** 为例（七/八年级、上下册完全同理，只换参数）：

```bash
# ── 第 1 步：爬教材（自动）────────────────────────────────
cd tools/crawler
python src/crawler_cli.py --site smartedu --subject 语文 --publisher 统编版 \
       --level 初中 --grade 七年级 --semester 上册
# 先加 --dry-run 确认命中（七上实测 166 页、八上 174 页）

# ── 第 2 步：转 Markdown（自动，调 MinerU）──────────────────
cd tools/data-refinery
python src/convert_cli.py --source smartedu --subject 语文 --term 上册 \
       --materials "七年级/上册"
# ★ --materials 是关键：不加会把所有年级所有册都转一遍

# ── 第 3 步：解析目录（自动，LLM）──────────────────────────
python src/toc_parse_cli.py --source smartedu --subject 语文 --publisher 统编版 \
       --book "七年级/上册"

# ── 第 4 步：建候选清单（★ 目前需人工，见下）────────────────

# ── 第 5 步：抽取（自动）──────────────────────────────────
python src/dictation_cli.py --extract --book "七年级/上册" --term 上册

# ── 第 6 步：入库（自动，幂等）────────────────────────────
python src/dictation_cli.py --load --book "七年级/上册" --term 上册
# 或两步合一：--all
```

#### 第 4 步：候选清单 `candidates.json`（目前人工）

程序读这份清单才知道「要收哪些篇目、各在第几页」。路径（可 `--candidates` 覆盖）：

```
output/dictation/语文/<册次>/candidates.json
```

内容从**教材目录页**（MD 里的 `page_004`~`page_007` 左右）逐条抄出来：

```json
[
  {"label": "9 鱼我所欲也/《孟子》",        "printed_page": 48, "unit_label": "第三单元", "unit_index": 3},
  {"label": "定风波(莫听穿林打叶声)/苏轼",   "printed_page": 69, "unit_label": "第三单元", "unit_index": 3},
  {"label": "20 曹刿论战 /《左传》",         "printed_page": 124, "unit_label": "第六单元", "unit_index": 6}
]
```

三个字段的三个要点：

1. **`label` 写「篇名/作者」**——那一半作者很重要，程序拿它当**权威作者**（LLM 在 48 篇里答错过 4 篇作者，故不采信模型）。
2. **`printed_page` 是书上印的页码**，不是 MD 页号——程序自己算「MD 页 − 印刷页」的偏移众数（九上/九下实测都是 +7）。
3. **只收古诗文**（现代文/现代诗单元不收）；`词四首`、`诗词曲五首`、`课外古诗词诵读` 这类**组合标题要展开成一首一条**，页码都填**所属组的页码**。

#### 产物三份（`output/dictation/语文/<册次>/`）

| 文件 | 用途 |
|---|---|
| `<书名>.jsonl` | 入库候选（`--load` 读它） |
| `<书名>-review.md` | **人工过目清单**：需复核篇目 / 定位留痕 / **已由模型纠正的篇目（原文与纠正稿并列）** |
| `<书名>-unresolved.md` | 待人工处理（切不出来、自检不过且纠正未成） |

> **过目可以发生在入库之前**：`--load` **只读 JSONL、不重跑抽取**。不认可的篇目直接从
> JSONL 删掉再入库即可。

#### 入库后怎么验

```bash
cd apps/server && mysql -u ai_k12 -p ai_k12 -e "
-- 各册篇目数与必背数
SELECT semester, COUNT(*) AS 篇目, SUM(memorize_required) AS 必背 FROM chinese_passages GROUP BY semester WITH ROLLUP;
-- 抽题池（应只有标了必背的）
SELECT work_title, semester FROM chinese_passages WHERE verified=1 AND memorize_required=1;
-- 业务键重复检查（(篇名, 册次) 唯一，应为 0 行）
SELECT work_title, semester, COUNT(*) c FROM chinese_passages GROUP BY work_title, semester HAVING c > 1;"
```

#### 三个必须知道的行为

- **幂等**：`--extract` 覆盖产物、不追加；`--load` 按 `(篇名, 册次)` 这个业务键 **原地更新同一行**（不用 `content_hash` 去重——题面一改 hash 就变、会插重复行；该表也因此**不需要 `question_id`**）。重跑**不会**把已标的 `memorize_required` 刷回 0。
- **两道闸门**：抽题池 = `verified=1`（内容已校验）**且** `memorize_required=1`（教学上要求背诵）。**新采集的篇目 `memorize_required=0`，所以默认抽不到**——要能练必须另外标必背。
- **两册重复**：九上/九下有两册各印一次的篇目（业务键含 `semester` 故各存一行）。抽题在**不筛册次**时按篇名去重，筛了册次则不去重（去重子查询跨册取 `MIN(id)`，筛册时会把该册行整体排除）。

#### 换新书时可能要改的两处代码

实测九下**零改动**即泛化（24/24），但低年级仍可能撞到这两种：

1. **`CI_PATTERNS`（词牌字数表）** 在 `src/dictation_locate.py`。出现新词牌可补。**不补也能跑**——会退化成「丢掉尾部 ≥60 字的长白话行」，只是**词前小序切不掉**（没有定数就没有判据）。
2. **`_GUIDE_HEADINGS`（编者导语标题）** 现为 `预习` / `阅读提示`。低年级若用别的栏目名（如「预习提示」）要补进去，否则那段编者导语会被当正文收进来。

> 跑完 `--extract` 后看 `-unresolved.md` 与 `-review.md` **就知道要不要改**：程序是
> fail-closed 的，切不出来会明确报出来，不会静默塞错的进库。

### 4.10 interpretation_cli — 语文古诗文解释（翻译）入库（旁路管线，2026-09-16）

**与 §4.9 默写的根本差别：不碰教材页 MD。** 默写的正文要从扫描页里「定位 + 切出来」，
所以有爬虫 / convert / toc_parse / 候选清单一整套；解释管线的**正文用的是库里已校验的
`chinese_passages.body`**，**字词由用户手工整理**后直接交进来。所以它没有第 1-4 步：

```
# 一条龙：解析输入 → 切句 → 字词归属 → 出译文 → 自检 → 入库
python src/interpretation_cli.py --all --input path/to/words.md

# 分两步（推荐：人工过目可以发生在入库之前）
python src/interpretation_cli.py --extract --input path/to/words.md   # 只落 JSONL + 过目清单
python src/interpretation_cli.py --load    --input path/to/words.md   # 入库（幂等）

# 校对闭环（改了模型生成的译文后回写）
python src/interpretation_cli.py --export  --input path/to/words.md   # 导出可编辑稿
python src/interpretation_cli.py --apply   --input path/to/words.md   # 只回写被改过的行
```

`--limit N` 只处理前 N 篇（打样用）。四个动作**互斥**，只给一个就只跑那一个。

#### 输入格式（**只需给字词**）

**现成模板**：`inputs/interpretation/诗文重点字词.md`（39 个篇名从库里导出、已去重；
九上/九下重复收录的 9 篇合并成一段，不给册次时**一次写两册**）。格式说明见同目录 `README.md`。

每篇只需要**篇名 + 重点字词（词 + 解释）**。**其余一律不用给**：

| 不用给 | 为什么 |
|---|---|
| 作者 / 朝代 | 库里已有（`chinese_passages.author` / `dynasty`） |
| 册次 | 不给就按篇名匹配——重复收录的 9 篇会一次写入两册；只在「同一篇两册要写不同字词」时才需要显式写 `册次：下册` |
| 正文 | 以库里已校验的 `body` 为准，管线自己切句 |
| 逐句译文 | 没给就由本地模型生成（想覆盖时**只给译文**、按句序一行一条；**别给原文**——两册正文标点可能不同，给了会对不上） |

**三种格式任选**（Markdown 两种、JSON 一种）：

```markdown
# 岳阳楼记                    ← 写法 A：`#` 就是篇目（文件里没有 `##` 时）

1. 谪守：因罪贬谪流放，出任外官
2. 越明年：到了第二年
```

```markdown
# 古诗文重点字词解释          ← 写法 B：`#` 是文档标题，`##` 才是篇目

> 说明：……（前言，静默跳过）

---

## 沁园春·雪

〔北国〕指我国北方。          ← 课本注释原样：词由括号界定，无需分隔符

〔须〕等到。
```

```jsonl
{"work_title":"岳阳楼记","key_terms":[{"term":"谪守","gloss":"因罪贬谪流放，出任外官"}]}
```

行写法全部容错：行首编号可有可无（`1.` / `1、` / `①` / `-` / `*` / `（1）`）、
词可用 `〔〕`/`[]`/`【】` 界定（写法 B）、分隔符 `：`/`:`/`＝`/`=` 或首个空白都认
（`1 则:那么` → `term=则`，`gloss=那么`）；`<!-- … -->` 批注与 `---` 水平线整段跳过。

**注音保留**：`〔滕子京谪（zhé）守巴陵郡〕…` 里的拼音**原样入库**（学生要看得见读音），
只有「在正文里定位」与「前端高亮」用去注音形式（`滕子京谪守巴陵郡`，因正文里没有注音）。
因此 `/training/interpretation/start` 对每个词下发两个字段：`term`（带注音，展示用）
与 `plain`（去注音，前端高亮定位用）。

**篇名匹配已做归一**：全角/半角括号、`·` 两侧空格差异都能对上；只给词牌名（`水调歌头`）
也能匹配到库里的 `水调歌头(明月几时有)`。**extract 与 load 共用同一套**（曾因只有 extract 归一、
loader 精确匹配，导致 extract 通过的篇目 load 时被跳过）。

**译文是混合模式**：输入给了 `sentences`（Markdown 里用 `>` 两行一组：第一行原文第二行译文；
JSON 里 `sentences:[{text,translation}]`）就以输入的为准、**不调模型**；没给才由管线生成
（primary=local，fallback=deepseek-flash）。

#### 管线做的事

| 步骤 | 说明 |
|---|---|
| 切句 | 按 `。！？；` 切，标点留句尾；**断言 `''.join(text) == body` 逐字相等**，拼不回就拒绝该篇 |
| 字词归属 | 每个词挂到「首个包含它的句子」，记 `sentenceIndex`（答题页三行对译的第 2 行靠它） |
| 丢弃 | **在正文里定位不到的词一律丢弃并告警**（挂不到句子，学生没处填） |
| 出译文 | 见上方混合模式 |
| 自检 | 拼接恒等 / 译文非空 / 解释非空 / `sentenceIndex` 在界内——**不过不放行** |
| 入库 | 按业务键 `(work_title, semester)` 先查后 **UPDATE**，**只 SET 三列内容列**（`key_terms`/`sentences`/`full_translation`），语句里不出现 `verified`/`memorize_required`/`is_active` |

**不 INSERT 新篇目**：篇名在库里找不到时**报错并列出相近篇名**（防错字），不是新建——
正文以库为准，凭空 Insert 会造出没有正文的行。

#### 产物与验收

`output/interpretation/语文/<输入文件名>.jsonl`（入库项）+ `-review.md`（过目清单：
篇名/册次/句数/字词数/被丢弃的词及原因/首尾样例/未通过项/告警）。

入库后建议两条 SQL：

```sql
-- ① 谁已经有内容了（抽题池口径：verified + is_active + 内容就绪）
SELECT id, work_title, semester, JSON_LENGTH(sentences) AS n_sent, JSON_LENGTH(key_terms) AS n_terms
FROM chinese_passages
WHERE verified = 1 AND is_active = 1 AND JSON_LENGTH(sentences) > 0;

-- ② 三列有没有半截数据（有句无译 / 有词无释）
SELECT id, work_title FROM chinese_passages
WHERE JSON_LENGTH(sentences) > 0
  AND (JSON_SEARCH(sentences, 'one', NULL) IS NOT NULL OR JSON_LENGTH(key_terms) = 0);
```

### 4.11 import_cli — 一键导入（convert → extract → publish → db_loader → 答案回填）

把五个阶段串成一条命令，全部阶段共用 §4.0 的统一范围参数，入库固定增量（`--load-cards`）。
第 5 步「答案回填」（2026-10-28 并入）按学科 case 从试卷 md 提取参考答案并写回
`questions.answer`，默认 **只补空答案**（已有内容不动），`--re-answer` 才覆盖；没有
「参考答案」段的卷会跳过并打印原因。适合「导入某科某年的试卷」这类日常操作，用法与示例见 §5.0。

**AI 修复题默认待复核**：切题时 LLM 判 `is_complete=false` 并补全缺失内容（选项/材料/画线句）的题，
会打 `needs_review=true`，入库 `is_active=0` —— 保留在库里但**不进入练习抽题池**。
原因是实测 LLM 会编造原文没有的内容（详见 `docs/ai-core-changelog.md` 2026-10-28 续5）。
复核 `output/labeling_issues.jsonl` 后，把对应题的 `is_active` 手动置 1 才放行；
存量回刷：`python mark_needs_review.py`（dry-run）/ `--apply`（写库，按 issues 里的 source+题号匹配）。

```bash
python src/import_cli.py --subject 语文 --year 2025 --dry-run   # 先看范围
python src/import_cli.py --subject 语文 --year 2025             # 正式导入
```

**指定答案/解析文件（`--answers`，2026-11-05；PDF 支持 2026-11-19）**：把答案交给编排层，第 6 步写入，不用再单独跑 `answer_importer_cli`。三种输入：

| 后缀 | 含义 | 定位方式 |
|---|---|---|
| `.pdf` | 答案 PDF（如素材目录里的 `X试卷答案.pdf`） | 自动转 md → 按学科策略提取答案文档 → 回写；匹配规则见下 |
| `.md` | §4.8 的按卷答案文档，写法 A（`## / ### 题号` + `答案：`）或写法 B（独立一行 `1.` + `### 答案/思路/解析`），两种可混用 | 与 PDF 统一按文件名定位，见下 |
| `.jsonl` | §4.8 的答案记录 | 自带 `question_id` / `paper_id`+`question_no` / `content_hash`，`--paper-id` 忽略 |

```bash
# 已有卷只补答案：只给 --answers，自动只跑这一步
python src/import_cli.py --answers output/answers/西城35中期中练习1.md

# 只给关键词：按空格分词模糊匹配 exam_papers 试卷列表（多份让你选），
# 再按选中试卷素材名在 output/answers / ~/Downloads / 素材目录找答案文件（多份同样让你选）
python src/import_cli.py --answers "35中 期末月考"

# 直接给答案 PDF（八中 2026 期中语文）：文件名去「答案」自动定位到 paper 667，终端里会先让你确认
python src/import_cli.py --answers "tools/crawler/data/语文/初中/first/2026/北京市第八中学2026-2027学年上学期九年级期中语文试卷答案.pdf"

# 脚本/CI 不想交互，或重名卷要消歧时显式指定
python src/import_cli.py --answers "…/八中语文期中试卷答案.pdf" --paper-id 667

# 只看会改哪些题，不写库
python src/import_cli.py --answers 题解.md --dry-run
```

**`--answers` 只做答案导入**：自动跳过 convert~入库与识别扫描/补题；**不能与任何范围参数或重建参数同给**（`--subject/--stage/--term/--year/--file/--files`、`--reconvert/--re-extract/--re-publish/--redo`、`--preview/--cards-only/--fix-only`），同给会立即报错停下并逐一点名冲突参数——那些参数会拉起整条管线，和用户「只补答案」的意图相反。要先把新卷导入题库，再单独跑一条 `--answers` 命令补答案（分两条命令）。非 dry-run 自动 `--apply --yes`。`--answers` 写入时会用文档里的答案**覆盖**该题已有答案，正式写库前先用 `--dry-run` 看 diff。

#### 试卷 ↔ 答案如何匹配

**卷级定位**（`.pdf` 与 `.md` 统一走 `_resolve_answers_paper`；用户只需把答案文件命名成卷名，不必知道 paper_id）：

1. 显式 `--paper-id` —— 跳过定位、也不弹确认（脚本/CI 用这条）；
2. 否则把答案文件名按 `（答案）` → `(答案)` → `-答案` → `_答案` → `答案` **最长优先剥一次**，拿到的卷名模糊查 `exam_papers.title` / `source_key`（LIKE 两侧，通配符转义）。后缀表与 `answer_merger._answer_name_variants`（试卷→答案名）同源。例：`数学-初三(上)-202607-西城-期末-答案.md` → `数学-初三(上)-202607-西城-期末` → paper 1025；
3. 命中 **1 份** → 打印「试卷 #id 标题（来源：素材原名）」并让你输 `y` 确认；命中 **多份** → 编号列出让你选序号；**0 份** → 提示把文件名改成合适的试卷名，或用 `--paper-id` 指定。绝不猜、不静默写入；
4. 非交互终端（管道/CI）无法确认或选择时会停下，并直接给出可用的 `--paper-id`，用显式 `--paper-id` 重跑即可。

运行时会打印 `[匹配] 依据=… → paper_id=…`。`--answers` 流程里**文档标题不参与定位**，只按文件名认卷；`answer_doc` 同时接受素材直转出的裸 `# 试卷` + `### 题号` 和规范的 `# 试卷：<标题>` + `## 题号`，以及写法 B 的裸 `# 试卷` + `1.` 题号 + `### 答案/思路/解析`（见 §4.8），两种写法可混用。

**记录级写库**：按 `(paper_id, question_no)` 匹配 `paper_questions`，`question_no` 是**卷面印刷题号**（1、2、3…），本样例 1–26 **没有偏移**。PDF 里 `1.… 2.A`、`(三)…12.A13.A14.…` 这类一行多答案由语文策略的行内拆分还原；拆不出的留空并记 `output/answer_issues.jsonl`，绝不猜。

独立调用 `answer_importer_cli --doc`（不经过 `--answers`）时，文档标题仍可用于定位，且**可以直接写素材原名（文件夹名）**，不必改成库里的归一化标题：定位同时查 `exam_papers.title` 和 `source_key`（`--list-papers` 同口径），候选行会并列显示「来源：原名」。例：`# 试卷：2026北京海淀初三（上）期中道德与法治` 能直接命中库里的 `2026 海淀 初三 期中`（#433）。

卷名重名时（例：「昌平一中」同时命中 2024 语文卷 #26 与 2026 数学卷 #362）终端里会列出候选让你选；脚本里用 `--paper-id` 指定，**不要用 `--file`** —— `--file` 与 `--answers` 是硬冲突，同给直接报错停下：

```bash
python src/import_cli.py --answers 昌平一中题解.md --paper-id 362
```

**与 `--answers` 冲突的参数（全部硬冲突，同给直接报错停下）**：范围参数 `--subject/--stage/--term/--year/--file/--files`；重建参数 `--reconvert/--re-extract/--re-publish/--redo`；其它动作 `--preview`（只预览切题，且原实现会在预览中误写库）、`--cards-only`（只写教材卡，与按卷题回写矛盾）、`--fix-only`（只补题，见下）。报错会逐一点名本次给了哪些冲突参数。可搭配 `--paper-id`（重名卷消歧）与 `--dry-run`（只出 diff 不写库）。

**PDF 转换复用**：若 `output/md/…/X答案.md` 已存在（之前导入时转过），直接复用、零 MinerU 调用；否则用 `Converter` 转换（保留扫描件栅格化预检）。答案 PDF 需放在素材目录（`tools/crawler/data`）下——学科识别与试卷定位都依赖该目录结构，放外面请用 `--paper-id` 并把文件移入。

**generic 理科纯答案（2026-12-13）**：物理/数学/化学/道法的 PDF 答案可以没有题干。`--answers` 定位到 paper_id 后，会从 `paper_questions` 读取该卷题号并直接解析参考答案区，不再要求答案文件自己切出题目。`1-15: ...`、`16-20: AD CD ...` 会按题号展开；答案数量与区间不符时整段不写。题号之间只缺一个号且答案出现重复顶层小问时（如第 29/30 题之间以 `(2)` 重新开始），会拆分并记录 issue；无法确认边界时跳过当前块并记录 `answer_number_gap_ambiguous`。答案中的公众号二维码先剔除，不写入题库。

**只补题（`--fix-only`，2026-11-07）**：等价于手写 `--skip-convert --skip-extract --skip-publish --skip-meta --skip-load --skip-answers`，只保留第 7/8/9 步（扫描识别问题 → 人工补题 → 补题入库），**不会重跑 MinerU、切题、图片物化或 db_loader**：

```bash
python src/import_cli.py --subject 物理 --file "汇文" --fix-only
# 题已补在 output/manual_fixes/、只想写库：加 --skip-review
python src/import_cli.py --subject 物理 --file "汇文" --fix-only --skip-review
```

`--fix-only` 与 `--answers` / `--cards-only` / `--reconvert` / `--re-extract` / `--re-publish` / `--redo` 互斥，同给直接报错。

#### 自建题追加到已有试卷（`--add`，2026-12-27）

已有同一专项试卷时，把新的手写自建题（`--self-built --file`）追加进这套已有试卷，不再新建另一套卷：

```bash
python src/import_cli.py --file "自建专项题2" --self-built --add "自建专项题1"
```

- `--add <关键词>`：按空格分词（NFKC 归一），所有词都出现在 `exam_papers.title` 或 `source_key` 中才算命中，且只匹配与新手写 md **同科**（路径首段）的试卷。必须与 `--self-built` + 单份 `--file` 同用；与 `--files / --preview / --answers / --fix-only / --cards-only / --questions-only / --reload-paper / --chinese-passages` 互斥。
- 0 命中报错退出；1 命中打印目标；多命中列编号在终端选择；选定后必须输入 `y` 确认才继续（非交互终端拒绝选择/确认，不猜、不写库）。确认在 extract 之前，取消不会消耗 LLM 调用。
- 追加时跳过试卷元数据（4）、语文板块映射（6.5）、识别问题扫描与人工补题（7/8/9）；`--dry-run` 只解析目标 + 干跑 extract/publish，**跳过入库**（不要求确认）；`--skip-load` 不解析目标不入库。
- 题号接在目标卷现有题之后：`group_order` / `question_no` 都偏移「目标卷当前最大值 + 新题原卷面题号」（缺原题号用避开本批所有原题号的兜底偏移）；同一题的小问共享题号、靠 `sub_no` 区分。新题 `source` 记为目标卷来源尾段；`group_id` 非空时加 `追加:` 前缀。
- 重复保护：同 `content_hash` 已在本卷的题跳过（重跑同一份未改动的 md 幂等）；改了题干再跑会当作新题追加。复用题库里别卷已有的同题时只新增 `paper_questions` 关联（不改原题）。
- 追加语文题带 `追加:` 前缀 `group_id`，当前不自动归属板块、不进入板块练习；不会自动产生复核记录（需手动对该卷跑 `build_section_map --paper-id <卷> --apply` 才会进现有「非空 gid 无 map」复核清单）。
- 目标卷日后若被正常重导 / `--reload-paper`，既有重导清理会摘掉追加的 `paper_questions` 关联（既有重导语义，不另加保护）。

### 4.12 emphasis_cli — 语文试卷着重号/下划线回填（2026-10-28）

**问题**：MinerU 输出 Markdown 没有下划线语义；着重号只能偶尔被识别成 `<sub>．．</sub>`。语文卷的「文段中加点词语」「画横线句」一旦丢标记，题目就无法作答。

**做法**：不靠 OCR/LLM，直接读 PDF：

- 下划线 = 字符底部高度 < 1.6pt 的填充矩形，按字符框重叠映射；
- 着重号 = 页面渲染成灰度图后，检查汉字下方 3pt 内的小墨点（排除下划线与表格区域）。

命中后注入前端可渲染的 HTML：`<u>嘉年华</u>`、逐字 `<span class="cn-emphasis-dot">高</span><span class="cn-emphasis-dot">涨</span>`（`apps/web` 的 `global.css` 用 `::after` 画 0.15em 纯黑字下点；下划线 2px 深色）。

```bash
cd tools/data-refinery/src

# 预演（默认不改库）：检测 + 打印将变化的题目/字段
python emphasis_cli.py --paper-id 17

# 写库（先备份完整行到 tools/db/backups/，只改 content/material_text/options/content_hash）
python emphasis_cli.py --paper-id 17 --apply

# 全部语文卷预演；确认后再加 --apply --yes
python emphasis_cli.py --all-chinese
```

**约束**：

- 只处理 `subjects.code='chinese'`；其它学科直接跳过。
- 只写 `questions.content` / `material_text` / `options` / `content_hash` 四列；写入后逐列校验 answer/explanation 等其它列未变。
- 幂等：已带标记的文本不会重复包裹，重跑输出「需要更新 0 题」。
- 题干（content）只做 `<sub>` 归一化、不套 PDF 标记——题干里的「画横线的‘X’」是引用，原卷并未画线。
- 选项与材料分开匹配：选项行按 `A.`/`B．` 前缀识别，用「纯汉字上下文」匹配（选项文本会去掉前缀与着重号本身）。
- 电子版 PDF 效果最好；**纯扫描件**（无文字层）需要 OCR 字符框，本期不做。
- 若后续重新跑 extract/publish，新数据不会自带标记——需在入库后再跑一次本命令（或等它接进 `import_cli`）。

### 4.13 page_markers / fix_page_markers_cli — 试卷/答案页码清洗（2026-11-17）

**问题**：MinerU 对一份 PDF 只输出一个 md，md 里没有页边界；`第5页（共8页）`、`共6页` 这类页脚是普通文本行，不洗会被 `split_page` 当成上一题的续行，污染答案/题干/共享材料。实测已入库 6 行（`6959 / 6685 / 6713 / 5532-5534`）。

**新导入自动清洗**（不需要额外命令）：

- `src/page_markers.py`：强锚点 `第N页 + 共M页/斜杠`、弱锚点独行 `第N页`/`共N页`/`2页 共7页`（「第」被 OCR 丢掉）；整行/行内删除；行尾续行合并（含跨空行）；围栏/HTML 标签/表格内只记 `manual`。
- 运行页眉（重复卷名）：MinerU 会在最后一题与答案区之间再印一遍卷首标题（35中题28 末尾多出「北京市第三十五中学」「2026—2027 学年度第一学期期中质量检测」）。只删「与顶部连续标题高度重合的 `#` 行」；答案区标题（含「答案/评分/解析/参考」）和章节标题不删。
- 五个接入点：`question_extract`（主提取）、`publish_cli`（published 兜底：db_loader 只读 published，旧产物带页脚会在重跑入库时写回库）、`answer_extract_cli`（独立答案）、`answer_backfill`（答案回填）、`scanned_emphasis`（语文加点 md 侧切题）。
- **切题预览（不调 LLM）**：`python3 src/import_cli.py --file <卷名> --preview` —— 必要时先 convert 出 md，再打印每题「题号 / 选项数 / 答案首 24 字 / 材料有无 / 题干首 40 字+尾 10 字」，图片显示成 `[图片]`（按 4 字计入长度）；已有 md 时用 `--preview --skip-convert`。范围超过 3 份只打题数。全卷都没对齐答案时会提示「可能靠第 6 步答案回填」。
- **`--dry-run` 与 `--preview` 的区别**：`--dry-run` 不写盘，只有 PDF 时会报 `0 个文件`（不会生成 md）；要看切题结果用 `--preview`。
- **不删裸数字行**：一零一物理的 `1/2/3/4` 是图片标号；`本试卷共8页`、`请阅读第 2 页` 是正文。

**存量库清洗（用户只需记这一条）**：

```bash
cd tools/data-refinery && python3 src/fix_page_markers_cli.py --apply --yes
```

内部自动完成：预览 → 备份 `output/page_marker_backup_<时间戳>.jsonl` → 按 `question_id` 聚合 UPDATE → 写后复查。

- 清洗 `content / material_text / answer / explanation / approach`；`options` 不动。
- `content` 变化时重算 `content_hash`；与其它题冲突则整行跳过并打 `[conflict]`。
- 表格/标签/围栏内命中只打 `[manual]`，不计入硬 0。
- `answer_verified=1` 不重置，只打 `[note]` 提示抽查。
- 只想看：`python3 src/fix_page_markers_cli.py --dry-run`（默认也是预览）。
- 2026-11-17 实跑：第一批 6 行 / 6 字段（备份 6 条）+ 第二批 3 行 / 3 字段（`2页 共7页`，备份 3 条），复查 `[verify] 可自动清理的标记：0`。

**回滚**：备份 JSONL 含 `question_id / field / old / new`；按 id+字段手工 UPDATE 旧值即可。

**已知缺口（P1 另案）**：英文 `Page N of M`（当前 0 样本）、无页码的重复运行页眉、中文数字页码、水印；真正的按页识别用 MinerU JSON 的 `page_idx`/`bbox`。

**选项/答案缺失不自动修（2026-11-17）**：MinerU 丢掉的选项（选择题 < 4 项，语文 < 3 项）和「md 有答案区但题库答案为空」只写进识别问题清单，由人工补题：

- `options_incomplete`：题不完整（选项缺失），原因是 PDF 转换丢失，脚本找不回；
- `answer_missing`：答案缺失，只在 md 自带答案区时检查（靠第 6 步回填的卷不报，避免噪音）。

两类都会自动收口：补题/重抽后重新扫描，不再检出即标 resolved。

**人工校对：一题一卡（2026-11-26 起）**：选中一条识别问题后，先看到整道题的现状（题干、选项、共享材料、题内材料、答案、图片、依据），再在主菜单选要改哪段：

```text
1 题干/选项 · 2 共享材料 · 3 题内材料 · 4 答案 · 5 图
E 编辑器改整题 · R 全换（清空材料/图）
回车 保存并结束 · s 稍后（不保存） · k 该题无问题（不写库） · q 退出
```

| 操作 | 行为 |
|---|---|
| `1`–`5` | 进入对应槽位；改完回到卡片，可继续改别的段 |
| `E` | 把「题干+选项+题内材料」写成 `output/edits/` 下的副本，用编辑器改，回车读回；外置文章不进编辑器 |
| `R` | 清空题干/选项/材料/图（`material_url` 显式置空），答案保留，再收新题面 |
| `k` | 该题无问题（不写库）：只把该题（含小问）的 pending flag 标 resolved（`verdict=no_change`）。**有未保存修改时第一次只警告**，再按一次才丢弃修改 |
| `u` | 仅「自动修复砍短」类：把修复前原文放进草稿，可继续改 |
| 回车 | 保存并结束：改过就落补题记录；没改就保持待处理 |
| `s` | 整个当前题目稍后再说（不再弹它的关联卡）；有未保存修改时同样要按两次 |

槽内统一规则：**回车=不改，其余输入都是内容**（多行以 `EOF`/`END`/`结束` 收尾）；命令一律 `:` 前缀：`:e` 编辑器、`:l` 逐行、`:f` 从文件/剪贴板/图片取、`:c` 清空、`:p` 看全文。答案就是 `e`/`s` 这样的单字母也不会被当命令。

- **三个不写库出口**：`k` 关该题身份下全部 flag；回车未改动什么都不发生；`s` 保持 pending。
- **图片**：`5 图 → 1 追加 / 2 替换 / 3 清空`；路径按书写顺序即图1/图2，回车可连续读剪贴板（内容相同的图按 hash 去重）；正文里的 `[图N]` 指向最终图序列。2026-12-02 起，**共享材料 / 题内材料**里也可以写 `[图N]`，与题干共用同一个图片槽编号；没有被任何字段引用的图仍追加到题干，不会丢。
- **清空答案**：答案槽 `:c` 记 `answer=""` + `clear_answer=True`，写库后该题答案变成空串；旧记录没有该字段时，空答案仍按旧语义「不覆盖已有答案」。
- **多题号粘贴**：按题号分别生成记录（题干/选项/材料），**不批量改答案**；其余字段请逐题再跑一次。
- **非 TTY**：不进入交互，直接打印待处理数与唯一入口命令。

### 4.14 import_cli --chinese-passages — 语文古诗文课本图片直读（2026-12-21）

**唯一入口**（不需要先爬虫 / convert / toc_parse，也不调 MinerU）：deepseek-flash 直接读课本扫描图片，
一次提取原文 `body`、逐句 `sentences`（含逐句译文）、课下注释 `key_terms`、`full_translation`
与元信息（作者、朝代、`genre`、`form`、来源页），写入 `chinese_passages` 并更新解释三列内容；
不碰教材页 Markdown，也不写 `questions` / `cards`。子脚本 `src/chinese_textbook_cli.py`
（`--toc` / `--extract` / `--load`）只用于调试或单步重跑。

```bash
cd tools/data-refinery

# 单本：只导七年级下册（--subject 默认语文；必须给 --file 或 --files）
python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"

# 多本：关键词逗号分隔（等价于对每个关键词各跑一遍 --file）
python src/import_cli.py --chinese-passages --subject 语文 --files "七年级 下册,八年级 下册"

# 只预览目录（不写盘、不调正文提取、不入库）
python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级" --dry-run

# 只提取不写库（产物落盘，可先看 review/unresolved）
python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级" --skip-load
```

**参数**：

| 参数 | 作用 |
|---|---|
| `--dry-run` | 只调目录识别打印候选篇目，不写盘、不入库 |
| `--skip-toc` | 跳过目录识别，复用已有 `candidates.json` |
| `--skip-extract` | 跳过正文/字词/译文提取（需已有 `<book>.jsonl` 才可继续入库） |
| `--skip-load` | 跳过入库（停在 JSONL / review / unresolved 产物） |
| `--overwrite-existing` | 允许更新库里已有同名篇目；默认跳过已有、不覆盖已有行 |
| `--limit N` | 只处理前 N 篇（打样） |
| `--offset N` | 手动指定「图片页序号 − 印刷页码」偏移（页码自动校准失败时用；只透传给 extract 阶段） |

- 必须显式给 `--file` 或 `--files`，否则报错退出（非 0）；学科只支持语文。
- 模型调用 `temperature=0.0` 固定（消除生僻字/异体字漂移）；模型/密钥走 `FLASH_LLM_*`，
  缺省回落到 `LLM_FALLBACK_*`（默认 deepseek-flash）；正文提取前会用红色小图做多模态预检。
- 产物目录：`output/chinese_textbook/语文/<册次>/<书名目录>/`，共四个文件：
  - `candidates.json`：目录候选篇目（篇名/作者/印刷页/单元/是否存疑）；
  - `<book>.jsonl`：通过校验的篇目（含 `body` / `key_terms` / `sentences` / `full_translation` / `genre`）；
  - `<book>-review.md`：篇名/作者/朝代/体裁/字数/句数/字词数/来源页与告警清单；
  - `<book>-unresolved.md`：未通过篇目及原因 —— 三种失败都进这里：① 提取失败（找不到/模型标不确定/正文不完整/超最大页数/多次校验不过）；② 组装自检失败（切句拼不回正文、解释自检不过）；③ 调用或解析异常。
- 入库口径：默认 `skip_existing=True` —— 库里已存在的同名篇目**整行跳过、不覆盖**（解释三列也不动）；
  `--overwrite-existing` 才更新。`memorize_required` 只在 INSERT 时写、固定默认 `1`（主入口
  `import_cli.py --chinese-passages` **不透传**该开关）；如需改 `0`，走子脚本
  `python src/chinese_textbook_cli.py --load --book "七年级 下册" --memorize-required 0`。
  `ON DUPLICATE KEY UPDATE` 子句里**不含 `memorize_required`**（冲突更新不会覆盖它，其余列按 `VALUES(...)` 更新）；
  `genre` 由模型输出（`poem` = 诗/词/曲，`prose` = 文言文，
  `form` 为 `shi` / `ci` / `qu` / `wen`），并在 INSERT/UPDATE 时写入 `genre` 列。
- **旧 B 类脚本暂不删除**：`dictation_cli.py` 与 `dictation_locate.py` / `dictation_slice.py` /
  `dictation_repair.py` 及其提示词保留原样，等后续讨论后再决定废弃或删除。

## 5. 推荐工作流

### 5.0 单科/单卷一键导入（import_cli，2026-10-28 新增）

> 语文试卷导入后若需恢复着重号/下划线，再执行 `python emphasis_cli.py --paper-id <id> --apply`（见 §4.12）。

素材已在 `tools/crawler/data/` 时，一条命令走完 **convert → extract → publish → 入库 → 答案回填**，
全部阶段共用统一范围参数，入库固定增量（不会 full-reload、不碰其他学科）：

```bash
cd tools/data-refinery

# 先看范围（5 个阶段都只打印）
python src/import_cli.py --subject 语文 --year 2025 --dry-run

# 正式导入（含答案回填，默认只补空答案）
python src/import_cli.py --subject 语文 --year 2025

# 单卷
python src/import_cli.py --file "202507-海淀-模拟二-试卷"

# 只重抽 + 重发布（已有 md，不动 MinerU）
python src/import_cli.py --subject 语文 --year 2025 --re-extract --re-publish

# 分步跳过
python src/import_cli.py --subject 语文 --skip-convert --skip-extract

# 只跳到入库就停（不跑答案回填）
python src/import_cli.py --subject 语文 --skip-answers

# 只补题（不重跑 MinerU/切题/入库）
python src/import_cli.py --subject 物理 --file "汇文" --fix-only
```

- `--redo` = 重转（MinerU）+ 重抽 + 重发布；`--reconvert`/`--re-extract`/`--re-publish` 可单独用。
- `--questions-only` / `--cards-only` 控制入库只写题或只写卡。
- **`--file` 是关键词**：按空格（含全角）、`-`、`_`、`/`、`·`、`、` 分词，所有词都出现在素材相对路径里才命中（顺序无关）。入口会先解析一次：0 命中打印「在 <目录> 下没有同时含「…」「…」的素材 + 逐词命中数」并退出（不空跑 9 步）；1 命中打印 `[解析] 关键词 → 完整相对路径` 后继续；多命中列编号让你选一份（**非交互终端直接报错**，不替用户猜）。`--files "A,B"` 仍按逗号分份，空格不是分份符（如 `--files "2025 海淀,2026 海淀"` 是两份）。
- **试卷 + 配套答案成对导入（2026-11-24）**：同一目录下的 `X-试卷.pdf` 与 `X-答案.pdf` 会被视为一份卷：`--file "X-试卷"`（或 `--files` 里写 `"X-试卷"`）会自动把 `X-答案` 一并转换，切题时合并答案。输出里看两行确认：

  ```
  [解析] X-试卷 → …/X-试卷（含配对答案，切题时自动并入）
  [merge] X-试卷.md ← X-答案.md（case 4a 纯答案拼接 / case 4b 用答案文件全文）
  ```

  答案名本身当关键词也支持（`--file "X-答案"` 会改为导入 `X-试卷`）。答案不在同一目录、或命名不是 `-答案/_答案/（答案）/(答案)/答案` 时不配对，请用 `--answers` 或 `--paper-id`。`--preview` 也会转换答案文件（一次 MinerU 成本），只想看切题又不想转答案时不要用 `--preview`。
- **答案回填**（第 5 步）：默认 `--where answer_empty`，只补空答案，人工改过的行一律不动；`--re-answer` 才覆盖。卷内没有「参考答案」段的会跳过并打印 `[answers] 跳过（没有参考答案段）`。仍可单独跑 `answer_extract_cli` → `answer_importer_cli`（§4.8）做人工修正。

### 5.1 一站式（pipeline_cli，推荐）

convert 之后只需一条命令，教材/试卷自动分流，各阶段断点续跑：

```bash
cd tools/data-refinery

# Step 1: 爬取素材（ crawler，见 §3）
# Step 2: 转 MD
python src/convert_cli.py --source smartedu

# Step 3: 其余全部（目录→卡片→发布→合并→入库）
python src/pipeline_cli.py --source smartedu

# 追加新页/新书后重跑同一条命令：checkpoint 自动跳过已完成部分
python src/pipeline_cli.py --source smartedu
```

首跑时 `.env` 未配置会自动进入配置引导（从 deploy.sh 产物选择 provider，见 §2.1）。
入库默认增量（不清业务数据）；需要重建全库时显式加 `--purge-business-data`。

### 5.2 分步执行（调试或精细控制）

```bash
# 目录（仅教材）
python src/toc_parse_cli.py --grade 九下

# 卡片（--toc-dir 注入目录约束 + 后置校验）
python src/extract_cli.py --source smartedu --toc-dir output/toc

# 后段（发布 + 入库，merged TOC 建骨架 + 挂卡）
python src/db_loader_cli.py --load-cards --source smartedu --toc-dir output/toc
```

### 5.3 试卷入库

```bash
# 爬虫
cd tools/crawler
python src/crawler_cli.py --site zgkao --url https://www.zgkao.com/shitiku/89047.html --year 2024,2025

# 转换 → 一站式（zgkao 自动跳过 toc/merge）
cd ../data-refinery
python src/convert_cli.py --source zgkao
python src/pipeline_cli.py --source zgkao
```

### 5.4 重新处理（出错了或 prompt 更新）

```bash
# 重新提取指定页
python src/extract_cli.py --reconvert --pages "8-16"

# 重新解析目录
python src/toc_parse_cli.py --reconvert --book "九年级/下册"

# 全部重做
python src/convert_cli.py --reconvert
python src/toc_parse_cli.py --reconvert
python src/extract_cli.py --reconvert

# 重做后再跑总控（merge 是确定性重算，自动覆盖 merged sidecar）
python src/pipeline_cli.py --source all
```

---

## 6. 输出目录结构

```
tools/data-refinery/output/
├── md/                          # convert 产物
│   └── 数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册/
│       ├── page_001.md ~ page_049.md
│       └── images/              # MinerU 提取的图片
├── extracted/                   # extract 产物
│   └── 数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册/
│       ├── page_008.jsonl ~ page_049.jsonl
│       └── diff_report.json     # --toc 单文件模式产出（--toc-dir 模式不写）
├── toc/                         # toc_parse 产物
│   └── 数学/初中/人教版/九年级/下册/
│       ├── 义务教育教科书·数学九年级下册.json            # 初始 TOC（toc_parse 产物）
│       ├── 义务教育教科书·数学九年级下册.merged.json      # toc_merge 合并版（入库用）
│       └── 义务教育教科书·数学九年级下册.merge_report.json  # 合并报告
├── published/                   # publish 产物
│   └── 数学/初中/人教版/九年级/下册/义务教育教科书·数学九年级下册/
│       └── page_008.jsonl ~ page_049.jsonl
├── dictation/                   # dictation_cli 产物（语文默写旁路，见 §4.9）
│   └── 语文/上册/
│       ├── candidates.json                    # 候选清单（目前需人工建，见 §4.9）
│       ├── <书名>.jsonl                        # 入库候选
│       ├── <书名>-review.md                    # 人工过目清单 + 定位留痕 + 已纠正篇目
│       └── <书名>-unresolved.md                # 待人工处理
├── interpretation/              # interpretation_cli 产物（语文解释旁路，见 §4.10）
│   └── 语文/
│       ├── <输入文件名>.jsonl                   # 入库项（--extract 产出 / --load 消费 / 校对闭环载体）
│       └── <输入文件名>-review.md               # 过目清单：句数/字词数/被丢弃的词/未通过/告警
├── assets/                      # 物化图片
│   ├── textbooks/{subject}/{hash}/{sort_order}/
│   └── questions/{subject}/{hash}/{idx}/
├── .checkpoint.json             # convert + extract checkpoint
├── .publish_checkpoint.json     # publish checkpoint
└── .toc_checkpoint.json         # toc_parse checkpoint
```

### 6.1 图片的访问方式（无需单独起静态服务）

`output/assets/` 里的物化图片由 **apps/server 直接托管**（`apps/server/src/main.ts`
的 `useStaticAssets`：`/assets/*` -> `tools/data-refinery/output/assets/*`）：

- 开发期：web 的 Vite dev server 已把 `/assets` 代理到 server（`apps/web/vite.config.ts`），
  前端统一用相对路径 `/assets/...` 取图，不跨域；
- 生产：server 一个进程同时提供 API + 图片，不需要额外的静态服务或 CDN；
- 需要切 CDN/OSS 时，设前端的 `VITE_ASSET_BASE_URL` 环境变量即可，无需改代码。

> 旧的「`python3 -m http.server 3000` + `ASSET_BASE_URL`」开发期方案已废弃。

---

## 7. Checkpoint 机制

每一步都有 checkpoint 文件，记录已处理项。默认增量模式——只处理未完成的新文件。

| 步骤 | Checkpoint 文件 | 跳过条件 | 强制重做 |
|------|----------------|----------|----------|
| convert | `.checkpoint.json` → `converted` | 已转换 | `--reconvert` |
| toc_parse | `.toc_checkpoint.json` → `toc_parsed` | 已解析 | `--reconvert` |
| extract | `.checkpoint.json` → `extracted` | 已提取 | `--reconvert` |
| publish | `.publish_checkpoint.json` → `published` | 已发布 | `--reconvert` |
| toc_merge | —（无 checkpoint） | — | 不需要：确定性纯函数，每次全量重算（毫秒级） |

**`--force` vs `--reconvert`**：
- `--force`：跳过 checkpoint 检查，重新处理，但**不删除**已有输出文件
- `--reconvert`：清除 checkpoint **+ 删除已有输出文件**，完全重做

---

## 8. 常见问题

**Q: 为什么 extract 跑得慢？**
A: 每页都要调 LLM 做标注。用 `--pages "1-10"` 分批处理，或加 `--dry-run` 先看范围。

**Q: 目录页没有被提取？**
A: 正确行为——目录页被 LLM 识别为 `front_matter` 跳过。如需章节结构，用 `toc_parse_cli` 单独解析。

**Q: db_loader 报 "lesson_id not found"？**
A: card 的 `lesson_id` 和 DB 中已有的 lesson name 不匹配。先跑 `toc_parse_cli` + `--load-toc` 建骨架，再跑 `--load-cards`。

**Q: 如何只重做某一本教材？**
A: 大部分 CLI 支持 `--book "九年级/下册"` 过滤，配合 `--reconvert` 只重做指定教材。

**Q: 如何只转换/重转某一年、某一学期的试卷？**
A: 用 `convert_cli` 的维度参数：`--year 2025 --term 下 --source zgkao`
（`--subject 物理`、`--stage 初中` 可再叠加）。学期中英文互通，`下` = `second` = 下册。
多个年份/学科用逗号分隔：`--year 2026,2024 --subject 数学,物理`（同参数取并集）。
只想重转这部分就加 `--reconvert`（只作用于筛出的素材），例如
`python src/convert_cli.py --source zgkao --year 2025 --term 下 --reconvert`。
不确定命中哪些先加 `--dry-run`。注意 `--year` 只对试卷有效（教材路径没有年份维度）。

**Q: db_loader 报「检测到业务数据引用，full-reload 会被外键挡住」？**
A: 库里有学生侧业务数据（错题本/answers/progress 等对 questions/cards 的 FK 引用），
full-reload 的 DELETE 被外键挡住。两种选择：① 确认可丢弃后加 `--purge-business-data`
清空这些业务表再重载；② 改用 `--load-cards` 增量入库（不 reset，不动业务数据）。

**Q: db_loader 报 MySQL ERROR 1451 (FK constraint)？**
A: 通常是业务表手动造过数据或守卫未覆盖的新外键。先排查引用 questions/cards 的表
（`information_schema.KEY_COLUMN_USAGE`），清空引用行或改用 `--load-cards`。

**Q: extract_cli 报 "TOC file not found"？**
A: `--toc` / `--toc-path` 传的路径不对。TOC 实际输出路径是
`output/toc/{学科}/{学段}/{版本}/{年级}/{册次}/{书名}.json`（注意有学段、册次两层目录，
文件名无 `_toc` 后缀），先用 `find output/toc -name "*.json"` 确认实际文件名。
更省事的方式：用 `--toc-dir output/toc` 按书自动匹配，不用拼路径。

**Q: merge_report.json 里的 unresolved / section_created_from_subsection 是什么？**
A: `unresolved` 是无法解析出编号的卡片标签（如非编号孤立标题），不参与合并，靠
lesson 继承兜底；`section_created_from_subsection` 是目录页连 N.M 级节都没列、
由子节标签反推补建的父节（标题用子节标题兜底），建议人工核对。

**Q: pipeline_cli 首跑时卡在「数据管线 LLM 配置」选择？**
A: 这是 `.env` 缺失时的配置引导（见 §2.1）：从 deploy.sh 已配置的 provider 中
选一个即可；也可以预先 `export REFINERY_PROVIDER=kimi` 跳过交互。

**Q: 在向导里选了页码范围，为什么 extract 还是全部 [skip]、没调 LLM？**
A: checkpoint 增量语义（§7）：已提取过的页自动跳过以省 LLM 成本，`[skip]` 日志
正是这个含义。要**重新生成**这些页：向导里对「强制重做已提取的页?」选 `y`
（等价命令行加 `--reconvert`），会清掉对应页的提取/发布记录，重新切割 → 标注 →
发布；入库按书替换，自动覆盖旧卡。
