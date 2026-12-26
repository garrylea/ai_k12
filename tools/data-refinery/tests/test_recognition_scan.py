"""recognition_scan：缺号 / 顿号题号 / 修复删内容 / 噪声题 的判定。"""

import json
from pathlib import Path

import recognition_scan as R


def _md(tmp_path, text):
    p = tmp_path / "卷A.md"
    p.write_text(text, encoding="utf-8")
    return p


def _rows(*specs):
    """specs: (group_order, content)"""
    return [{"group_order": no, "content": c, "type": "choice"} for no, c in specs]


def test_no_issues_when_numbers_are_contiguous(tmp_path):
    md = _md(tmp_path, "1. 甲\n2. 乙\n")
    rows = _rows((1, "甲"), (2, "乙"))
    assert R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, []) == []


def test_missing_question_points_at_previous_when_it_is_too_long(tmp_path):
    md = _md(tmp_path, "1. 甲\n\n3. 丙\n")
    # 多给几道短题，中位数才会被压下来，200 字那道才算"异常长"
    rows = _rows((1, "甲" * 200), (3, "丙"), (4, "丁"), (5, "戊"), (6, "己"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    missing = [i for i in issues if i["kind"] == "missing"]
    assert len(missing) == 1
    assert missing[0]["group_order"] == 2
    assert missing[0]["suspect_group_order"] == 1
    assert any("prev_len" in r for r in missing[0]["reasons"])


def test_missing_question_flags_absent_stem_in_markdown(tmp_path):
    md = _md(tmp_path, "1. 甲\n\n3. 丙\n")
    rows = _rows((1, "甲"), (3, "丙"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert "md_has_no_such_stem" in issues[0]["reasons"]


def test_punct_separator_stem_is_reported(tmp_path):
    """md 里写成「18、」，切题器不认 —— 要单独报出来。"""
    md = _md(tmp_path, "17. 甲\n18、乙题\n19. 丙\n")
    rows = _rows((17, "甲"), (19, "丙"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    punct = [i for i in issues if i["kind"] == "punct_stem"]
    assert len(punct) == 1
    assert punct[0]["group_order"] == 18


def test_repair_truncated_keeps_original_text(tmp_path):
    md = _md(tmp_path, "1. 甲\n")
    rows = _rows((1, "甲"))
    labeling = [{"source": "卷A", "group_order": 1,
                 "original_content": "原" * 100,
                 "regenerated": {"content": "缩" * 20}}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, labeling)

    rep = [i for i in issues if i["kind"] == "repair_truncated"]
    assert len(rep) == 1
    assert rep[0]["excerpt"].startswith("原")
    assert "repair_shrank_100_to_20" in rep[0]["reasons"]


def test_junk_question_detected_for_signature_line(tmp_path):
    md = _md(tmp_path, "1. 命题人：李岩\n")
    rows = _rows((1, "命题人: 李岩 覃凌 审核人：许建荣"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    junk = [i for i in issues if i["kind"] == "junk_question"]
    assert len(junk) == 1 and junk[0]["group_order"] == 1


def test_issue_carries_pdf_and_md_paths(tmp_path):
    md = _md(tmp_path, "1. 甲\n\n3. 丙\n")
    rows = _rows((1, "甲"), (3, "丙"))
    pdf = tmp_path / "卷A.pdf"
    pdf.write_bytes(b"%PDF")
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, pdf, [])

    assert issues[0]["pdf"] == str(pdf)
    assert issues[0]["md"] == str(md)
    assert issues[0]["status"] == "pending"


# ---------- 已标记问题的复核（补题被作废/没写库时要重新打开） ----------

def _rec(status, go=28, source="物理-卷A-试卷", kind="missing"):
    return {"source": source, "group_order": go, "kind": kind, "status": status}


def _fix(tmp_path, pairs: dict[int, bool], source="物理-卷A-试卷"):
    d = tmp_path / "fixes"
    d.mkdir(exist_ok=True)
    lines = [{"source": source, "group_order": go, "applied": bool(ap)}
             for go, ap in pairs.items()]
    (d / f"{source}.jsonl").write_text(
        "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in lines), encoding="utf-8")
    return d


def test_reopen_when_fix_file_was_discarded(tmp_path):
    """resolved 但补题文件已作废（如被移进 _discarded）→ 退回待处理。"""
    recs = [_rec("resolved")]
    kept = [{"source": "物理-卷A-试卷", "group_order": 28, "kind": "missing"}]

    reopened = R.reopen_unbacked(recs, kept, fixes_dir=tmp_path / "fixes")

    assert reopened == 1
    assert recs[0]["status"] == "pending"
    assert "作废" in recs[0]["note"]


def test_resolved_stays_when_fix_applied(tmp_path):
    fixes = _fix(tmp_path, {28: True})
    recs = [_rec("resolved")]
    kept = [{"source": "物理-卷A-试卷", "group_order": 28, "kind": "missing"}]

    assert R.reopen_unbacked(recs, kept, fixes_dir=fixes) == 0
    assert recs[0]["status"] == "resolved"


def test_recorded_stays_until_applied(tmp_path):
    """已补录但没写库：仍算「有救」，不重复打扰；写库后才转 resolved。"""
    fixes = _fix(tmp_path, {28: False})
    recs = [_rec("recorded")]
    kept = [{"source": "物理-卷A-试卷", "group_order": 28, "kind": "missing"}]

    assert R.reopen_unbacked(recs, kept, fixes_dir=fixes) == 0
    assert recs[0]["status"] == "recorded"


def test_recorded_reopens_when_fix_file_gone(tmp_path):
    recs = [_rec("recorded")]
    kept = [{"source": "物理-卷A-试卷", "group_order": 28, "kind": "missing"}]

    assert R.reopen_unbacked(recs, kept, fixes_dir=tmp_path / "nope") == 1
    assert recs[0]["status"] == "pending"


def test_discarded_dir_is_not_counted(tmp_path):
    """`_discarded/` 里的作废记录不能当作已补。"""
    d = tmp_path / "fixes" / "_discarded"
    d.mkdir(parents=True)
    (d / "物理-卷A-试卷-1330.jsonl").write_text(
        json.dumps({"source": "物理-卷A-试卷", "group_order": 28, "applied": True}) + "\n",
        encoding="utf-8")
    recs = [_rec("resolved")]
    kept = [{"source": "物理-卷A-试卷", "group_order": 28, "kind": "missing"}]

    assert R.reopen_unbacked(recs, kept, fixes_dir=tmp_path / "fixes") == 1


def test_fixed_numbers_reads_applied_flag(tmp_path):
    fixes = _fix(tmp_path, {7: True, 16: False})
    assert R.fixed_numbers("物理-卷A-试卷", fixes) == {
        (7, 0): True,
        (16, 0): False,
    }
    assert R.fixed_numbers("不存在的卷", fixes) == {}


# ---------- 内容层：不完整 / 前后题合并（2026-11-01）----------

def _kinds(issues):
    return {i["kind"] for i in issues}


def test_incomplete_content_when_subq_starts_at_2(tmp_path):
    """小问从 (2) 起 = 丢了 (1)，题号再对也要报。"""
    md = _md(tmp_path, "27. 重力势能\n")
    rows = _rows((27, "为探究重力势能的大小与什么因素有关……\n(2) 则 $E_A$ ____ $E_C$。"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    inc = [i for i in issues if i["kind"] == "incomplete_content"]
    assert len(inc) == 1
    assert inc[0]["group_order"] == 27
    assert "subq_starts_at_2" in inc[0]["reasons"]
    assert inc[0]["content_sig"], "要带内容指纹，供「确认无问题」后判定是否失效"


def test_incomplete_content_reports_llm_flag(tmp_path):
    md = _md(tmp_path, "5. 甲\n")
    rows = [{"group_order": 5, "content": "甲", "type": "choice", "needs_review": True}]
    labeling = [{"source": "卷A", "group_order": 5, "issues": ["题干缺填空横线"]}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, labeling)

    inc = [i for i in issues if i["kind"] == "incomplete_content"]
    assert inc and "llm_marked_incomplete" in inc[0]["reasons"]
    assert "题干缺填空横线" in inc[0]["reasons"], "LLM 的原话要带出来，人工才好判"


def test_content_check_still_runs_after_fix(tmp_path):
    """补过的题也要继续查内容：补坏了（题干仍空/小问仍缺）必须还能检出来。

    2026-11-01 人大附题2：补完题干还是空串，就因为「按 applied 跳过内容检查」
    扫不出来，也没人再被问一次。
    """
    fixes = tmp_path / "fixes"
    fixes.mkdir()
    (fixes / "卷A.jsonl").write_text(
        json.dumps({"group_order": 27, "applied": True}) + "\n", encoding="utf-8")
    md = _md(tmp_path, "27. 重力势能\n")
    rows = _rows((27, "……\n(2) 则 ____ 。"))

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [], fixes_dir=fixes)
    assert len([i for i in issues if i["kind"] == "incomplete_content"]) == 1


def test_fixed_content_no_longer_reported(tmp_path):
    """补好了（正文完整）就自然不再报，不需要靠 applied 去压。"""
    md = _md(tmp_path, "27. 重力势能\n")
    rows = _rows((27, "为探究重力势能…\n(1) 与质量有关。\n(2) 则 $E_A$ > $E_C$。"))

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "incomplete_content"] == []


def test_merged_content_when_body_contains_next_stem(tmp_path):
    """17 题正文里出现「18、结合表中数据」= 18 题被吞进 17 题。"""
    md = _md(tmp_path, "17. 关于电阻、电流和电压\n18. 结合表中数据\n")
    rows = _rows((17, "关于电阻、电流和电压，下列说法正确的是 18、结合表中数据，下列说法正确的是"),
                 (18, "结合表中数据，下列说法正确的是"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    merged = [i for i in issues if i["kind"] == "merged_content"]
    assert len(merged) == 1
    assert merged[0]["group_order"] == 17
    assert merged[0]["suspect_group_order"] == 18
    assert "body_contains_stem_18" in merged[0]["reasons"]


def test_merged_content_when_body_belongs_to_other_number(tmp_path):
    """25 号装的是 23 号的正文：按正文在 md 里的归属反查。"""
    md = _md(tmp_path, "23. 在物理课上小碧和小乐利用西红柿自制了水果电池\n"
                       "24. 小红在探究影响导体电阻大小的因素\n"
                       "25. 小明在用伏安法测量电阻\n")
    rows = _rows((24, "小红在探究影响导体电阻大小的因素时实验收集的部分数据如下表所示"),
                 (25, "在物理课上小碧和小乐利用西红柿自制了水果电池她们将铜片插入"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    merged = [i for i in issues if i["kind"] == "merged_content"]
    assert [i["group_order"] for i in merged] == [25]
    assert "body_belongs_to_stem_23" in merged[0]["reasons"]


def test_same_opening_under_two_numbers_is_not_reported(tmp_path):
    """两题开头相同但各自挂在正确题号下（如「如图所示, 电源两端电压 U 保持不变」）→ 不报。"""
    md = _md(tmp_path, "32. 如图所示电源两端电压U保持不变电阻\n"
                       "33. 如图所示电源两端电压U保持不变电阻\n")
    rows = _rows((32, "如图所示, 电源两端电压 U 保持不变, 电阻 R1 为 6 欧"),
                 (33, "如图所示, 电源两端电压 U 保持不变, 电阻 R0 阻值为 20 欧"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "merged_content"] == []


def test_renumbered_compilation_uses_original_no_for_body_owner(tmp_path):
    """汇编重编号后：第 1 题正文属于原第 8 题，不能报「装错内容」。"""
    md = _md(tmp_path, "8. 抛物线对称轴是直线\n16. 二次函数顶点在第一象限\n")
    rows = [
        {"group_order": 1, "original_no": 8, "content": "抛物线对称轴是直线x=-1", "type": "choice"},
        {"group_order": 2, "original_no": 16, "content": "二次函数顶点在第一象限", "type": "choice"},
    ]
    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "merged_content"] == []


def test_number_like_quantity_is_not_treated_as_stem(tmp_path):
    """「盐水 1、盐水 2」不能被当成题号 1 的合并线索。"""
    md = _md(tmp_path, "1. 在国际单位制中电流的单位是\n")
    rows = _rows((19, "取质量相同的盐水 1、盐水 2 和纯水进行加热, 收集数据"))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "merged_content"] == []


def test_reopen_unbacked_keeps_no_change_verdict(tmp_path):
    """人工确认无问题的条目没有补题记录，不能被 reopen_unbacked 退回待处理。"""
    rec = {"source": "卷A", "group_order": 27, "kind": "incomplete_content",
           "status": "resolved", "verdict": "no_change"}
    kept = [{"source": "卷A", "group_order": 27, "kind": "incomplete_content"}]
    assert R.reopen_unbacked([rec], kept, fixes_dir=tmp_path / "fixes") == 0


def test_reopen_changed_when_content_changes(tmp_path):
    """正文变了 → 之前的「确认无问题」作废，退回待确认。"""
    rec = {"source": "卷A", "group_order": 27, "kind": "incomplete_content",
           "status": "resolved", "verdict": "no_change", "content_sig": "old"}
    fresh = [{"source": "卷A", "group_order": 27, "kind": "incomplete_content",
              "content_sig": "new"}]

    assert R.reopen_changed([rec], fresh) == 1
    assert rec["status"] == "pending" and "verdict" not in rec
    assert "内容已变化" in rec["note"]


def test_reopen_changed_keeps_verdict_when_content_same():
    rec = {"source": "卷A", "group_order": 27, "kind": "incomplete_content",
           "status": "resolved", "verdict": "no_change", "content_sig": "same"}
    fresh = [{"source": "卷A", "group_order": 27, "kind": "incomplete_content",
              "content_sig": "same"}]
    assert R.reopen_changed([rec], fresh) == 0
    assert rec["status"] == "resolved"


def test_llm_flag_not_reported_for_still_exempt_subjects(tmp_path):
    """道法/历史/地理/生物这类「原文缺失可接受」的学科，仍不把 is_complete=false 报成缺陷。"""
    md = _md(tmp_path, "4. 甲\n")
    rows = [{"group_order": 4, "content": "甲", "type": "choice", "needs_review": True}]
    labeling = [{"source": "卷A", "group_order": 4, "issues": ["材料缺失，无法确定指代"]}]
    issues = R.scan_paper("卷A", Path("道法/x/卷A"), md, rows, None, labeling)
    assert [i for i in issues if i["kind"] == "incomplete_content"] == []


def test_llm_flag_reported_for_chinese(tmp_path):
    """语文的原文缺失型缺陷也要进人工队列（2026-11-19）。

    回归：八中 2026 期中题 7/21 的画线句在 PDF→md 时丢失，LLM 如实标 needs_review，
    但旧扫描把语文整个豁免，题被静默藏起来（26 题只剩 24），没人收到通知。
    """
    md = _md(tmp_path, "4. 甲\n")
    rows = [{"group_order": 4, "content": "甲", "type": "choice", "needs_review": True}]
    labeling = [{"source": "卷A", "group_order": 4, "issues": ["画线句丢失，无法确定指代"]}]
    issues = R.scan_paper("卷A", Path("语文/x/卷A"), md, rows, None, labeling)
    inc = [i for i in issues if i["kind"] == "incomplete_content"]
    assert inc and "llm_marked_incomplete" in inc[0]["reasons"]
    assert "画线句丢失，无法确定指代" in inc[0]["reasons"]


def test_empty_stem_is_reported(tmp_path):
    """题干为空（正文没有有效文字）：典型是图片/题干整段被拆进了选项。"""
    md = _md(tmp_path, "2. 图1所示的物品中，通常情况下属于导体的是\n")
    rows = _rows((2, ""))
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    inc = [i for i in issues if i["kind"] == "incomplete_content"]
    assert len(inc) == 1 and inc[0]["group_order"] == 2
    assert "empty_stem" in inc[0]["reasons"]


def test_empty_stem_not_reported_when_body_has_text(tmp_path):
    md = _md(tmp_path, "2. 甲\n")
    rows = _rows((2, "![](images/a.jpg)\n图1"))
    assert [i for i in R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
            if i["kind"] == "incomplete_content"] == []


def test_reopen_when_fix_applied_but_number_still_absent(tmp_path):
    """补题记录说已入库、清单也标 resolved，但这次切题产物里仍缺该题号 → 必须重新打开。"""
    fixes = tmp_path / "fixes"
    fixes.mkdir()
    (fixes / "卷A.jsonl").write_text(
        json.dumps({"group_order": 16, "applied": True}) + "\n", encoding="utf-8")
    rec = {"source": "卷A", "group_order": 16, "kind": "missing", "status": "resolved"}
    kept = [{"source": "卷A", "group_order": 16, "kind": "missing"}]

    assert R.reopen_unbacked([rec], kept, fixes_dir=fixes, present={"卷A": {1, 2}}) == 1
    assert rec["status"] == "pending" and "被后续导入冲掉" in rec["note"]


def test_no_reopen_when_fixed_number_present(tmp_path):
    fixes = tmp_path / "fixes"
    fixes.mkdir()
    (fixes / "卷A.jsonl").write_text(
        json.dumps({"group_order": 16, "applied": True}) + "\n", encoding="utf-8")
    rec = {"source": "卷A", "group_order": 16, "kind": "missing", "status": "resolved"}
    kept = [{"source": "卷A", "group_order": 16, "kind": "missing"}]

    assert R.reopen_unbacked([rec], kept, fixes_dir=fixes, present={"卷A": {16, 17}}) == 0


# ---------- 题型与同大题不一致（选择题丢选项 → 变简答题）----------

def _group_rows(n, group="一", type_="choice"):
    return [{"group_order": i, "content": f"第{i}题的题干", "type": type_, "group_id": group}
            for i in range(1, n + 1)]


def test_type_mismatch_inside_choice_group(tmp_path):
    """单项选择 10 题里只有第 9 题是 short_answer → 报它（选项很可能丢了）。"""
    md = _md(tmp_path, "9. 甲\n")
    rows = _group_rows(10)
    rows[8]["type"] = "short_answer"

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    tm = [i for i in issues if i["kind"] == "type_mismatch"]
    assert [i["group_order"] for i in tm] == [9]
    assert "type_outlier_choice_9of10" in tm[0]["reasons"]
    assert tm[0]["group_id"] == "一" and tm[0]["dominant_type"] == "choice"


def test_type_mismatch_skips_mixed_group(tmp_path):
    """实验题大题本来就混排（一半选择一半简答）→ 不报。"""
    md = _md(tmp_path, "1. 甲\n")
    rows = _group_rows(10)
    for r in rows[5:]:
        r["type"] = "short_answer"

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "type_mismatch"] == []


def test_type_mismatch_skips_short_answer_dominant_group(tmp_path):
    """简答题为主的大题里偶尔一道 calculation/proof 是正常差异，不报。"""
    md = _md(tmp_path, "1. 甲\n")
    rows = _group_rows(10)
    for r in rows:
        r["type"] = "short_answer"
    rows[2]["type"] = "calculation"

    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "type_mismatch"] == []


def test_type_mismatch_skips_small_group(tmp_path):
    """大题只有 4 题，样本太小，不判。"""
    md = _md(tmp_path, "1. 甲\n")
    rows = _group_rows(4)
    rows[0]["type"] = "short_answer"

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "type_mismatch"] == []


def test_type_mismatch_ignores_rows_without_group(tmp_path):
    md = _md(tmp_path, "1. 甲\n")
    rows = _group_rows(6)
    rows[0]["group_id"] = None
    rows[0]["type"] = "short_answer"

    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i["kind"] == "type_mismatch"] == []


def test_label_failed_fallback_is_reported(tmp_path):
    """LLM 标注失败的题用 _fallback_label 兜底（type 按选项判、difficulty=2、KP 空），
    needs_review=False 所以 ⑤ 的 flagged_needs_review 不会命中——必须单独报出来，
    否则用户不知道哪题 metadata 是兜底的（2026-11-03 用户反馈）。"""
    md = _md(tmp_path, "1. 甲\n2. 乙\n")
    rows = _rows((1, "甲"), (2, "乙"))
    labeling = [{"source": "卷A", "group_order": 2,
                 "type": "label_failed_fallback",
                 "issues": ["LLM 标注失败，已用确定性兜底（题型按选项判定、难度 2）"]}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, labeling)

    failed = [i for i in issues if i["kind"] == "label_failed"]
    assert len(failed) == 1
    assert failed[0]["group_order"] == 2
    assert failed[0]["reasons"]


def test_excerpt_includes_material_text(tmp_path):
    """人工复核看到的 excerpt 要含材料：题干只有小问、图/表在 material_text 里时，
    只贴 content 会让人误以为题缺内容（2026-11-03 题18）。"""
    md = _md(tmp_path, "1. 观察图乙\n")
    rows = [{"group_order": 1, "content": "(2)由图乙可知水温变化",
             "type": "short_answer", "needs_review": False,
             "material_text": "如图甲所示\n![](images/a.jpg)\n<table>…</table>"}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])

    inc = [i for i in issues if i["kind"] == "incomplete_content"]
    assert inc, "小问从(2)起应报 incomplete_content"
    assert "[材料]" in inc[0]["excerpt"]
    assert "a.jpg" in inc[0]["excerpt"]


def test_empty_stem_not_reported_when_material_has_text(tmp_path):
    """题干为空但材料有正文 → 不算空题干（材料承载了整题）。"""
    md = _md(tmp_path, "1. 题干\n")
    rows = [{"group_order": 1, "content": "", "type": "short_answer",
             "needs_review": False, "material_text": "如图甲所示，求电流大小。"}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert not any("empty_stem" in i["reasons"] for i in issues)


def test_llm_only_reasons_helper():
    assert R._is_llm_only_reasons(["llm_marked_incomplete", "LLM 说缺图"])
    assert R._is_llm_only_reasons(["flagged_needs_review"])
    assert not R._is_llm_only_reasons(["empty_stem"])
    assert not R._is_llm_only_reasons(["llm_marked_incomplete", "subq_starts_at_2"])
    assert not R._is_llm_only_reasons([])


def test_auto_close_stale_llm_only_record():
    """重抽后 needs_review=False、本次不再检出 → 纯 LLM 标记的旧记录自动收口。"""
    records = [{"source": "卷A", "group_order": 18, "kind": "incomplete_content",
                "status": "pending", "reasons": ["llm_marked_incomplete", "缺图乙"]}]
    closed = R._auto_close_stale(records, current=set(), scanned={"卷A"})
    assert closed == 1
    assert records[0]["status"] == "resolved"
    assert records[0]["auto_closed"] is True


def test_auto_close_keeps_record_with_deterministic_reason():
    """仍含确定性判据（空题干）→ 真问题，不收口。"""
    records = [{"source": "卷A", "group_order": 5, "kind": "incomplete_content",
                "status": "pending", "reasons": ["empty_stem"]}]
    assert R._auto_close_stale(records, current=set(), scanned={"卷A"}) == 0
    assert records[0]["status"] == "pending"


def test_auto_closed_record_not_reopened_by_unbacked():
    """自动收口的记录不应被 reopen_unbacked 重新打开（它不是靠补题解决的）。"""
    records = [{"source": "卷A", "group_order": 18, "kind": "incomplete_content",
                "status": "resolved", "auto_closed": True,
                "reasons": ["llm_marked_incomplete"]}]
    issues = [{"source": "卷A", "group_order": 18, "kind": "incomplete_content"}]
    assert R.reopen_unbacked(records, issues) == 0
    assert records[0]["status"] == "resolved"


def test_auto_close_stale_label_failed():
    """重抽后标注成功、本次不再检出 label_failed → 旧记录自动收口。"""
    records = [{"source": "卷A", "group_order": 21, "kind": "label_failed",
                "status": "pending",
                "reasons": ["LLM 标注失败，已用确定性兜底"]}]
    closed = R._auto_close_stale(records, current=set(), scanned={"卷A"})
    assert closed == 1
    assert records[0]["status"] == "resolved"
    assert records[0]["auto_closed"] is True


def test_auto_close_stale_missing_record_when_question_is_present():
    """重抽后缺失题号已出现 → 旧的 missing 记录自动收口。"""
    records = [{"source": "卷A", "group_order": 15, "kind": "missing",
                "status": "pending", "reasons": ["missing_stem"]}]
    closed = R._auto_close_stale(
        records, current=set(), scanned={"卷A"}, present={"卷A": {15}},
    )
    assert closed == 1
    assert records[0]["status"] == "resolved"
    assert records[0]["auto_closed"] is True


def test_auto_close_stale_record_when_question_number_is_gone():
    """重抽后题号整个消失（如 54→28 题后残留的 29/42）：带确定性判据也收口。"""
    records = [
        {"source": "卷A", "group_order": 42, "kind": "incomplete_content",
         "status": "pending", "reasons": ["flagged_needs_review", "options_0of3"]},
        {"source": "卷A", "group_order": 5, "kind": "missing",
         "status": "pending", "reasons": ["missing_stem"]},
    ]
    closed = R._auto_close_stale(
        records, current=set(), scanned={"卷A"}, present={"卷A": {1, 2, 3}},
    )
    assert closed == 1
    assert records[0]["status"] == "resolved"
    assert records[0]["auto_closed"] is True
    # missing 记录本身就是「题号不在」，不能因为不在 present 就关掉
    assert records[1]["status"] == "pending"


# ⑧/⑨ 选项缺失、答案缺失（2026-11-17）


def test_choice_with_missing_options_is_recorded(tmp_path):
    """选择题只有 3 个选项 = 题不完整（MinerU 丢选项，脚本找不回）。"""
    md = _md(tmp_path, "1. 甲\n")
    rows = [{"group_order": 1, "content": "甲", "type": "choice",
             "options": [{"label": "A", "text": "1"},
                         {"label": "B", "text": "2"},
                         {"label": "C", "text": "3"}]}]
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    got = [i for i in issues if i["kind"] == "options_incomplete"]
    assert len(got) == 1
    assert got[0]["group_order"] == 1
    assert got[0]["reasons"] == ["options_3of4"]


def test_chinese_three_options_is_legal(tmp_path):
    md = _md(tmp_path, "1. 甲\n")
    rows = [{"group_order": 1, "content": "甲", "type": "choice",
             "options": [{"label": "A", "text": "1"},
                         {"label": "B", "text": "2"},
                         {"label": "C", "text": "3"}]}]
    issues = R.scan_paper("卷A", Path("语文/x/卷A"), md, rows, None, [])
    assert not [i for i in issues if i["kind"] == "options_incomplete"]


def test_answer_missing_uses_db_and_only_when_md_has_answers(tmp_path):
    rows = [{"group_order": 1, "content": "甲", "type": "fill_blank", "options": None}]

    md = _md(tmp_path, "1. 甲\n\n# 数学答案\n\n1. D\n")
    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md, rows, None, [],
                          db_answers={1: ""})
    assert [i["kind"] for i in issues if i["kind"] == "answer_missing"] == ["answer_missing"]

    # 题库里有答案 → 不报
    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md, rows, None, [],
                          db_answers={1: "D"})
    assert not [i for i in issues if i["kind"] == "answer_missing"]

    # md 里没有答案区（答案靠第 6 步回填）→ 即使空也不报
    md2 = _md(tmp_path, "1. 甲\n")
    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md2, rows, None, [],
                          db_answers={1: ""})
    assert not [i for i in issues if i["kind"] == "answer_missing"]


def test_answer_missing_closes_when_rescan_has_no_issues(tmp_path, monkeypatch):
    """答案补齐后本次检出 0 条，也仍要收口该卷旧的 answer_missing。"""
    extracted = tmp_path / "output" / "extracted" / "数学" / "x" / "卷A.jsonl"
    extracted.parent.mkdir(parents=True)
    extracted.write_text(
        json.dumps({
            "group_order": 1,
            "content": "甲",
            "type": "fill_blank",
            "options": None,
        }, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    md = tmp_path / "output" / "md" / "数学" / "x" / "卷A.md"
    md.parent.mkdir(parents=True)
    md.write_text("1. 甲\n\n# 数学答案\n\n1. D\n", encoding="utf-8")
    issues_file = tmp_path / "output" / "recognition_issues.jsonl"
    issues_file.write_text(
        json.dumps({
            "source": "卷A",
            "group_order": 1,
            "kind": "answer_missing",
            "status": "pending",
            "reasons": ["answer_empty"],
        }, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )

    monkeypatch.setattr(R, "ROOT", tmp_path)
    monkeypatch.setattr(R, "ISSUES_FILE", issues_file)
    monkeypatch.setattr(
        R, "_load_db_answers",
        lambda _keys: {"数学/x/卷A": {1: "D"}},
    )

    assert R.run("数学", "卷A") == []

    records = R._read_jsonl(issues_file)
    assert records[0]["status"] == "resolved"
    assert records[0]["auto_closed"] is True


class TestRedoPrune:
    """--redo 重做卷时，先清掉旧 issue 快照，避免栅格化后已修好的题还挂着旧误报。"""

    def test_prune_only_rescanned_source(self):
        records = [
            {"source": "卷A", "group_order": 3, "kind": "incomplete_content"},
            {"source": "卷A", "group_order": 16, "kind": "missing"},
            {"source": "卷B", "group_order": 5, "kind": "incomplete_content"},
        ]
        # jobs: (jsonl_path, rel_dir, source) —— 本次只重扫卷A
        jobs = [("数学/x/卷A.jsonl", Path("数学/x"), "卷A")]
        kept, n = R._prune_records_for_redo(records, jobs)
        assert n == 2
        assert kept == [records[2]]  # 卷B 不动

    def test_prune_all_when_all_rescanned(self):
        records = [
            {"source": "卷A", "group_order": 3, "kind": "incomplete_content"},
            {"source": "卷B", "group_order": 5, "kind": "incomplete_content"},
        ]
        jobs = [
            ("数学/x/卷A.jsonl", Path("数学/x"), "卷A"),
            ("数学/x/卷B.jsonl", Path("数学/x"), "卷B"),
        ]
        kept, n = R._prune_records_for_redo(records, jobs)
        assert n == 2 and kept == []

    def test_no_prune_when_no_jobs(self):
        records = [{"source": "卷A", "group_order": 3, "kind": "incomplete_content"}]
        kept, n = R._prune_records_for_redo(records, [])
        assert n == 0 and kept == records


def test_issue_carries_sub_no(tmp_path):
    md = _md(tmp_path, "26. 甲\n")
    rows = [
        {"group_order": 26, "sub_no": 1, "content": "命题人：张三", "type": "short_answer"},
        {"group_order": 26, "sub_no": 2, "content": "命题人：李四", "type": "short_answer"},
    ]
    issues = R.scan_paper("卷A", Path("道法/x/卷A"), md, rows, None, [])
    assert {i["sub_no"] for i in issues if i["kind"] == "junk_question"} == {1, 2}


def test_subquestion_row_does_not_report_starts_at_2(tmp_path):
    """道法拆出的 26(2) 只有 (2)，不能报「小问从 (2) 起」。"""
    md = _md(tmp_path, "26. 甲\n")
    rows = [{"group_order": 26, "sub_no": 2, "content": "(2) 结合材料，谈谈你的认识。",
             "type": "short_answer"}]
    issues = R.scan_paper("卷A", Path("道法/x/卷A"), md, rows, None, [])
    assert not [i for i in issues if "subq_starts_at_2" in (i.get("reasons") or [])]


def test_stem_chain_issue_becomes_traceable_recognition_issue(tmp_path):
    md = _md(tmp_path, "26. 弱候选\n")
    row = {
        "source": "卷A",
        "code": "stem_chain_gap",
        "severity": "error",
        "message": "题号链在 25→26 断开",
        "line_no": 1,
        "excerpt": "26. 弱候选",
        "question_no": 26,
        "candidate_ids": ["L0-Main-26"],
    }
    issue = R.stem_issue_to_recognition(row, md, None)
    assert issue["source"] == "卷A"
    assert issue["group_order"] == 26
    assert issue["kind"] == "stem_chain_gap"
    assert issue["line_no"] == 1
    assert issue["candidate_ids"] == ["L0-Main-26"]
    assert issue["md"] == str(md)
    assert issue["status"] == "pending"


def test_stem_chain_info_resolved_is_not_sent_to_manual_queue(tmp_path):
    md = _md(tmp_path, "1. 甲\n")
    row = {
        "source": "卷A",
        "code": "stem_chain_llm_resolved",
        "severity": "info",
        "line_no": 1,
        "question_no": 1,
    }
    assert R.stem_issue_to_recognition(row, md, None) is None


def test_suspect_missing_creates_related_merged_issue(tmp_path):
    md = _md(tmp_path, "13. 甲题 14. 乙题\n15. 丙题\n")
    rows = _rows(
        (13, "甲题 14. 乙题"),
        (15, "丙题"),
        (16, "丁题"),
        (17, "戊题"),
    )
    issues = R.scan_paper("卷A", Path("数学/x/卷A"), md, rows, None, [])

    # 扫描会同时报告 1..12 这种起始端缺口；这里只关心 13/14 这一对。
    missing = next(
        i for i in issues if i["kind"] == "missing" and i["group_order"] == 14
    )
    derived = next(
        i for i in issues
        if i["kind"] == "merged_content"
        and i.get("related_issue_kind") == "missing"
    )
    assert missing["group_order"] == 14
    assert derived["group_order"] == 13
    assert derived["related_group_order"] == 14
    assert derived["sub_no"] == 0
    assert derived["content_sig"] == R.content_sig("甲题 14. 乙题")
    assert "body_contains_stem_14" in derived["reasons"]
    assert not any(
        reason in {"missing_stem", "md_has_no_such_stem", "next_starts_with_subq_no_stem"}
        for reason in derived["reasons"]
    )


def test_issue_key_and_fixed_numbers_include_sub_no(tmp_path):
    issue = {
        "source": "卷A",
        "group_order": 26,
        "sub_no": 2,
        "kind": "incomplete_content",
    }
    assert R._issue_key(issue) == ("卷A", 26, 2, "incomplete_content")

    fixes = tmp_path / "fixes"
    fixes.mkdir()
    (fixes / "卷A.jsonl").write_text(
        json.dumps({"group_order": 26, "sub_no": 1, "applied": True}) + "\n"
        + json.dumps({"group_order": 26, "sub_no": 2, "applied": False}) + "\n",
        encoding="utf-8",
    )
    assert R.fixed_numbers("卷A", fixes) == {(26, 1): True, (26, 2): False}


def test_related_merged_issue_reopens_when_suspect_content_changes():
    old = {
        "source": "卷A",
        "group_order": 13,
        "sub_no": 0,
        "kind": "merged_content",
        "related_group_order": 14,
        "status": "resolved",
        "verdict": "no_change",
        "content_sig": "old",
    }
    fresh = {
        "source": "卷A",
        "group_order": 13,
        "sub_no": 0,
        "kind": "merged_content",
        "related_group_order": 14,
        "content_sig": "new",
    }
    assert R.reopen_changed([old], [fresh]) == 1
    assert old["status"] == "pending"


def test_inline_stem_is_visible_to_md_side(tmp_path):
    """粘连在句末的题号也要算进 md 题号（丰台 2026 物理题 24）。

    只认行首时：md_stem_counts 里没有 24 → 误报 md_has_no_such_stem；
    md_stems 里没有 24 → 第 24 题正文被判给第 23 题（误报前后题被合并）。
    """
    md = _md(
        tmp_path,
        "23. 如图所示, 是某气敏电阻型酒精测试仪的电路图。\n\n"
        "四、科普阅读题（共4分）\n\n"
        "请阅读《空气能热水器》并回答 24 题。\n\n"
        "空气能热水器是通过从外部环境搬运能量的方式，因此它工作时依旧遵循"
        "能量守恒定律。24. 请根据上述材料，回答下列问题：\n\n"
        "(1) 冷媒汽化时____热量。\n"
    )
    positions = R._md_stem_positions(md.read_text(encoding="utf-8"))
    assert [no for _pos, no in positions] == [23, 24]

    rows = _rows(
        (23, "如图所示, 是某气敏电阻型酒精测试仪的电路图。"),
        (24, "请根据上述材料，回答下列问题：\n(1) 冷媒汽化时____热量。"),
    )
    issues = R.scan_paper("卷A", Path("物理/x/卷A"), md, rows, None, [])
    assert [i for i in issues if i.get("group_order") == 24 and
            i.get("kind") == "merged_content"] == []
