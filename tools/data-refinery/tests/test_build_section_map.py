"""build_section_map 单测：纯逻辑 + mock conn 的 SQL 行为（不连真库、不 --apply）。"""
from types import SimpleNamespace

import pytest
from section_analyzer import Section

import build_section_map as bsm


# ---------------- 纯逻辑 ----------------

def test_resolve_block_reading_uses_genre():
    assert bsm.resolve_block("reading", "narrative") == "narrative"
    assert bsm.resolve_block("classical", None) == "classical"
    assert bsm.resolve_block("writing", None) is None
    assert bsm.resolve_block(None, None) is None


def test_canonical_order_key():
    rows = [
        {"qid": 1, "year": 2025, "exam_type": "期中", "paper_id": 9, "question_no": 1, "sub_no": 0},
        {"qid": 1, "year": 2026, "exam_type": "模拟二", "paper_id": 2, "question_no": 1, "sub_no": 0},
    ]
    canon = bsm.canonical_rows(rows)
    assert len(canon) == 1
    assert canon[0]["year"] == 2026


def test_clean_title_strips_heading_prefix():
    assert bsm.clean_title("## 一、基础·运用（共 14 分）") == "一、基础·运用（共 14 分）"
    assert bsm.clean_title("一、基础·运用") == "一、基础·运用"
    assert bsm.clean_title(None) == ""


def test_derive_kp_category_single_root_only():
    assert bsm.derive_kp_category(["C0110"]) == "famous_works"
    assert bsm.derive_kp_category(["C0110", "C0101"]) == "famous_works"
    # C0110 带 C03 → 混合根，判不定（28 q10 类）
    assert bsm.derive_kp_category(["C0110", "C0301"]) is None
    assert bsm.derive_kp_category(["C0301"]) == "reading"
    assert bsm.derive_kp_category(["C03"]) == "reading"
    assert bsm.derive_kp_category(["C0201"]) == "classical"
    assert bsm.derive_kp_category(["C0401"]) == "writing"
    assert bsm.derive_kp_category(["C0101"]) == "basic"
    # C02+C03 → 判不定（1753/1754 类）
    assert bsm.derive_kp_category(["C0201", "C0301"]) is None
    assert bsm.derive_kp_category([]) is None


def test_kp_root_is_top_level_code():
    assert bsm.kp_root("C0301") == "C03"
    assert bsm.kp_root("C0110") == "C01"


def test_group_is_suspicious_rules():
    # 名著组：只有 1 题且无 material 才不可疑
    assert bsm.group_is_suspicious("famous_works", 10, 2, True) is True
    assert bsm.group_is_suspicious("famous_works", 2, 1, False) is True
    assert bsm.group_is_suspicious("famous_works", 1, 1, False) is False
    # basic/classical：只有整卷坍塌（n>12）才可疑
    assert bsm.group_is_suspicious("basic", 24, 4, True) is True
    assert bsm.group_is_suspicious("basic", 9, 4, True) is False   # 730 q4
    assert bsm.group_is_suspicious("classical", 13, 1, False) is True
    assert bsm.group_is_suspicious("classical", 8, 3, True) is False  # 1753 q15
    # reading 永不可疑；writing 硬排除
    assert bsm.group_is_suspicious("reading", 99, 4, True) is False
    assert bsm.group_is_suspicious("writing", 99, 4, True) is False


def test_decide_category_gating():
    # 正常组标题胜，不纠错
    assert bsm.decide_category("basic", "reading", None, False) == ("basic", False)
    assert bsm.decide_category("classical", "reading", None, False) == ("classical", False)
    assert bsm.decide_category("reading", "basic", None, False) == ("reading", False)
    # writing 硬排除
    assert bsm.decide_category("writing", "classical", None, True) == ("writing", False)
    # 可疑组：KP 非空 → 用 KP 并审计；KP 判不定 → 复核
    assert bsm.decide_category("famous_works", "reading", None, True) == ("reading", True)
    assert bsm.decide_category("famous_works", None, None, True) == (None, False)
    # 无 map：KP → 位置推断 → 复核
    assert bsm.decide_category(None, "reading", None, False) == ("reading", False)
    assert bsm.decide_category(None, None, "classical", False) == ("classical", False)
    assert bsm.decide_category(None, None, None, False) == (None, False)


def test_summarize_decisions_distinct_qid_and_buckets():
    def d(qid, year, block, practiceable=True):
        return {"qid": qid, "year": year, "exam_type": "期中", "paper_id": 1,
                "question_no": qid, "sub_no": 0, "block": block,
                "practiceable": practiceable}

    decisions = [
        d(1, 2025, "basic"),
        d(1, 2026, "reading"),        # 规范取 2026
        d(2, 2025, "writing"),
        d(3, 2025, None),
        d(4, 2025, "basic", False),
    ]
    assert bsm.summarize_decisions(decisions) == {
        "classified": 1, "review": 1, "excluded": 1}


def test_expected_override_semantics():
    assert bsm.expected_override("famous_works", None) == bsm.REVIEW
    assert bsm.expected_override(None, None) == bsm.REVIEW
    assert bsm.expected_override("famous_works", "reading") == "reading"
    assert bsm.expected_override(None, "basic") == "basic"
    assert bsm.expected_override("basic", "basic") is None
    assert bsm.expected_override("writing", "writing") is None
    assert bsm.expected_override(None, "writing") is None


def test_override_plan_canonical_and_sentinel():
    def d(qid, year, gid, mapped, cat):
        return {"qid": qid, "year": year, "exam_type": "期中", "paper_id": 1,
                "question_no": 1, "sub_no": 0, "group_id": gid, "mapped": mapped,
                "cat": cat, "practiceable": True}

    decisions = [
        d(1, 2026, "三", "famous_works", "reading"),  # 纠正
        d(1, 2025, "三", "famous_works", "reading"),
        d(2, 2026, "一", "basic", None),               # 复核 → 哨兵
        d(3, 2026, "一", "basic", "basic"),            # 冗余 → 删
        d(4, 2026, "五", "writing", "writing"),        # 写作 → 删
        d(5, 2026, None, None, "classical"),           # NULL-group 推断
    ]
    upserts, deletes = bsm.override_plan(decisions)
    assert upserts == {1: "reading", 2: bsm.REVIEW, 5: "classical"}
    assert deletes == {3, 4}


def test_reconcile_only_deletes_orphans():
    sql = bsm.ORPHAN_OVERRIDES_SQL
    assert "NOT EXISTS" in sql and "paper_questions" in sql
    # 纠正题的形状就是 group+map，按这个删会抹掉纠错
    assert "paper_section_map" not in sql and "category" not in sql


def test_apply_override_plan_keeps_corrections():
    conn = FakeConn()
    bsm.apply_override_plan(conn, {1: "reading", 2: bsm.REVIEW}, {3})
    bsm.reconcile_overrides(conn)
    text = conn.sql_text()
    assert "INSERT INTO question_section_override" in text
    assert "DELETE FROM question_section_override WHERE question_id IN (%s)" in text
    assert "paper_section_map" not in text and "category <>" not in text


def test_cross_paper_conflicts_distinct_blocks():
    def d(qid, block, practiceable=True):
        return {"qid": qid, "block": block, "practiceable": practiceable}

    got = bsm.cross_paper_conflicts([
        d(1, "reading"), d(1, "basic"),       # 冲突
        d(2, "basic"), d(2, "basic"),         # 一致
        d(3, None), d(3, "basic"),            # NULL 不计
        d(4, "reading", False), d(4, "basic"),  # 非可练行不计
    ])
    assert got == [{"qid": 1, "reason": "cross_paper_conflict", "blocks": 2}]


def test_review_dedupe_and_key():
    a = {"paper_id": 1, "question_no": 2, "qid": 3, "reason": "no_block"}
    b = dict(a)
    c = {"qid": 9, "reason": "cross_paper_conflict"}
    seen = set()
    out = bsm.dedupe_reviews([a, b, c, dict(c)], seen)
    assert out == [a, c]
    assert bsm.review_key(a) == (1, 2, 3, "no_block")


def test_write_jsonl_temp(tmp_path):
    path = tmp_path / "review.jsonl"
    tmp = bsm.write_jsonl_temp(path, [{"qid": 1, "reason": "no_block"}])
    assert not path.exists()
    assert "no_block" in tmp.read_text(encoding="utf-8")


def test_conflict_sql_has_coalesce_case_and_having():
    sql = bsm.CONFLICT_SQL
    assert "COALESCE" in sql and "CASE WHEN" in sql and "HAVING nb>1" in sql
    assert "GROUP BY q.id" in sql


# ---------------- mock conn ----------------

class FakeCursor:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.conn.statements.append((sql, params))

    def fetchall(self):
        return self.conn.results.pop(0) if self.conn.results else []


class FakeConn:
    def __init__(self, results=None):
        self.statements = []
        self.results = list(results or [])

    def cursor(self):
        return FakeCursor(self)

    def sql_text(self):
        return "\n".join(s for s, _ in self.statements)


def _cfg(provider="local"):
    return SimpleNamespace(
        llm_provider=provider, llm_api_key=None, llm_auth_token=None,
        llm_model="m", llm_base_url="http://127.0.0.1:12345/v1",
        llm_timeout=10, llm_max_tokens=64, llm_max_retries=0,
    )


@pytest.fixture
def md_file(tmp_path, monkeypatch):
    monkeypatch.setattr(bsm, "MD_ROOT", tmp_path)
    p = tmp_path / "语文" / "paper.md"
    p.parent.mkdir(parents=True)
    p.write_text("dummy", encoding="utf-8")
    return "语文/paper"


def _row(qid, qno, gid, url=None, group_order=None, active=1, answer="答案"):
    return (qid, qno, gid, group_order if group_order is not None else qno,
            url, 0, active, answer)


def _norm_kps(kps):
    """把测试里的 'C0102,C0203' 展开成真实的一行一码。"""
    out = []
    for qid, codes in kps:
        for code in str(codes).split(","):
            out.append((qid, code.strip()))
    return out


def _build(monkeypatch, md_file, sections, rows, kps, apply=False,
           review_out=None, corrections_out=None, decisions=None, genres=None):
    monkeypatch.setattr(bsm, "analyze_sections", lambda text, subject: ({}, sections))
    conn = FakeConn(results=[rows, _norm_kps(kps), genres or []])
    stats = bsm.build_paper(
        conn, _cfg(), 1, md_file, apply,
        review_out=review_out if review_out is not None else [],
        corrections_out=corrections_out if corrections_out is not None else [],
        decisions=decisions, year=2025, exam_type="期中")
    return conn, stats


def test_idempotent_genre_upsert_not_delete():
    conn = FakeConn()
    bsm.upsert_genre(conn, "materials/chinese/abc/content.md", "narrative")
    sql = conn.statements[0][0]
    assert "ON DUPLICATE KEY UPDATE" in sql
    assert "DELETE" not in sql.upper()


def test_genre_upsert_skips_overlong_material_url():
    conn = FakeConn()
    bsm.upsert_genre(conn, "x" * (bsm.MATERIAL_URL_MAX + 1), "narrative")
    assert conn.statements == []


# G①：正常 basic 大题不被 KP 纠正（730 q4 类）
def test_normal_basic_group_title_wins(md_file, monkeypatch):
    sections = [Section("一", "一、基础·运用", None, 1, 9)]
    rows = [_row(q, q, "一", "materials/x.md" if q == 4 else None) for q in range(1, 10)]
    kps = [(1, "C0101"), (2, "C0101"), (3, "C0101"), (4, "C0301"),
           (5, "C0101"), (6, "C0101"), (7, "C0101"), (8, "C0201"), (9, "C0401")]
    review, corrections, decisions = [], [], []
    _, stats = _build(monkeypatch, md_file, sections, rows, kps,
                      review_out=review, corrections_out=corrections, decisions=decisions)
    assert [d["cat"] for d in decisions] == ["basic"] * 9
    assert decisions[3]["block"] == "basic"
    assert corrections == [] and review == []
    assert stats["classified"] == 9


# G①：正常 classical 大题不被 KP 纠正（1753/1754 q15 类）
def test_normal_classical_group_title_wins(md_file, monkeypatch):
    sections = [Section("二", "二、古诗文阅读", None, 1, 8)]
    rows = [_row(q, q, "二", "materials/y.md" if q == 15 else None) for q in range(8, 16)]
    kps = [(8, "C0201"), (9, "C0201"), (10, "C0109"), (11, "C0202"),
           (12, "C0202"), (13, "C0203"), (14, "C0205"),
           (15, "C0201,C0205,C0301")]
    review, corrections, decisions = [], [], []
    _build(monkeypatch, md_file, sections, rows, kps,
           review_out=review, corrections_out=corrections, decisions=decisions)
    target = next(d for d in decisions if d["qid"] == 15)
    assert target["cat"] == "classical"
    assert target["block"] == "classical"
    assert corrections == [] and review == []


# G①：reading 大题永不被 KP 纠正（27 q13 / 28 q10 类）
def test_reading_group_never_kp_corrected(md_file, monkeypatch):
    sections = [Section("四", "四、现代文阅读", None, 1, 2)]
    rows = [_row(1, 1, "四", "materials/r.md"), _row(2, 2, "四", None)]
    kps = [(1, "C0108"), (2, "C0110,C0301")]
    monkeypatch.setattr(bsm, "_read_article", lambda u: "材料一\n……\n材料二\n……")
    review, corrections, decisions = [], [], []
    _build(monkeypatch, md_file, sections, rows, kps,
           review_out=review, corrections_out=corrections, decisions=decisions)
    assert [d["cat"] for d in decisions] == ["reading", "reading"]
    assert decisions[0]["block"] == "non_continuous"   # 27 q13 不再是 basic
    assert decisions[1]["block"] is None               # 28 q10 不再是 famous
    assert corrections == []


# G②：writing + KP 仍是 writing（36 q5611 类）
def test_writing_hard_excluded_even_with_kp(md_file, monkeypatch):
    sections = [Section("五", "五、写作（40分）", None, 1, 1)]
    rows = [_row(1, 1, "五", None)]
    kps = [(1, "C0202,C0401,C0403")]
    review, corrections, decisions = [], [], []
    conn, stats = _build(monkeypatch, md_file, sections, rows, kps, apply=True,
                         review_out=review, corrections_out=corrections, decisions=decisions)
    assert decisions[0]["cat"] == "writing"
    assert decisions[0]["block"] == "writing"
    assert stats["excluded"] == 1 and stats["review"] == 0
    assert corrections == [] and review == []
    assert "question_section_override" not in conn.sql_text()


# G③：可疑名著组按 KP 拆成 famous / reading（34/42/48 类）
def test_suspicious_famous_group_splits_by_kp(md_file, monkeypatch):
    sections = [Section("三", "三、名著阅读", None, 1, 2)]
    rows = [_row(1, 1, "三", None), _row(2, 2, "三", "materials/r.md")]
    kps = [(1, "C0110"), (2, "C0301")]
    monkeypatch.setattr(bsm, "_read_article", lambda u: "材料一\n……\n材料二\n……")
    review, corrections, decisions = [], [], []
    conn, stats = _build(monkeypatch, md_file, sections, rows, kps, apply=True,
                         review_out=review, corrections_out=corrections, decisions=decisions)
    assert [d["cat"] for d in decisions] == ["famous_works", "reading"]
    assert decisions[1]["block"] == "non_continuous"
    assert review == []
    assert [c["qid"] for c in corrections] == [2]  # 只审计真正改板块的题
    assert (2, "reading") in [p for s, p in conn.statements if "question_section_override" in s]
    assert stats["classified"] == 2


# G④：可疑整卷 basic 按 KP 拆开（23 类）
def test_suspicious_whole_basic_group_splits(md_file, monkeypatch):
    sections = [Section("一", "一、基础·运用", None, 1, 24)]
    rows = [_row(q, q, "一", "materials/r.md" if q == 3 else None) for q in range(1, 25)]
    kps = [(q, "C0101") for q in range(1, 25)]
    kps[1] = (2, "C0201")
    kps[2] = (3, "C0301")
    kps[3] = (4, "C0102,C0203")  # 混合根 → 判不定
    kps[4] = (5, "C0401")
    monkeypatch.setattr(bsm, "_read_article", lambda u: "材料一\n……\n材料二\n……")
    review, corrections, decisions = [], [], []
    conn, _ = _build(monkeypatch, md_file, sections, rows, kps, apply=True,
                     review_out=review, corrections_out=corrections, decisions=decisions)
    by_qid = {d["qid"]: d for d in decisions}
    assert by_qid[1]["cat"] == "basic"
    assert by_qid[2]["cat"] == "classical"
    assert by_qid[3]["cat"] == "reading" and by_qid[3]["block"] == "non_continuous"
    assert by_qid[4]["cat"] is None and by_qid[4]["block"] is None
    assert by_qid[5]["cat"] == "writing"
    assert {c["qid"] for c in corrections} == {2, 3, 5}
    assert {r["qid"] for r in review} == {4}
    overrides = [p for s, p in conn.statements if "question_section_override" in s]
    assert (2, "classical") in overrides and (3, "reading") in overrides
    assert (4, bsm.REVIEW) in overrides       # 复核题落哨兵
    assert (5, "writing") not in overrides and (1, "basic") not in overrides


# 构建器判不定体裁时沿用库里已有体裁，保证决策与运行时 CTE 一致
def test_reading_uses_existing_genre_when_unknown(md_file, monkeypatch):
    sections = [Section("四", "四、现代文阅读", None, 1, 1)]
    rows = [_row(1, 1, "四", "materials/r.md")]
    kps = [(1, "C0301")]
    monkeypatch.setattr(bsm, "_read_article", lambda u: "短文本")
    monkeypatch.setattr(bsm, "_classify_genre_llm", lambda cfg, article: None)
    review, decisions = [], []
    _build(monkeypatch, md_file, sections, rows, kps,
           review_out=review, decisions=decisions,
           genres=[("materials/r.md", "narrative")])
    assert decisions[0]["cat"] == "reading"
    assert decisions[0]["block"] == "narrative"
    assert review == []


# G⑤：kp_corrected 写独立清单，review 不含审计行
def test_corrections_separate_from_review(md_file, monkeypatch):
    sections = [Section("三", "三、名著阅读", None, 1, 2)]
    rows = [_row(1, 1, "三", None), _row(2, 2, "三", "materials/r.md")]
    kps = [(1, "C0110"), (2, "C0301")]
    monkeypatch.setattr(bsm, "_read_article", lambda u: "材料一\n……\n材料二\n……")
    review, corrections = [], []
    _build(monkeypatch, md_file, sections, rows, kps,
           review_out=review, corrections_out=corrections)
    assert review == []
    assert corrections and all(c["reason"] == "kp_corrected" for c in corrections)


# 非空但无 map 的 gid + 混合 KP：不得按位置推断（17 q22 / 1721 q23 / 1756 q23 类）
def test_unmapped_nonnull_gid_never_uses_position(md_file, monkeypatch):
    sections = [Section("三", "三、名著阅读", None, 16, 26)]
    rows = [_row(5184, 22, "四", None, group_order=22)]
    kps = [(5184, "C0108,C0301")]  # 混合根 → derive None
    review, corrections, decisions = [], [], []
    conn, stats = _build(monkeypatch, md_file, sections, rows, kps, apply=True,
                         review_out=review, corrections_out=corrections, decisions=decisions)
    assert decisions[0]["cat"] is None and decisions[0]["block"] is None
    assert stats["review"] == 1 and stats["classified"] == 0
    assert review and review[0]["reason"] == "no_block"
    # 复核题落哨兵，运行时禁止进池（不是按位置推断成名著）
    assert (5184, bsm.REVIEW) in [p for s, p in conn.statements if "question_section_override" in s]


# NULL group 仍保留位置推断兜底（1751 q5/q14 类）
def test_null_group_still_uses_position_when_kp_unknown(md_file, monkeypatch):
    sections = [Section("一", "一、基础·运用", None, 1, 7)]
    rows = [_row(10, 5, None, None, group_order=5)]
    review, corrections, decisions = [], [], []
    _build(monkeypatch, md_file, sections, rows, [], apply=True,
           review_out=review, corrections_out=corrections, decisions=decisions)
    assert decisions[0]["cat"] == "basic"
    assert decisions[0]["block"] == "basic"
    assert review == []


# NULL group：KP 补位并写 override，且单卷从不删除 override
def test_null_group_upserts_override_and_never_deletes(md_file, monkeypatch):
    sections = [Section("一", "一、基础·运用", None, 1, 7)]
    rows = [_row(10, 5, None, None)]
    kps = [(10, "C0101")]
    conn, stats = _build(monkeypatch, md_file, sections, rows, kps, apply=True)
    assert stats["classified"] == 1
    assert (10, "basic") in [p for s, p in conn.statements if "question_section_override" in s]
    assert "DELETE FROM question_section_override" not in conn.sql_text()


def test_sections_empty_skips_without_map_delete(md_file, monkeypatch):
    monkeypatch.setattr(bsm, "analyze_sections", lambda text, subject: ({}, []))
    conn = FakeConn()
    stats = bsm.build_paper(conn, _cfg(), 1, md_file, apply=True,
                            review_out=[], corrections_out=[])
    assert stats["skipped"] == 1
    assert "DELETE FROM paper_section_map" not in conn.sql_text()


# ---------------- LLM ----------------

def test_classify_genre_llm_uses_system_instruction_and_reads_content(monkeypatch):
    calls = {}

    class FakeLLM:
        def complete(self, system_prompt, user_prompt):
            calls["system"] = system_prompt
            calls["user"] = user_prompt
            return SimpleNamespace(content="NARRATIVE")

    def fake_factory(**kwargs):
        calls["kwargs"] = kwargs
        return FakeLLM()

    monkeypatch.setattr("llm.create_llm_client", fake_factory)
    assert bsm._classify_genre_llm(_cfg(), "那年冬天……") == "narrative"
    assert calls["kwargs"]["provider"] == "local"
    assert "体裁" in calls["system"]
    assert calls["user"].endswith("那年冬天……")


def test_classify_genre_llm_returns_none_when_model_unreachable(monkeypatch):
    def boom(**kwargs):
        raise RuntimeError("model down")

    monkeypatch.setattr("llm.create_llm_client", boom)
    assert bsm._classify_genre_llm(_cfg(), "短文本") is None


def test_classify_genre_llm_rejects_non_local_provider(monkeypatch):
    def boom(**kwargs):
        raise AssertionError("非本地 provider 不得创建客户端")

    monkeypatch.setattr("llm.create_llm_client", boom)
    assert bsm._classify_genre_llm(_cfg(provider="openai"), "文章") is None


def test_is_chinese_paper_guard():
    assert bsm.is_chinese_paper(2, "语文/初中/x")
    assert bsm.is_chinese_paper(0, "语文/初中/x")
    assert not bsm.is_chinese_paper(1, "数学/初中/x")
    assert not bsm.is_chinese_paper(3, "英语/初中/x")