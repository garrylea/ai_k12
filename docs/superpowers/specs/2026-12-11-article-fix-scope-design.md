# 共享材料修正的显式应用范围（2026-12-11）

## 背景

顺义二模 G2⇄G3 死循环事故（见 `docs/ai-core-changelog.md` 2026-12-11 条）暴露的结构性问题：`_correct_article_doc` 的兄弟题同步按 `url == old_url`（及 `same_article` 正文相似）认亲——改一道题的共享材料会把**所有共用该 URL 的题**连带改挂，无法表达「题5/6 归 G3、题3/4 留 G2」的拆分。用户改题5 时题3/4/6 被拖走，是事故的起点。

用户裁决：方案 A「智能默认 + 确认」。教研 Web 抽屉（`PUT /api/research/materials` → `material_worker`）语义是「编辑这篇共享文档」，**保持现状不动**；本设计只改管线 CLI 侧。

## 行为规格

### CLI 交互（`manual_fix.edit_article_slot`）

共享材料槽编辑成功（`read_slot` 返回 `value`）后：

1. 从 published JSONL 取**完整 cohort**：与 `view.article_url` 相同 URL 的全部题号（现有 `_published_material_urls` 按 URL 去重只留最小题号，不能直接用；新增 `review_content._published_url_cohort(issue, url)` 返回排序题号列表）。
2. 本题有共享文章（`snap.article_url` 非空）即显示一步确认（cohort 仅本题时也问——要能拉别组题进来）：
   - 智能默认：cohort 多于本题且 `same_article(新正文, state.snap.article)` 为真（修错字/标注）→ 默认**全部 cohort**；否则默认**仅本题**。旧正文取 `state.snap.article`（`draft.set_article` 之后 `view.article` 已是新文本）。
   - cohort 多于本题时先显示一行现状：`此文章现由 题3、4、5、6 共用`。
   - 提示形如：`本次修正应用到 › 回车=题5（仅本题）；填题号=改选（本卷任意题号，如 5,6 / 5-6）`。
   - **可选集 = 本卷任意题号**（`_paper_question_rows` ∪ cohort ∪ {本题}；用户 2026-12-12 裁决：相邻组引错共享资料时，要能把组外题一起拉进来，不能限制在 cohort 内）。输入经 `_parse_question_numbers` 解析，越界 warn 重问；回车 = 接受默认。
   - 选中组外题时提示一行 `题N 现挂别的文章或无文章，将改挂本篇`（可见、不拦截）。
3. 选择写入 `draft.set_share_with(selection)`（含本题题号）→ 补题记录 `material_share_with`（现有字段/管道，复用）。
4. 无 URL（新建文章）：不走本确认，沿用 `_ask_share_with`。
5. 「序号=沿用 URL」「n=本题无材料」分支不涉及正文修改，不问。

### 写库（`apply_fixes`）

- `_correct_article_doc(..., apply_to: list[int] | None = None)`：兄弟题查询补 `pq.group_order` 列；`apply_to` 非 None 时是**显式目标集**——选中的题无论现挂哪篇文章都改挂新文档（URL/hash 两阶段更新只作用于选中题），未选中题不动。`None` = 原语义（按 URL/正文认亲全量），worker / `edit_material_cli` / 旧记录回放兼容。
- `_sync_extracted_article(..., apply_to=None)`：选中题的 extracted 行**无条件**写新正文（组外题原挂别的文章，按相似度认不出来）；未选中行保留旧正文 → publish 按正文分组自然外置成两篇文档。
- `apply_record` article 分支：`apply_to = sorted({本题 go} | set(rec["material_share_with"]))`（字段存在时），否则 None；传给上述两函数。
- **部分范围不写 override**：override 按 old_key 全局命中、不认题号，写了会让 publish 把未选中题的旧正文也劫持到新文档，范围控制在 publish 层失效。判定在 `_correct_article_doc` 内：匹配到的兄弟题（含正文相似认亲的）只要有 group_order 不在 `apply_to` 里即为部分范围，跳过 override 写入；`apply_to` 为 None 或覆盖全部匹配兄弟题时维持现有 override 行为（含断环失效）。部分范围的修正靠 extracted 同步 + 补题回放（replay）在重导后存活。
- 预览（`apply=False`）detail 行追加「应用范围：题5、6」（记录带 `material_share_with` 时）。

### 已知边界

key 不变的纯标注修改（归一化正文相同）是原地改同一份 content.md，物理上无法只改部分题——智能默认对此情形本来就给全部 cohort，不矛盾。

## 测试

- `_correct_article_doc` `apply_to` 显式目标集：只改挂选中题（含现挂别的文章的组外题），未选中题 URL/hash 不动（FakeCursor `paper_question_rows` 元组补 group_order 列，现有用例同步改形状）。
- 覆盖全部旧 cohort + 组外题 → override 照写；旧 cohort 有排除 → 不写。
- `_sync_extracted_article` 按范围同步行；组外题的别的文章正文也被替换。
- CLI 选组外题（本卷题号集校验）→ share_with 含组外题。
- `apply_record`：带 `material_share_with` 部分范围 → 不写 override；全量/无字段 → 写 override（现有断环测试不变）。
- CLI：智能默认两分支、改选、非法题号重问、cohort 仅本题不问（monkeypatch `read_prompt` 交互测试）。
- 回归：现有 apply_fixes / edit_material_cli / chinese_material_doc 测试语义不变。

## 文档同步

- `docs/constraints/数据管线.md`：更新「人工只改内容、系统自动路由」条目；新增「部分范围不写 override」勿动。
- `docs/ai-core-changelog.md`：顶部新增条目（背景/改动/验证）。
