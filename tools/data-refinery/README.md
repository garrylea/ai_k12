# Data Refinery（批量模式）

离线数据准备工具，将素材（PDF / Word / PPT / 教材图片）转换为 Markdown，再调用 LLM 提取结构化题目或教材卡片。

## 目录

```
tools/data-refinery/
├── src/
│   ├── config.py             # 配置加载（.env）
│   ├── scanner.py            # 素材扫描器（PDF / Office / 图片书）
│   ├── checkpoint.py         # 断点续传
│   ├── convert.py            # MinerU 调用（含 resume：已有 .md 的页跳过）
│   ├── convert_cli.py        # convert 子命令
│   ├── markdown_scanner.py   # Markdown 扫描器（含 kind 判定：试卷/答案 -> questions）
│   ├── image_scan.py         # 页面图片扫描（尺寸 + 折算字数，小图标舍弃）
│   ├── page_chrome.py        # 教材运行页眉/页脚/水印剥离（书级频率统计）
│   ├── page_markers.py       # 试卷/答案页码标记清洗（强/弱锚点 + 行内粘连）
│   ├── qr_detect.py          # 二维码图剔除（切题前，避免误挂到选项上）
│   ├── card_splitter.py      # 卡片拆分（内容不动，按标题/长度/图片切块）
│   ├── card_labeler.py       # LLM 卡片标注（page_type/card_type/lesson_id/title）
│   ├── question_splitter.py  # 试卷切题（按题号切分 + 答案对齐 + 选项拆分）
│   ├── question_labeler.py   # LLM 试卷题标注（type/difficulty/KP + 完整性检测/修复）
│   ├── question_extract.py   # 试卷切题编排（切分 -> 标注 -> 写 ExamQuestion JSONL）
│   ├── answer_merger.py      # 试卷/答案两份 MD 的合并或择一（含配对规则）
│   ├── paper_meta.py         # 从相对路径解析试卷元数据（subject/grade/年份/考区）
│   ├── extract.py            # 共用 JSON 解析/修复工具（供各 labeler / KP 脚本复用）
│   ├── extract_cli.py        # extract 子命令（cards / questions 自动分流）
│   ├── toc_parse_cli.py      # 目录页 -> TOC JSON 子命令
│   ├── toc_merge.py           # card 标签合并进 TOC（产出 .merged.json sidecar）
│   ├── env_bootstrap.py       # 首跑配置引导（从 deploy.sh 产物生成 .env）
│   ├── image_rewrite.py      # 图片引用物化 + 路径改写
│   ├── asset_store.py       # 资产存储
│   ├── publish_cli.py        # publish 子命令
│   ├── lesson_anchor.py      # 页码锚定：按 md 页码确定性修正章归属（挂卡时）
│   ├── db_loader.py          # MySQL 入库（find-or-create 结构 + full-reload + 单卷重载）
│   ├── db_loader_cli.py      # db_loader 子命令
│   ├── answer_importer.py    # 题目内容回写核心（answer/approach/explanation/type）
│   ├── answer_importer_cli.py # answer_importer 子命令（--export / --records / --doc）
│   ├── fix_page_markers_cli.py # 存量题库页码清洗（预览/备份/UPDATE/复查）
│   ├── answer_doc.py         # Markdown 按卷答案文档解析（纯函数层）
│   ├── answer_records.py     # JSONL 记录的解析/校验与 export 序列化（纯函数层）
│   ├── refinery_cli.py       # 串联 publish + db_loader（旧入口，保留）
│   ├── pipeline_cli.py       # 总控：toc_parse→extract→publish→toc_merge→db_loader
│   ├── pipeline_wizard.py     # pipeline_cli 无参运行时的交互式向导
│   ├── llm.py                # LLM 客户端（多 provider 工厂）
│   ├── api_key_crypto.py     # AES-256-GCM 加解密（与服务端 llm_models/llm_plans 密文兼容）
│   ├── llm_plans.py          # 模型套餐/渠道解析与同步（llm_plans + llm_plan_models）
│   ├── llm_plans_cli.py      # 渠道管理 CLI（sync/list/resolve/add-model/remove-model）
│   ├── label_model_tags.py   # 数学题中考模型标签（按模型名解析渠道 + 按试卷条件筛题）
│   ├── models.py             # Pydantic 数据模型
│   ├── generate_kp_tree.py   # 知识点树生成（LLM -> 校验 -> 种子 SQL）
│   ├── prompts/              # Prompt 模板
│   │   ├── textbook_cards.txt
│   │   ├── question_labeler/ # 标注提示词：_common.txt + 每学科一份
│   │   │   ├── _common.txt   #   JSON 契约/字段/知识点约束（唯一真源）
│   │   │   ├── chinese.txt   #   语文：3 选项、画线句/链接材料只报告不修复
│   │   │   ├── math.txt      #   数学：4 选项、纯图选项不算缺陷
│   │   │   ├── english.txt   #   英语：完形填空共用选项池
│   │   │   ├── physics.txt / chemistry.txt / politics.txt
│   │   │   └── _generic.txt  #   未单独配置的学科（生物/历史/地理）
│   │   ├── question_kps/     # 知识点标定：_common.txt + 每学科一份
│   │   │   ├── _common.txt   #   白名单约束/JSON 输出（唯一真源）
│   │   │   ├── chinese.txt / math.txt / english.txt
│   │   │   ├── physics.txt / chemistry.txt / politics.txt
│   │   │   └── _generic.txt  #   未单独配置的学科
│   │   ├── kp_tree.txt
│   │   ├── toc_parse.txt
│   │   └── exam_questions.txt
│   ├── backfill_practice_questions.py  # 一次性：回填练习题（历史数据）
│   ├── backfill_question_kps.py        # 一次性：回填题目知识点（历史数据）
│   ├── migrate_flat_to_groups.py        # 一次性：扁平结构迁移到 groups（历史数据）
│   ├── backfill_multi_choice.py         # 一次性：多选题题型回填（存量数据）
│   ├── backfill_section_types.py        # 一次性：按大题区间回填题型（存量数据）
│   ├── migrate_content_hash.py          # 一次性：content_hash 口径迁移
│   ├── fix_question_kps_and_active.py   # 一次性：启用 no_change 题 + 从 extracted 回填 KP
│   ├── scan_recognition_issues.py       # 识别问题扫描（补跑 / 看明细）
│   ├── fix_question_cli.py              # 逐条引导补题（独立入口）
│   ├── apply_fixes_cli.py               # 人工补题写库（apply_fixes.py 的薄壳入口）
│   └── split_snapshot.py                # 切题黄金快照 --write / --check（行为回归）
├── conftest.py                          # pytest 就地要求：把 src/ 加入 sys.path
├── tests/
├── requirements.txt
└── .env.example
```

> **目录约定（2026-11-05 收敛）**：所有 Python 工具代码 —— 库模块、阶段 CLI、一次性回填/迁移、回归与运维入口 —— **统一放 `src/`，不再另建 `scripts/` 等平行的 Python 目录**。原 `scripts/` 下 7 个文件已全部并入 `src/`。`src/` 是扁平 import 命名空间（无 `__init__.py`，由 `conftest.py` 把 `src/` 加入 `sys.path`），运行方式统一 `python3 src/xxx.py`（脚本目录本身已在 `sys.path` 上，不需要再 `sys.path.insert`）；脚本里 `ROOT = Path(__file__).resolve().parents[1]` 仍指向 `tools/data-refinery/`，用于拼 `output/` 与 `tests/fixtures/` 路径。根目录只保留 pytest 就地要求的 `conftest.py`，以及 2026-08 遗留的 `backfill_practice_content.py` / `mark_needs_review.py` / `test_labeler_single_card.py`，**不再往根目录新增 Python 工具脚本**。

## 安装

```bash
cd tools/data-refinery
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

复制并编辑环境变量：

```bash
cp .env.example .env
# 填入 LLM_AUTH_TOKEN（refinery 专属鉴权，勿用 ANTHROPIC_* 会被 shell 覆盖）、DB_* 等
```

> **或者跳过手写**：先跑过 `tools/deploy.sh`（生成了 `apps/server/.env`）的话，
> 直接运行 `pipeline_cli`，首跑会列出已配置的 provider 让你选一个并自动生成 `.env`。

## 使用

### 0. pipeline：一站式总控（推荐）

```bash
python src/pipeline_cli.py                          # 无参数：交互式向导
python src/convert_cli.py --source smartedu   # ① 素材 → MD（仍单独跑）
python src/pipeline_cli.py --source all       # ② 其余全部：目录→卡片→发布→合并→入库
python src/pipeline_cli.py --source all --dry-run
python src/pipeline_cli.py --book "九年级/下册" --pages "8-30"    # 部分提取
python src/pipeline_cli.py --book "九年级/下册" --pages "8-30" --reconvert   # 重新生成这些页
python src/pipeline_cli.py --interval 2 --batch-size 10 --batch-sleep 60   # LLM 节流
python src/pipeline_cli.py --purge-business-data   # 全量重载（清业务数据，不可恢复）
```

**无参数运行进入交互式向导**：逐项选择素材来源 → 是否提取目录 → 卡片范围
（全部 / 选书目 + 页码，可强制重做已提取的页 = `--reconvert`）→ LLM 模型
（当前配置 / deploy 已配置的其他 provider / 手动输入自定义模型，仅本次运行生效）→
入库模式（增量 / 全量重载需二次确认 / 跳过）→ 显示执行计划确认（Y 执行 / d 试运行 /
n 取消）。带参数运行时跳过向导直接执行。

教材/试卷自动分流（试卷跳过目录提取与合并）；各阶段沿用原有 checkpoint，
重复执行只处理新增/未完成部分；入库默认增量（`--load-cards` + merged TOC 建骨架）。
card 分析发现的新小节由 `toc_merge` 在入库前合并进
`output/toc/{书名}.merged.json`（不回写初始 toc.json），新小节会建成自己的 lesson 行。

> **只导试卷（zgkao）请用 `import_cli`**：它在同样四步之后多一个第 5 步「答案回填」
> （试卷 md → `questions.answer`，默认只补空答案）。见使用手册 §4.11 / §5.0。
> `import_cli` 调用 MinerU 转换时固定带 `--model vlm`。

### 0.1 自建专题卷（`--self-built`）

手工写的单文件试卷，不走 MinerU，也不跑答案回填：

```bash
python src/import_cli.py --file "自建专项题1" --self-built --preview   # 只看切题，不调 LLM/不写库
python src/import_cli.py --file "自建专项题1" --self-built             # 物化 + 建卷 + 入库
```

格式（答案小标题的冒号可有可无）：

```md
## 试卷
1. 题干……
![](images/fig1.jpg)

## 参考答案
1.
### 答案
……
### 思路
……
### 解析
……（可内嵌 <svg>）
```

- 答案区标题 `## 答案` / `## 参考答案` 均可；`解析` 写入 `questions.explanation`，
  `思路` 写入 `questions.approach`（内嵌 `<svg>` 原样保留，前端能渲染）。
- 这套「`1.` 裸题号 + `### 答案/思路/解析`」写法 `--answers` 同样支持（见 §6
  「输入二：Markdown 按卷文档」写法 B）——同一份手写答案 md 既能建自建卷，也能
  回填已有卷的对应题号。
- 目录前两段必须是「学科/学段」（如 `数学/初中/自建题/`）。年级、学期、考试阶段、
  年份优先从参数、文件名和 `## 试卷：...` 标题识别；仍缺的会在交互终端逐项询问，
  答案写入 sidecar，重跑不再重复问。默认按初三上期末、当前年处理；非交互终端缺信息时
  跳过该卷，不静默拼造元数据。考试阶段只接受 `期中 / 期末 / 模拟一 / 模拟二 / 零模`。
- 图片放本卷 `images/` 下用 `![](images/xxx.jpg)` 引用，publish 会物化到本卷资源目录；
  直接复制别卷的 `questions/...` 也可以，`--self-built` 会先拷到本卷 `images/` 再改写。
- 该参数自动跳过 convert（手工 md 无 PDF）与答案回填（答案已在 md 里）。

### 0.2 语文古诗文课本导入（`--chinese-passages`）

语文课本扫描图不经 MinerU，直接由 deepseek-flash 读出目录、正文、重点字词、逐句译文和整篇译文，并写入 `chinese_passages`。单本课本一条命令：

```bash
python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"
```

默认按 `(篇名, 册次)` 跳过库中已有篇目（保护九上/九下），新导入 `memorize_required=1`、`genre` 由模型给出；加 `--dry-run` 只预览目录候选，不写库。详见使用手册 §4.14。

### 0.3 古诗含义模板导出（`meaning_cli`）

按年级/学期导出「含义专项」空白模板（原文预填、含义/情感留空），人工填写后用 `--apply` 回写：

```bash
python src/meaning_cli.py --export --input inputs/meaning/七年级.md --grade 七年级          # 七年级上下册全部
python src/meaning_cli.py --export --input inputs/meaning/七上.md --grade 七年级 --semester 上册  # 只七上
python src/meaning_cli.py --apply  --input inputs/meaning/七年级.md                          # 填完回写
```

`--semester` 只认 `上册` / `下册`；**不填 = 所指定年级的上下册全部**，两个都不填 = 全量。只导出诗词（`genre='poem'`），文言文不出模板。过滤只对 `--export` 生效，`--apply` 始终按原文定位整表写。标准答案由人工手写，CLI 不调 LLM。

### 1. convert：素材 → Markdown

```bash
python src/convert_cli.py --source zgkao --dry-run
python src/convert_cli.py --source smartedu
python src/convert_cli.py --source zgkao --model vlm   # 指定 MinerU 模型版本（也可用 pipeline）
```

`--model` 指定 MinerU 模型版本（`vlm` / `pipeline`；不传则用 MinerU CLI 自己的默认）。
`import_cli` 调用的转换（含 `--answers` 的 PDF 答案转换）固定传 `--model vlm`，不用手动加。

`src/scanner.py` 是**唯一**素材发现入口：除 `*.pdf` 外也收 `.doc` / `.docx` / `.ppt` / `.pptx`（整份文档，MinerU `extract` 原生支持），教材拆页图片仍走 `page_*.jpg`。手工放进 `tools/crawler/data` 的 Word/PPT 卷子会与 PDF 一样被转换。**口径**：`--source smartedu` 只认拆页图片（`kind="images"`），Word 卷请用默认 `--source all`，或卷名带「试卷/答案」时走 `--source zgkao`；同目录同名不同后缀（`foo.pdf` + `foo.docx`）会撞输出目录，PDF 保留原名、Office 那份的 rel_path 加 `_docx` 等后缀区分。新增输入格式须同时改 `scanner.py` 的 `DOCUMENT_SUFFIXES` 与 `convert.py` 的 `MineruRunner._DOCUMENT_SUFFIXES`（两处必须一致，`tests/test_scanner.py` 有对账护栏）。

**命名（不必打中点）**：`西城35中期中练习1.docx` 会解析成 区县=西城 / 学校=35中，标题 `2026 西城·35中 初三 期中`。地点段支持 `·`、`-`、`_`、`/`、空格、`、`、`，`，也支持直接连写；学校简称认「数字/中文数字 + 中」（`35中`、`八十中`、`北京三十五中`），`初中/高中/期中` 不会被误判。新增区县改 `paper_meta.DISTRICTS`。

按维度筛（精确过滤，与 `--materials` 取交集）：

```bash
python src/convert_cli.py --source zgkao --year 2025 --term 下      # 2025 年下学期全部试卷
python src/convert_cli.py --source zgkao --subject 物理,数学 --year 2026,2024   # 多值逗号分隔
python src/convert_cli.py --source smartedu --stage junior --term 下册
python src/convert_cli.py --source smartedu --materials "数学九年级上册"
```

`--subject` / `--stage` / `--term` / `--year` 对应素材路径 `{学科}/{学段}/{学期}/{年份}/…`（试卷）与
`{学科}/{学段}/{出版社}/{年级}/{学期}/{书名}`（教材）；每个参数都可用逗号分隔多个值（同参数内取并集，
参数之间取交集，与 `--materials` 也取交集）。学期中英文互通（`下` = `second` = 下册，
`上` = `first` = 上册），`--year` 仅试卷有。按范围重转加 `--reconvert`（只作用于筛出的素材）。

`--materials` 是**关键词**，不是整段子串：按空格（含全角）、`-`、`_`、`/`、`·`、`、` 分词，
**每个词都要出现在相对路径里**（顺序无关、不分大小写）。条目之间用逗号分隔、取 OR；单条内部取 AND。
所以 `--materials "2026 海淀"` 与 `--materials "海淀-2026"` 等价。
完整参数表见 [使用手册 §4.1](../../docs/data-refinery-使用手册.md)。

输出到 `tools/data-refinery/output/md/`，保留 MinerU 生成的 `.md`、`images/` 及中间文件。

### 2. extract：Markdown → 结构化 JSONL

```bash
python src/extract_cli.py --source zgkao --dry-run
python src/extract_cli.py --source smartedu
```

只提取单份卷 / 单本书（关键词分词匹配，所有词都命中）：

```bash
python src/extract_cli.py --file "2024 西城 模拟二"      # 顺序无所谓，差一个词就不命中
```

输出到 `tools/data-refinery/output/extracted/`，每份 Markdown 镜像一个 `<stem>.jsonl`（如 `page_001.jsonl`、`<试卷名>.jsonl`），多页教材各自独立、互不覆盖。

**lesson_id（教材卡片）**：LLM 每张卡片输出小节/章标题原文作为标识，续页/续卡片填 null，由 CLI 按书跨页继承（per-book running 状态），保证一节的内容落在同一 lesson_id。章前综述归该章"第 0 节"。封面/目录/版权/前言等前置内容不抽取（输出空 items）。断点续传时从已抽页 jsonl 回填状态。`--file` 只抽单页时不携带跨页状态，续页 card 的 lesson_id 可能为 null。

### 2.5 页码清洗（试卷/答案）

MinerU 对一份 PDF 只输出**一个 md**，md 里没有页边界；页脚（`第5页（共8页）`、`共6页`）是普通文本行，不洗会被 `split_page` 当成上一题/上一题的续行，污染答案、题干和共享材料。

- 模块：`src/page_markers.py`；强锚点 `第N页 + 共M页/斜杠`、弱锚点独行 `第N页`/`共N页`/`2页 共7页`（「第」被 OCR 丢掉）；整行/行内删除；行尾续行合并；围栏/HTML 标签/表格内只记 manual。
- 同时删「重复的卷首标题（运行页眉）」：只认文件顶部连续标题行，后续以 `#` 出现、是标题子串或与它有 ≥12 字公共前后缀；含「答案/评分/解析/参考」和章节标题（`一、`/`第N部分`/`（一）`）一律不删。35中 2026 期中题28 末尾多出的「北京市第三十五中学」就是这类。
- 接入点：`question_extract`（主提取）、`publish_cli`（published 兜底，保证 db_loader 的唯一输入是干净的）、`answer_extract_cli`（独立答案）、`answer_backfill`（答案回填）、`scanned_emphasis`（语文加点 md 侧切题）。
- 人工补题（2026-11-26 起）：**一题一卡**，卡片给全现状（题干/选项/共享材料/题内材料/答案/图/依据），主菜单选段：`1` 题干/选项 · `2` 共享材料 · `3` 题内材料 · `4` 答案 · `5` 图 · `E` 编辑器改整题 · `R` 全换（清材料/图） · `回车` 保存并结束 · `k` 该题无问题（不写库） · `s` 稍后（不保存） · `q` 退出。槽内规则：回车=不改，其余都是内容（`EOF` 结束）；命令 `:e` 编辑器 / `:l` 逐行 / `:f` 文件·剪贴板 / `:c` 清空 / `:p` 看全文（旧 `@路径` 取消，统一 `:f`）。`k`/回车/`s` 三个不写库出口分明（有未保存修改时 `k`/`s` 第一次只警告，第二次才丢弃）；只缺答案的题直接进答案槽；缺题先出关联题卡再补本题。
- 切题预览：`python3 src/import_cli.py --file <卷名> --preview` —— 必要时先 convert 出 md，再打印每题「题号 / 选项数 / 答案首 24 字 / 材料有无 / 题干首 40 字+尾 10 字」，图片显示成 `[图片]`（按 4 字计入长度）。不调 LLM、不入库。已有 md 时可用 `--preview --skip-convert`。
- `--dry-run` 不写盘，所以**只有 PDF、还没 md** 时它只报 `0 个文件`；这种情况要用 `--preview`。
- **禁止**用「删除纯数字行」清页码：一零一物理的 `1/2/3/4` 是图片标号；`本试卷共8页`、`请阅读第 2 页` 是正文。
- 存量库清洗：`python3 src/fix_page_markers_cli.py --apply --yes`（默认预览；先备份、按 id 聚合 UPDATE、写后复查；`content` 变化重算 `content_hash`，冲突整行跳过）。
- 识别问题扫描新增两类**只记录、不自动修**的条目：`options_incomplete`（选择题选项 < 4，语文 < 3；MinerU 丢选项找不回来）、`answer_missing`（md 自带答案区但题库答案为空）。都进 `output/recognition_issues.jsonl`，由 `fix_question_cli.py` 逐条让人补。

### 3. publish：物化图片 + 改写路径 -> published JSONL

```bash
python src/publish_cli.py --source zgkao --dry-run
python src/publish_cli.py --source smartedu

# 只发布某一卷试卷 / 某一本教材（关键词分词匹配）
python src/publish_cli.py --book "数学-初三(上)-202507-海淀-（上）期末考-试卷"
```

> `--dry-run` 与正式发布同口径应用 `--source`/`--pages`/`--book`，可以用它验证单卷命中。

读 `output/extracted/` 的 `<stem>.jsonl`，把 `content`/`options`/`explanation` 里的原始图片引用 `![](images/xxx.jpg)` 按 §9 规范名（`stem_NN`、`opt_{label}`、`explain_NN`、`page_{N}_fig_{NN}`）物化到 `output/assets/`，改写为规范相对路径，并填充 `content_metadata.images[]` / `options[].image_url`。产物写到 `output/published/`（与 extracted 同构的 `<stem>.jsonl`）。

> 资源路径用源相对稳定键（`questions/{subject}/{hash}/{idx}`、`textbooks/{subject}/{hash}/{sort_order}`）。subject 按文件路径首段推导（2026-08-26 前曾硬编码 `math` 误标化学，已修）。

#### 图片静态服务（由 apps/server 提供，无需单独起服务）

`output/assets/` 的图片由 **apps/server 直接托管**（`src/main.ts` 的
`app.useStaticAssets`：`/assets/*` -> `tools/data-refinery/output/assets/*`）：

- 开发期：web 的 Vite dev server 已把 `/assets` 代理到 server（`vite.config.ts`），前端按相对路径 `/assets/...` 取图即可；
- 生产：server 与静态图同进程，无需额外静态服务或 CDN；
- 前端构建产物用 `/static/` 前缀（`build.assetsDir`），避免与 `/assets` 代理冲突。

> 旧的「python -m http.server 3000 + ASSET_BASE_URL」方案已废弃（曾作为开发期临时方案）。

### 4. db_loader：published JSONL -> MySQL

四种模式：

```bash
python src/db_loader_cli.py --source all --dry-run   # 模式 A 试运行
python src/db_loader_cli.py --source all              # 模式 A：全量重载（默认）
python src/db_loader_cli.py --load-toc --toc-path output/toc/数学/初中/人教版/九年级/下册/书名.json   # 模式 B：只建 TOC 骨架
python src/db_loader_cli.py --load-cards --toc-path output/toc/....json                            # 模式 C：只入库不 reset
python src/db_loader_cli.py --reload-source "数学-初三(上)-202507-海淀-（上）期末考-试卷"           # 模式 D：单卷重载（试卷）
```

读 `output/published/<stem>.jsonl`，按 kind 入库：

- **cards**（教材）：按书目录分组、按页顺序收集，`sort_order` 跨页全局重排（保证 `uniq_cards_lesson_sort` 不碰撞）；解析 `rel_path`（`学科/学段/版本/年级/学期/书名`）派生 `textbook_versions`+`semesters`；解析 `lesson_id` 标签（`第N章 X` 章综述、`N.M[.K] X` 节）派生 `units`+`lessons`；`lesson_id` 标签映射到 `lessons.id` 后 INSERT cards。
- **questions**（试卷）：`subject_id` 别名归一（`chem`->`chemistry`）-> `subjects.id`，INSERT questions。

幂等：full-reload。每次跑先 `DELETE textbook_versions`（级联清 cards/lessons/units/semesters）+ `DELETE questions`，再重插；结构 find-or-create。`--source smartedu` 只清 cards 侧，`zgkao` 只清 questions。`--dry-run` 只列文件不入库。

**业务数据守卫（FK 保护）**：`answers`/错题本/`variation_questions`/`progress` 等业务表对 questions/cards/textbook_versions 有 `ON DELETE RESTRICT` 外键。full-reload 前会预检这些表：有数据且未传 `--purge-business-data` 时**报错退出**（防止误删学生数据）。两条出路：① 加 `--purge-business-data` 显式清空业务表后重载（不可恢复）；② 改用模式 C（`--load-cards`，增量入库，不动业务数据）。

**模式 D：单卷重载（试卷）**——新增一张卷、或改卷后重发，用 `--reload-source <文件名去扩展名>`。按文件名 stem 在 `output/published/` 找到该卷 jsonl，据 `parse_paper_meta` 建/找 `exam_papers`（source_key = 相对路径去 `.jsonl`），删该卷旧题 + `paper_questions` 关联后重插；**不 reset 其他表、不碰其余卷、不动业务数据**。该卷题被 answers/错题本/变式题引用时默认保留旧题行（仅清关联后重插，跨卷共享题也保留）；要连旧题行一起删才加 `--purge-paper-data`（学生数据不可恢复）。试卷要单卷更新只能用这条——模式 C 的 `--load-cards` 会遍历 `published/` 下所有文件逐题入库（`content_hash` 相同的题复用、不会重复插），但改过内容的题会新插一行、旧行留在库里变脏数据。

> DB 初始化（含 `subjects` seed）由 `tools/db/install_mysql.sh` 完成；连接配置见下表 `DB_*`。

### 5. refinery：一键串联 publish + db_loader（旧入口，保留）

```bash
python src/refinery_cli.py --source all            # publish + db_loader
python src/refinery_cli.py --source all --dry-run  # 两步都只打印
python src/refinery_cli.py --skip-publish          # 只 db_loader
python src/refinery_cli.py --skip-load             # 只 publish
python src/refinery_cli.py --purge-business-data   # 库里有业务数据时显式清空后全量重载
```

把后段（extracted -> published -> MySQL）串起来一键跑。新工作流请用 `pipeline_cli`（总控，含目录注入与 toc_merge）。

> 完整参数表与推荐工作流见 [使用手册](../../docs/data-refinery-使用手册.md)。

### 6. answer_importer：题目内容回写（答案/解题思路/解析/题型）

把人工或 AI 产出的题目内容回写 `questions` 表：`answer`（答案）、`approach`（解题思路）、`explanation`（详细解析）、`type`（题型）。**默认 dry-run 只出 diff 报告，`--apply` 才写库**；幂等可重跑。与题目的切题/入库无关，是对已入库题的内容做人工/AI 补全。

**题解内嵌分段（2026-11-27）**：答案区与答案文档里的
`答案/正确答案/参考答案` 归 `answer`，`解析/分析/思路/解题思路` 归
`approach`，`详解/解答/点睛` 归 `explanation`。共享解析器在
`src/answer_sections.py`，答案块先按题号归属再拆字段；裸 `解：/证明：`
不单独迁移。extract → publish → db_loader 全链路透传 `approach`，其图片
按 `approach_NN` 物化。

**一题一解析（2026-12-02）**：没有卷末统一答案区、每题后紧跟
`【解析】/【分析】/【解答】` 的汇编解析版，切题阶段会按题号把解析块从题干切出再分段；
解析正文不再留在题干。证明题无独立短答案时 `answer` 留空，内容进 `approach`。

**汇编/题集（2026-12-02）**：原卷题号反复出现（8/16/26/27/28 各多次）的卷子按出现顺序
重编号 1..N，原题号写进 JSONL 的 `original_no`（`group_id` 仍是大题分组「一/二/三/四」）；
`答案：` 块短答案进 `answer`、长过程进 `approach`。文件名带「有答案/含答案/答案版」按带答案的试卷处理。

存量混合题解用一条命令整理，先预览、确认、备份、事务写入并复查：

```bash
python3 src/normalize_embedded_answers_cli.py --apply
```

已有 `approach` / `explanation` 不会被覆盖：旧内容在前，新拆出的内容以空行
追加在后；`answer_verified` 保持原值。多题答案混入或缺少答案正文的行会跳过并报告。

```bash
python src/answer_importer_cli.py --records edits.jsonl                 # dry-run：diff 报告，不写库
python src/answer_importer_cli.py --records edits.jsonl --apply         # 确认后写入（需输 yes）
python src/answer_importer_cli.py --records edits.jsonl --apply --yes   # 跳过交互确认（编排调用用）
python src/answer_importer_cli.py --doc 答案.md --paper-id 3            # Markdown 按卷回写
python src/answer_importer_cli.py --export --where answer_empty --out to_fill.jsonl   # 导出待补模板
python src/answer_importer_cli.py --list-papers 海淀                    # 标题重名时列候选
```

**输入一：JSONL（可编程批量）** 每行一条记录，定位键三选一（`question_id` / `paper_id`+`question_no` / `content_hash`），内容字段至少一个：

```jsonl
{"question_id": 12345, "answer": "B", "approach": "先配方求顶点，再取对称轴处最值"}
{"paper_id": 3, "question_no": 17, "type": "calculation"}
```

**输入二：Markdown 按卷文档**——`--doc` / `--answers` 都认下面两种写法，也可混用：

写法 A（规范答案文档，`answer_extract_cli` 产出）：

```md
# 试卷：2026 海淀 初三 期末
## 1
答案：A
思路：代入即可。
解析：完整过程。
---
## 2
答案：B
```

写法 B（本 README §0.1 `--self-built` 的手写样式；答案 PDF 经 MinerU 直转的 md 也常是这种）：

```md
# 试卷

1.
### 答案
A
### 思路
代入即可。
### 解析
完整过程。

2.
### 答案
B
```

解析规则：

- 题号识别三种：`## <题号>`、`### <题号>`、或独立一行 `<题号>.`。`<题号>.` 后必须为空（有正文会被当作解析正文的编号列表，不算题号）。
- 字段识别两种：`答案：`（冒号版）与 `### 答案`（小标题版，冒号可有可无）；`思路`、`解析`、`题型` 同理，后两者可选。`答案` 为必写，缺任一题的答案整个文档校验失败。
- 两种写法可混用；题号都对应 `paper_questions.question_no`。
- 多行内容换行续写，空行保留；围栏代码块（如内嵌 SVG）原样保留。
- 标题 `# 试卷` 或 `# 试卷：<标题>` 均可（前者配合 `--paper-id` / 按文件名定位卷）。

**补缺口两步法**：`--export --where answer_empty` 导出模板 → 填写 → `--records to_fill.jsonl --where answer_empty --apply`。导入时 `--where` 会校验每条记录的目标题仍满足条件，不满足的跳过并报告。

**回写语义**：`answer`/`approach`/`explanation` 给了非空值即覆盖；`type` 仅在与原值不同时改；任一字段实际写入 → `answer_verified=1`（人工/AI 核验标记）；无变化的记录不发 UPDATE。

> **安全须知**：`--apply` 需交互输 `yes`；`--limit` 默认 500（导入超限直接拒绝，导出取前 N 条并打印截断警告）；**全量导入前先做快照** `mysqldump -u ai_k12 -pai_k12 ai_k12 questions > questions_snapshot.sql`，首次先小批（2-3 题）验证匹配无误再放量。已核验内容（`answer_verified=1`）会计入 `db_loader` 的 full-reload 守卫，未 purge 时中止而非静默覆盖。
>
> 完整参数表、选择器 `--where` 全量取值、锚文档格式见 [使用手册 §4.8](../../docs/data-refinery-使用手册.md)；设计见 `docs/superpowers/specs/2026-09-10-question-content-importer-design.md`。

**从 import_cli 一条命令导入（2026-11-05）**：`--answers PATH|KEYWORD` 把答案文件（或按关键词匹配到的答案文件）交给第 6 步，不必单独跑本 CLI。

```bash
# 单卷：按关键词定位（空格分词、所有词都命中；命中多份会让你选）
python src/import_cli.py --subject 道法 --file "2026 海淀"

# 新卷：导入 + 答案一次走完（非 dry-run 自动 --apply --yes）
python src/import_cli.py --subject 数学 --files "西城35中" \
  --answers output/answers/西城35中期中练习1.md

# 已有卷只补答案：只给 --answers，自动只跑这一步
python src/import_cli.py --answers output/answers/西城35中期中练习1.md

# 只给关键词：按空格分词模糊匹配 exam_papers 试卷列表（多份让你选），
# 再按选中试卷素材名在 output/answers / ~/Downloads / 素材目录找答案文件（多份同样让你选）
python src/import_cli.py --answers "35中 期末月考"
```

交互选中一份后，`import_cli` 会把该卷的完整相对路径作为精确选择器传给 convert/extract/publish/meta/db_loader/扫描/补题；即使另一份卷名包含所选短卷的全部关键词，也不会被再次匹配。公开 `--file` 仍保持“空格等分词、全部命中”的语义。

**只给 `--answers`（不带 `--file/--files/--subject` 等范围参数、也不带 `--re-*`）时，自动跳过 convert~入库与识别扫描/补题，只做答案导入** —— 避免为了补答案把全库管线重跑一遍。想「新卷导入 + 答案一次走完」就同时给范围参数（`--subject/--files`）。

`.md` 定位优先级：**显式 `--paper-id` > `--file/--files` 卷名关键词反查（须唯一命中）> 文档里的 `# 试卷：` 标题**。卷名重名（如「昌平一中」同时命中语文卷和数学卷）时用 `--paper-id` 指定，不要用 `--file`（给了范围参数会连带跑前 5 步）：

```bash
python src/import_cli.py --answers 昌平一中题解.md --paper-id 362
```

`.jsonl` 直接透传 `--records`（记录自带定位，`--paper-id` 会被忽略）。`--answers` 不受 `--skip-load` 限制。

**只补题（`--fix-only`）**：等价于手写 `--skip-convert --skip-extract --skip-publish --skip-meta --skip-load --skip-answers`，只跑「扫描识别问题 → 人工补题 → 补题入库」，**不会重跑 MinerU、切题或入库**：

```bash
python src/import_cli.py --subject 物理 --file "汇文" --fix-only
# 题已经补在 output/manual_fixes/ 里、只想写库：加 --skip-review
python src/import_cli.py --subject 物理 --file "汇文" --fix-only --skip-review
```

`--fix-only` 与 `--answers` / `--cards-only` / `--reconvert` / `--re-extract` / `--re-publish` / `--redo` 互斥（同给会直接报错）。

### 7. label_model_tags：数学题中考模型打标

给在架初中数学题按「大类 + 具体模型」打 `question_model_tags` 标签（只写标签表，不改题/知识点/掌握度）。**默认增量**：只处理 `questions.model_tagged_at IS NULL` 的题（含判定「无标签」的空结果也会置时间戳）；已打过标签的跳过，除非加 `--redo`（人工改过的题 `model_tag_source='manual'` 永远不碰）。

```bash
# 看有哪些模型可选、默认用哪个、最近一次测试是否可用
python3 src/label_model_tags.py --list-models

# 增量：只补未处理的题（不传 --model 时用后台「打标默认」模型，未设置时回退 qwen3.8-max）
python3 src/label_model_tags.py

# 指定模型（llm_plans 模型名或别名：qwen4-max / qwen3.8-max / deepseek-flash / local 等）
python3 src/label_model_tags.py --model qwen4-max

# 按试卷定位整卷：关键词模糊匹配（同 import_cli --file，命中多份时交互选择）或直接给试卷 id
python3 src/label_model_tags.py --file "2026 海淀 模拟一"
python3 src/label_model_tags.py --file "2026 海淀 模拟一" --dry-run
python3 src/label_model_tags.py --paper-id 42

# 按试卷条件筛出一批题（多个值逗号分隔，不同条件须同一份卷子）
python3 src/label_model_tags.py --year 2026 --grade 初三 --question-no 27
python3 src/label_model_tags.py --year 2026 --grade 初三 --exam-type 模拟一 --question-no 27 --model deepseek-flash

# 先看会命中哪些题（只查库打印，不调 LLM、不写库）
python3 src/label_model_tags.py --year 2026 --grade 初三 --exam-type 模拟一 --question-no 27 --dry-run

# 重标已有标签的题 / 指定单题 / 不送图片
python3 src/label_model_tags.py --redo
python3 src/label_model_tags.py --question-id 123 --question-id 456
python3 src/label_model_tags.py --no-images
```

- 定位方式：`--file <关键词>`（与 `import_cli --file` 同规则，不是文件路径；空格分词，所有词须出现在数学试卷 `title` 或 `source_key`；命中多份时列编号交互选择，非交互终端报错并提示改用 `--paper-id`）、`--paper-id`（`exam_papers.id` 整卷）；`--question-id` 是题目主键（`questions.id`），`--question-no` 是卷面印刷题号（可多卷同号，须配合卷子条件，不是题 id）。
- 教材/试卷过滤：`--subject`（默认数学，只支持数学）、`--year`、`--grade`、`--semester`（`first/second/上/下/上册/下册`）、`--question-no`（试卷题号）、`--exam-type`、`--district`。
- 模型解析：显式 `--model` > 后台「打标默认」模型（`llm_plan_models.is_label_default=1`，初始为 `ali-token-plan / qwen3.8-max`）> 回退 `qwen3.8-max`；先查 `llm_plans` / `llm_plan_models`（同名模型默认渠道 `is_default` > OpenAI 协议优先 > `priority` 降序），未命中回落旧 `llm_models`；两处 `api_key` 都是 AES-256-GCM 密文，脚本用 `src/api_key_crypto.py` 解密后调用。`--model-key` 是 `--model` 的旧写法，仍兼容。
- 输出：本轮快照 `output/model_tags/review.csv`、`review_sample.csv`（30 条抽检），失败题在 `failures.jsonl`。定向运行会整份覆盖 CSV，全量重跑后与库对齐。
- 数学试卷导入时 `import_cli` 会自动对本卷未打标题跑一次（`--skip-model-tags` 关闭，`--model-tag-key` 指定模型）。

### 7.1 模型套餐/渠道管理（llm_plans）

coding plan / token plan / 按量 API / 本地服务统一登记在 `llm_plans`（**一行 = 一个套餐产品**：`protocol`=openai/anthropic/custom、`base_url`、一把加密 `api_key`、`priority`）+ `llm_plan_models`（该套餐的多个模型 `model_id` + 可选别名 `model_key`）。按模型名即可找到对应接口与 key。

```bash
python3 src/llm_plans_cli.py sync                # 从 ~/.claude/settings.json*、~/.codex/config.toml（含 backup）和旧 llm_models 同步（含 /models 探测）
python3 src/llm_plans_cli.py sync --no-discover  # 不联网探测额外模型
python3 src/llm_plans_cli.py list --models       # 查看所有渠道与模型（key 打码）
python3 src/llm_plans_cli.py resolve qwen4-max   # 查看某个模型名路由到哪个渠道/协议/地址
python3 src/llm_plans_cli.py add-model --plan PLAN_KEY --model MODEL_ID [--model-key 别名]
python3 src/llm_plans_cli.py remove-model --plan PLAN_KEY --model MODEL_ID
```

- 后台管理端「模型配置」页的「打标模型套餐」块（`/api/admin/llm-plans*`）可新增/编辑/删除套餐与模型、逐模型做可用性测试，并可设为「打标默认」（`is_label_default`）或同名模型「默认渠道」（`is_default`）。套餐列表直接列出每个模型名、默认标记与最近测试状态（测试结果持久化在 `last_test_*`）；模型弹窗支持按模型名/别名搜索与按可用性筛选；`--list-models` 同样展示这些信息。
- `sync` 幂等：按 `vendor + plan_type` 归并为一家/一个套餐一行（`ali-token-plan` / `volc-coding-plan` / `deepseek-payg` / `kimi-coding-plan` / `local-llama` 等）；同一套餐本地有多份 profile/多把 key 时只保留 mtime 最新那份的 key，模型取并集；同时支持 OpenAI/Anthropic 时主协议取 OpenAI；旧版按 profile/key/协议拆出的自动导入行会被清理（`manual` 手工新增的保留）；`is_enabled` 手工停用的行不会被 sync 重新启用。
- 已知网关自动映射：阿里百炼 Token Plan / 按量、火山方舟 Coding Plan / AgentPlan、DeepSeek 官方（OpenAI + Anthropic 地址）、Kimi Code、Apicursor、本地 llama.cpp；未知 Base URL 记为 `custom`。
- 依赖：`cryptography`（已在 `requirements.txt`）；`.env` 不需要额外变量，`LLM_CONFIG_ENC_KEY` 未设置时自动用服务端同款 dev key（生产需与服务端一致）。

## 配置

| 环境变量 | 说明 | 默认值 |
|---|---|---|
| `REFINERY_INPUT_DIR` | 素材输入目录 | `tools/crawler/data` |
| `REFINERY_OUTPUT_DIR` | 结果输出根目录（md/extracted/toc/published 都在其下） | `tools/data-refinery/output` |
| `MINERU_BIN` | MinerU 可执行文件 | `mineru-open-api` |
| `MINERU_TIMEOUT` | MinerU 超时（秒） | `300` |
| `MINERU_TOKEN` | MinerU API token（由 MinerU CLI 直接读取） | - |
| `LLM_PROVIDER` | LLM 提供商（openai/kimi/qwen/glm/deepseek/gemini/local/anthropic） | `openai` |
| `LLM_MODEL` | 模型名称 | `gpt-4o` |
| `LLM_AUTH_TOKEN` | **推荐**。refinery 专属鉴权（勿用 `ANTHROPIC_*` 会被 shell 里 Claude Code 覆盖） | - |
| `LLM_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | API 密钥 fallback 链 | - |
| `LLM_BASE_URL` | 自定义 API 地址 | - |
| `LLM_TIMEOUT` | LLM 超时（秒） | `120` |
| `LLM_MAX_RETRIES` | 最大重试次数 | `3` |
| `LLM_MAX_TOKENS` | 最大输出 tokens（DeepSeek reasoner 建议 65536） | `16384` |
| `LLM_THINKING` | thinking 模式开关 | `false` |
| `LLM_ENABLE_CACHE` | provider 侧 prompt 缓存开关 | `false` |
| `DB_HOST` / `DB_PORT` | MySQL 地址 / 端口 | `localhost` / `3306` |
| `DB_USER` / `DB_PASS` | MySQL 业务用户 / 密码（db_loader 用） | `ai_k12` / - |
| `DB_NAME` | MySQL 库名 | `ai_k12` |

## 测试

```bash
pytest tests/ -q
```
