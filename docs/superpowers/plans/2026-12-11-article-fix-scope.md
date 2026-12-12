# 共享材料修正显式应用范围 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 共享材料修正只应用到用户确认的题号集合（智能默认：修错字=全部共用题、换材料=仅本题），不再按 URL 无差别连带。

**Architecture:** CLI 在 `edit_article_slot` 里加一步范围确认，选择写入现有 `material_share_with` 字段；`apply_record` 把它转成 `apply_to` 传给 `_correct_article_doc` / `_sync_extracted_article`；部分范围不写 override（override 按 key 全局命中会破坏范围控制）。worker / edit_material_cli 不传范围，语义不变。

**Tech Stack:** Python 3 / pytest；spec 见 `docs/superpowers/specs/2026-12-11-article-fix-scope-design.md`。

**执行约定（用户裁决）：** 内联执行、TDD（先红后绿）、不再逐任务找用户确认；全部完成后跑全量测试并同步文档。工作目录 `tools/data-refinery`。

---

### Task 1: published 完整 cohort 读取

**Files:**
- Modify: `src/review_content.py`（`_published_material_urls` 之后）
- Test: `tests/test_review_content.py`

- [ ] **Step 1: 失败测试**（追加到 test_review_content.py；ROOT monkeypatch 到 tmp_path）

```python
def test_published_url_cohort_returns_all_sharing_orders(tmp_path, monkeypatch):
    import review_content as rc
    monkeypatch.setattr(rc, "ROOT", tmp_path)
    rel = "语文/初中/second/2026/卷X"
    pub = tmp_path / "output" / "published" / rel / "卷X.jsonl"
    pub.parent.mkdir(parents=True)
    rows = [{"group_order": no, "material_url": url} for no, url in
            [(3, "materials/chinese/a/content.md"), (4, "materials/chinese/a/content.md"),
             (5, "materials/chinese/a/content.md"), (6, "materials/chinese/b/content.md")]]
    pub.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    issue = {"rel_path": rel, "source": "卷X", "group_order": 5}
    assert rc._published_url_cohort(issue, "materials/chinese/a/content.md") == [3, 4, 5]
    assert rc._published_url_cohort(issue, None) == []
    assert rc._published_url_cohort(issue, "materials/chinese/none/content.md") == []
```

（若文件头没有 `import json` 则补。）

- [ ] **Step 2: 跑测试确认红**：`python3 -m pytest tests/test_review_content.py::test_published_url_cohort_returns_all_sharing_orders -q` → AttributeError。

- [ ] **Step 3: 实现**（review_content.py，`_published_material_urls` 后）

```python
def _published_url_cohort(issue: dict, url: str | None) -> list[int]:
    """published 里共用同一 material_url 的**全部**题号（升序去重）。

    `_published_material_urls` 按 URL 去重只留最小题号（供指认归属）；
    范围确认需要完整名单，不能复用那个去重结果。
    """
    rel, source = issue.get("rel_path"), issue.get("source")
    if not rel or not source or not url:
        return []
    path = ROOT / "output" / "published" / rel / f"{source}.jsonl"
    if not path.exists():
        return []
    return sorted({int(r["group_order"]) for r in _read_jsonl(path)
                   if r.get("material_url") == url
                   and isinstance(r.get("group_order"), int)})
```

- [ ] **Step 4: 跑测试确认绿**。

### Task 2: `_correct_article_doc` / `_sync_extracted_article` 范围过滤

**Files:**
- Modify: `src/apply_fixes.py:462-493`（_sync_extracted_article）、`604-702`（_correct_article_doc）
- Test: `tests/test_apply_fixes.py`

- [ ] **Step 1: 失败测试**（追加；FakeCursor 的 correct-path 元组改为 7 列，末尾加 group_order。**同步修改现有两个 correct-path 用例** `test_article_fix_new_doc_key_syncs_same_paper_siblings` 与 `test_article_fix_invalidates_reverse_override_cycle` 的 `paper_question_rows` 元组为 `(qid, source, content, opts, hash, url, go)`）

```python
def test_article_fix_apply_to_limits_sibling_sync(tmp_path, monkeypatch):
    """范围外的共用题不被改挂：题3/4/5 共用旧 URL，只修题5 → 只动题5。"""
    import apply_fixes as impl
    monkeypatch.setattr(impl, "_patch_extracted", lambda rec, **kw: None)
    import chinese_material_doc
    monkeypatch.setattr(chinese_material_doc, "write_material_doc",
                        lambda body, *, dry_run, **kw: ("newkey", "materials/chinese/newkey/content.md"))
    rec = {**REC, "source": "语文-模拟二", "rel_path": "语文/模拟二",
           "group_order": 5, "content": "题干",
           "material_text": "## 另一篇文章\n正文。", "material_scope": "article",
           "material_share_with": [5]}
    cur = FakeCursor(
        paper=(17, 2), existing=5171,
        material_url="materials/chinese/oldkey/content.md",
        paper_question_rows=[
            (5169, "语文-模拟二", "题3", None, "h3", "materials/chinese/oldkey/content.md", 3),
            (5170, "语文-模拟二", "题4", None, "h4", "materials/chinese/oldkey/content.md", 4),
            (5171, "语文-模拟二", "题5", None, "h5", "materials/chinese/oldkey/content.md", 5),
        ],
    )
    A.apply_record(cur, rec, apply=True, output_dir=tmp_path)
    url_updates = [a for sql, a in cur.sql
                   if sql.startswith("UPDATE questions SET material_url=")]
    assert len(url_updates) == 1 and url_updates[0][-1] == 5171
    # 部分范围不写 override（写了会被 publish 按 key 全局命中、破坏范围）
    assert not (tmp_path / "material_doc_overrides.jsonl").exists()


def test_article_fix_full_cohort_still_writes_override(tmp_path, monkeypatch):
    """范围=全部共用题：维持原语义，写 override（含断环）。"""
    import apply_fixes as impl
    monkeypatch.setattr(impl, "_patch_extracted", lambda rec, **kw: None)
    import chinese_material_doc
    monkeypatch.setattr(chinese_material_doc, "write_material_doc",
                        lambda body, *, dry_run, **kw: ("newkey", "materials/chinese/newkey/content.md"))
    rec = {**REC, "source": "语文-模拟二", "rel_path": "语文/模拟二",
           "group_order": 5, "content": "题干",
           "material_text": "## 另一篇文章\n正文。", "material_scope": "article",
           "material_share_with": [3, 4, 5]}
    cur = FakeCursor(
        paper=(17, 2), existing=5171,
        material_url="materials/chinese/oldkey/content.md",
        paper_question_rows=[
            (5169, "语文-模拟二", "题3", None, "h3", "materials/chinese/oldkey/content.md", 3),
            (5170, "语文-模拟二", "题4", None, "h4", "materials/chinese/oldkey/content.md", 4),
            (5171, "语文-模拟二", "题5", None, "h5", "materials/chinese/oldkey/content.md", 5),
        ],
    )
    A.apply_record(cur, rec, apply=True, output_dir=tmp_path)
    url_updates = [a for sql, a in cur.sql
                   if sql.startswith("UPDATE questions SET material_url=")]
    assert len(url_updates) == 3
    assert (tmp_path / "material_doc_overrides.jsonl").exists()


def test_sync_extracted_article_respects_apply_to(tmp_path):
    import apply_fixes as impl
    rel, src = "语文/模拟二", "语文-模拟二"
    p = tmp_path / "extracted" / rel / f"{src}.jsonl"
    p.parent.mkdir(parents=True)
    rows = [{"group_order": no, "material_text": "## 旧文\n旧正文。"} for no in (3, 4, 5)]
    p.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
    rec = {"rel_path": rel, "source": src, "group_order": 5}
    impl._sync_extracted_article(rec, "## 新文\n新正文。", "## 旧文\n旧正文。",
                                 tmp_path, apply_to=[5])
    out = [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]
    assert [r["group_order"] for r in out if r["material_text"].startswith("## 新文")] == [5]
```

- [ ] **Step 2: 跑测试确认红**（apply_to 参数不存在 → TypeError）。

- [ ] **Step 3: 实现**

`_sync_extracted_article` 签名加 `apply_to: list[int] | None = None`，循环首行加：

```python
        if apply_to is not None and row.get("group_order") not in apply_to:
            continue
```

`_correct_article_doc` 签名加 `apply_to: list[int] | None = None`；`partial = False` 在 `if paper_id is not None:` 之前初始化；paper 分支查询与匹配改为：

```python
        cur.execute(
            "SELECT q.id, q.source, q.content, q.options, q.content_hash, q.material_url, "
            "pq.group_order "
            "FROM questions q JOIN paper_questions pq ON pq.question_id=q.id "
            "WHERE pq.paper_id=%s", (paper_id,))
        rows = []
        for qid, source, content, opts_json, old_hash, url, go in cur.fetchall():
            body = _read_doc_body(output_dir, url)
            if not (url == old_url or (body and same_article(body, material_text))):
                continue
            if apply_to is not None and go not in apply_to:
                partial = True      # 有共用题被排除 → 部分范围
                continue
            rows.append((qid, source, content, opts_json, old_hash, url))
```

`_sync_extracted_article(rec, material_text, old_body, output_dir)` 调用处追加 `apply_to=apply_to`。override 写入块整体包进 `if not partial:`（注释说明：override 按 old_key 全局命中不认题号，部分范围写了会让 publish 劫持未选中题；部分范围靠 extracted 同步 + replay 存活）。

- [ ] **Step 4: 跑测试确认绿**：`python3 -m pytest tests/test_apply_fixes.py -q`（含改形状后的旧用例）。

### Task 3: `apply_record` 接线 + 预览

**Files:**
- Modify: `src/apply_fixes.py:794-814`（预览）、`913-921`（article 分支）
- Test: `tests/test_apply_fixes.py`

- [ ] **Step 1: 失败测试**

```python
def test_preview_shows_apply_scope(tmp_path):
    rec = {**REC, "source": "语文-模拟二", "rel_path": "语文/模拟二",
           "group_order": 5, "content": "题干",
           "material_text": "## 文章\n正文。", "material_scope": "article",
           "material_share_with": [5, 6]}
    cur = FakeCursor(paper=(17, 2), existing=5171,
                     material_url="materials/chinese/oldkey/content.md")
    msg = A.apply_record(cur, rec, apply=False, output_dir=tmp_path)
    assert "应用范围：题5、6" in msg
```

- [ ] **Step 2: 跑测试确认红**。

- [ ] **Step 3: 实现**：`if not apply:` 之前计算一次：

```python
    apply_to = None
    if rec.get("material_share_with"):
        nums = {go}
        for g in rec["material_share_with"]:
            try:
                nums.add(int(g))
            except (TypeError, ValueError):
                continue
        apply_to = sorted(nums)
```

预览 detail 构造后追加：`if apply_to: detail += f" · 应用范围：题{'、'.join(map(str, apply_to))}"`。
article 分支 `_correct_article_doc(...)` 调用追加 `apply_to=apply_to`（`_create_article_doc` 不动，它已自带 share_with 语义）。

- [ ] **Step 4: 跑测试确认绿**。

### Task 4: CLI 范围确认（智能默认）

**Files:**
- Modify: `src/manual_fix.py:24-56`（import 列表加 `_published_url_cohort`）、`426-458`（edit_article_slot）
- Test: `tests/test_manual_fix.py`

- [ ] **Step 1: 失败测试**（沿用 `test_edit_article_slot_opens_editor_for_shared_material` 的 CardState 构造；published 写 tmp_path，`_patch_all_roots` 改 ROOT；read_prompt 用响应迭代器）

```python
def _article_scope_state(tmp_path, monkeypatch, new_body, responses):
    from review_content import Snapshot
    from review_queue import ReviewItem
    from review_records import ReviewDraft
    _patch_all_roots(monkeypatch, tmp_path)
    rel = "语文/初中/second/2026/卷X"
    pub = tmp_path / "output" / "published" / rel / "卷X.jsonl"
    pub.parent.mkdir(parents=True)
    pub.write_text("".join(json.dumps({"group_order": no,
                                       "material_url": "materials/chinese/k/content.md"},
                                      ensure_ascii=False) + "\n"
                           for no in (3, 4, 5)), encoding="utf-8")
    old = "## 文章\n" + "甲同学：四合院的核心在于合。"*8
    item = ReviewItem(source="卷X", rel_path=rel, group_order=5,
                      flags=[{"source": "卷X", "group_order": 5, "kind": "missing"}])
    snap = Snapshot(content="题干", article=old, article_url="materials/chinese/k/content.md")
    state = manual_fix.CardState(item=item, target=item.targets()[0], snap=snap,
                                 draft=ReviewDraft(snap), paper_dir=tmp_path)
    it = iter(responses)
    monkeypatch.setattr(manual_fix, "read_prompt", lambda c, prompt: next(it))
    monkeypatch.setattr(review_editor, "_file_edit", lambda text, label: (new_body, tmp_path / "m.md"))
    return state, old


def test_article_scope_defaults_to_self_when_body_replaced(tmp_path, monkeypatch):
    state, _old = _article_scope_state(tmp_path, monkeypatch,
                                       "## 另一篇\n完全不同的文章。"*6, [":e", ""])
    manual_fix.edit_article_slot(state)
    assert state.draft.patch.material.share_with == [5]


def test_article_scope_defaults_to_cohort_for_typo_fix(tmp_path, monkeypatch):
    state, old = _article_scope_state(tmp_path, monkeypatch,
                                      old.replace("核心", "中心", 1), [":e", ""])
    manual_fix.edit_article_slot(state)
    assert state.draft.patch.material.share_with == [3, 4, 5]


def test_article_scope_reselect_and_invalid_retry(tmp_path, monkeypatch):
    state, _old = _article_scope_state(tmp_path, monkeypatch,
                                       "## 另一篇\n完全不同的文章。"*6, [":e", "9", "4,5"])
    manual_fix.edit_article_slot(state)
    assert state.draft.patch.material.share_with == [4, 5]
```

- [ ] **Step 2: 跑测试确认红**（share_with 为 None / 无确认步骤）。

- [ ] **Step 3: 实现**：import 列表加 `_published_url_cohort`；`edit_article_slot` 在 `state.draft.set_article(article)` 与图片警告之后、`if not state.view.article_url and not state.view.article:` 之前插入：

```python
    cohort = _published_url_cohort(issue, state.snap.article_url)
    go = state.target.group_order
    if go in cohort and len(cohort) > 1:
        from chinese_material_doc import same_article
        default = cohort if same_article(article, state.snap.article) else [go]
        c.write(f"  此文章现由 题{'、'.join(map(str, cohort))} 共用")
        while True:
            raw = read_prompt(
                c, f"本次修正应用到 › 回车=题{'、'.join(map(str, default))}；填题号=改选（如 5,6 / 5-6）")
            if raw is None or not raw.strip():
                selection = default
                break
            nums = _parse_question_numbers(raw)
            if nums is None or not set(nums) <= set(cohort):
                c.warn(f"题号须在 {'、'.join(map(str, cohort))} 内")
                continue
            selection = sorted(set(nums) | {go})
            break
        state.draft.set_share_with(selection)
```

- [ ] **Step 4: 跑测试确认绿**：`python3 -m pytest tests/test_manual_fix.py tests/test_review_content.py -q`。

### Task 5: 全量回归 + 文档同步

- [ ] **Step 1**：`python3 -m pytest tests/ -q`。预期：除 `test_page_marker_corpus`（用户未提交解析器改动所致的既有失败）外全绿。
- [ ] **Step 2**：`docs/constraints/数据管线.md` 更新「人工只改内容、系统自动路由」条目（补范围确认语义）+ 新增「部分范围不写 override」勿动；`docs/ai-core-changelog.md` 顶部新增条目（背景=顺义事故结构性问题、改动、验证数字）。
- [ ] **Step 3**：向用户汇报（改动清单 + 测试结果 + 既有失败说明）。
