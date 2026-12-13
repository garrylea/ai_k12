# Generic 理科纯答案导入设计

## 背景

`import_cli --answers <答案 PDF>` 的契约是把纯答案直接写回已经入库的试卷。语文策略可以独立解析参考答案区，但物理、数学、化学、道法共用的 generic 理科策略仍依赖整卷切题：纯答案文件没有题干，最终得到 0 道题，随后 answer doc 因没有题号条目而失败。

2026 海淀初三物理期末答案（paper 1502）就是该问题：

- 答案文件有 `1-15: ...`、`16-20: ...`，以及明确编号的 21–29、31–34；
- 第 30 题的编号在答案 Markdown 中缺失；
- `paper_questions` 中存在 `group_order/question_no` 1–34；
- 当前 generic 策略把一个只有答案的文件交给 `split_page_result()`，无法建立题目集合。

## 目标

- `--answers` 定位到 paper_id 后，只从数据库读取该卷题号，不读取试卷 Markdown、不拼接题干与答案。
- 本次只改 `--answers <答案 PDF>` 链路；已经是规范 answer doc 的 `.md` 输入语义不变。
- generic 理科策略直接解析纯答案文件，并把答案题号与数据库题号一一对应。
- 支持 `起始-结束: 答案串` 的区间答案格式。
- 保持现有 answer doc、按 `(paper_id, question_no)` 写库和 `answer_verified=1` 流程不变。
- 用户命令不增加参数。

## 非目标

- 不从缺失题号的答案正文中猜测题目归属。
- 不修改语文已有独立答案策略。
- 不重做试卷切题、发布或题库导入。

## 数据流

1. `import_cli._run_pdf_answers()` 沿用现有逻辑定位 paper_id。
2. 从 `paper_questions` 查询该卷去重后的 `question_no`，按 `group_order, questions.sub_no, question_no` 排序。
3. 答案 PDF 继续复用或转换为 Markdown。
4. `answer_extract_cli` 接收内部题号清单，调用 generic 的纯答案解析入口。
5. 纯答案解析入口定位参考答案区，直接用题号清单解析答案块。
6. 解析结果渲染为现有 answer doc，再由 `answer_importer_cli --doc --paper-id --apply --yes` 写库。

数据库中 `question_no` 是 answer importer 的写库定位键，并按 `COALESCE(group_order, ...)` 维护为卷面题号。paper 1502 当前 34 行的 `question_no` 与 `group_order` 均为 1–34 且完全一致；本次实现以去重后的 `question_no` 与答案题号对应。

## 解析规则

### 单题号块

继续使用现有 `answer_region.parse_answer_region()`：

- `21. ...`
- `22. ...`
- 多行解答继续归属当前题；
- 空答案和不存在的题号生成 issue，不猜。

### 区间答案

新增共享块解析：

- 识别 `1-15: A B D ...`、`16-20: AD CD BCD AC BD`；
- 优先按空白分隔多选答案；没有空白时，在答案数恰好等于区间长度时按单字母展开；
- 声明长度与实际答案数不一致时整段不写，并记录 `grouped_answer_count_mismatch`；
- 区间外的题号不写入，防止答案文件把题号扩到目标试卷之外；
- 已分配题号遵循现有“首套非空答案优先”。

### 缺号

纯答案内容中明确存在的题号才可写入。海淀答案在 29 与 31 之间没有 `30.`，且没有足够结构证据确认第 30 题正文起点。为防止把第 30 题尾段写进第 29 题：

- 已知题号之间存在单个缺失题号、且没有该题号标记时，当前编号块判为边界不确定；
- 当前块不写入，并记录 `answer_number_gap_ambiguous` 与第 30 题 `answer_missing`；
- 后续有明确 `31.` 的块继续正常解析；
- 不新建第 30 题答案条目，也不根据相邻题号猜测第 30 题正文起点。

## 组件

- `import_cli.py`：读取目标卷题号，并把内部题号清单传给答案提取。
- `answer_extract_cli.py`：支持内部题号清单；有清单时走纯答案解析。
- `subject_strategies/generic.py`：新增按外部题号集合解析答案区的入口。
- `answer_blocks.py` / `answer_region.py`：增加区间答案块识别与展开。
- 现有 `answer_importer_cli.py`：不改写库语义。

## 错误处理

- 目标卷没有任何题号：停止，不写库。
- 答案区不存在：记录“未找到答案区”并返回失败。
- 区间答案长度不匹配：整段不展开，记录确定性 issue。
- 部分题号没有答案：保留缺口并记录 issue，其他题仍可导入。
- 编号块中间缺少已知题号且无法确定边界：跳过该块并记录 issue，不让相邻题号互相污染。
- 数据库查询失败：停止，不调用 MinerU，不产生部分写入。

## 测试

- 区间单选答案按逐号展开；
- 区间多选答案保留 `AD`、`BCD`；
- 区间长度不匹配时不写并报 issue；
- 无题干的纯物理答案可用数据库题号集合解析；
- `import_cli --answers` 自动传入 paper 1502 的题号，用户命令不变；
- 现有语文答案、英语区间答案和 generic 整卷答案解析测试保持通过；
- 用海淀答案 Markdown 验证第 1–28、31–34 题可解析；29/30 跨号块明确保留 issue，不走猜测。
