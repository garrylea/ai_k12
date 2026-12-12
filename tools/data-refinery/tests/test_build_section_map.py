"""build_section_map 单测：纯逻辑 + mock conn 的 SQL 行为（不连真库、不 --apply）。"""
from types import SimpleNamespace

import pytest
from section_analyzer import Section

import build_section_map as bsm


# ---------------- 纯逻辑 ----------------

def test_resolve_block_reading_uses_genre():
    assert bsm.resolve_block("reading", "narrative") == "narrative"
    assert bsm.resolve_block("classical", None) == "classical"
    assert bsm.resolve_block("writing", None) is None  # 排除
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


def test_derive_kp_category_priority():
    assert bsm.derive_kp_category(["C0301", "C0110"]) == "famous_works"
    assert bsm.derive_kp_category(["C0201", "C0301"]) == "reading"
    assert bsm.derive_kp_category(["C0101", "C0203"]) == "classical"
    assert bsm.derive_kp_category(["C0101", "C0102"]) == "basic"
    assert bsm.derive_kp_category(["C0401"]) is None
    assert bsm.derive_kp_category([]) is None


def test_kp_root_is_top_level_code():
    assert bsm.kp_root("C0301") == "C03"
    assert bsm.kp_root("C0110") == "C01"


def test_decide_category_kp_wins_on_conflict():
    cat, corrected = bsm.decide_category("famous_works", "reading", None, mixed=False)
    assert (cat, corrected) == ("reading", True)
    # map 缺失时 KP 直接用，不算纠正
    assert bsm.decide_category(None, "reading", None, mixed=False) == ("reading", False)
    # 二者都无 → 位置推断
    assert bsm.decide_category(None, None, "classical", mixed=False) == ("classical", False)
    # mixed 组且 KP 缺失 → 不硬归
    assert bsm.decide_category("basic", None, "basic", mixed=True) == (None, False)
    # writing 不受 mixed 护栏影响
    assert bsm.decide_category("writing", None, None, mixed=True) == ("writing", False)


def test_summarize_decisions_distinct_qid_and_buckets():
    def d(qid, year, block, practiceable=True):
        return {"qid": qid, "year": year, "exam_type": "期中", "paper_id": 1,
                "question_no": qid, "sub_no": 0, "block": block,
                "practiceable": practiceable}

    decisions = [
        d(1, 2025, "basic"),          # 同 qid 两卷，规范取 2026 的 reading
        d(1, 2026, "reading"),
        d(2, 2025, "writing"),        # 排除
        d(3, 2025, None),             # 复核
        d(4, 2025, "basic", False),   # 非可练，不计
    ]
    assert bsm.summarize_decisions(decisions) == {
        "classified": 1, "review": 1, "excluded": 1}


def test_override_plan_uses_canonical_row():
    decisions = [
        {"qid": 1, "year": 2025, "exam_type": "期中", "paper_id": 9,
         "question_no": 1, "sub_no": 0, "cat": "reading", "mapped": "famous_works"},
        {"qid": 1, "year": 2026, "exam_type": "模拟二", "paper_id": 2,
         "question_no": 1, "sub_no": 0, "cat": "reading", "mapped": None},
        {"qid": 2, "year": 2025, "exam_type": "期中", "paper_id": 9,
         "question_no": 2, "sub_no": 0, "cat": "basic", "mapped": "basic"},
    ]
    upserts, deletes = bsm.override_plan(decisions)
    assert upserts == {1: "reading"}   # 规范行 mapped=None → 需要 override
    assert 2 in deletes                # map 已能解析，无需 override


def test_review_dedupe_and_key():
    a = {"paper_id": 1, "question_no": 2, "qid": 3, "reason": "no_block"}
    b = dict(a)
    c = {"qid": 9, "reason": "cross_paper_conflict"}
    seen = set()
    out = bsm.dedupe_reviews([a, b, c, dict(c)], seen)
    assert out == [a, c]
    assert bsm.review_key(a) == (1, 2, 3, "no_block")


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
    """给 build_paper 一个存在的 md，并允许按用例替换 analyze_sections。"""
    monkeypatch.setattr(bsm, "MD_ROOT", tmp_path)
    p = tmp_path / "语文" / "paper.md"
    p.parent.mkdir(parents=True)
    p.write_text("dummy", encoding="utf-8")
    return "语文/paper"


ROW = (10, 1, "一", 1, None, 0, 1, "答案")  # qid,qno,gid,group_order,url,sub_no,is_active,answer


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


def test_writing_excluded_not_review(md_file, monkeypatch):
    monkeypatch.setattr(bsm, "analyze_sections",
                        lambda text, subject: ({}, [Section("五", "五、写作（40分）", None, 1, 1)]))
    conn = FakeConn(results=[[(10, 1, "五", 1, None, 0, 1, "答案")], []])
    review = []
    stats = bsm.build_paper(conn, _cfg(), 1, md_file, apply=True, review_out=review)
    assert stats["excluded"] == 1
    assert stats["review"] == 0
    assert review == []
    assert "question_section_override" not in conn.sql_text()
    # 作文也要写 map，但绝不进复核
    assert "INSERT INTO paper_section_map" in conn.sql_text()


def test_kp_correction_mapped_famous_to_reading(md_file, monkeypatch):
    monkeypatch.setattr(bsm, "analyze_sections",
                        lambda text, subject: ({}, [Section("三", "三、名著阅读", None, 1, 1)]))
    url = "materials/chinese/x/content.md"
    conn = FakeConn(results=[[(10, 1, "三", 1, url, 0, 1, "答案")], [(10, "C0301")]])
    monkeypatch.setattr(bsm, "_read_article", lambda u: "本文的中心论点是……首先论证……综上所述")
    review = []
    decisions = []
    stats = bsm.build_paper(conn, _cfg(), 1, md_file, apply=True,
                            review_out=review, decisions=decisions,
                            year=2025, exam_type="期中")
    assert stats["classified"] == 1
    assert decisions[0]["block"] == "argumentative"
    assert review == [{"paper_id": 1, "question_no": 1, "qid": 10,
                       "reason": "kp_corrected", "mapped": "famous_works", "kp": "reading"}]
    assert any("INSERT INTO question_section_override" in s for s, _ in conn.statements)
    assert (10, "reading") in [p for s, p in conn.statements if "question_section_override" in s]


def test_sections_empty_skips_without_map_delete(md_file, monkeypatch):
    monkeypatch.setattr(bsm, "analyze_sections", lambda text, subject: ({}, []))
    conn = FakeConn()
    stats = bsm.build_paper(conn, _cfg(), 1, md_file, apply=True, review_out=[])
    assert stats["skipped"] == 1
    assert "DELETE FROM paper_section_map" not in conn.sql_text()


def test_null_group_upserts_override_and_never_deletes_covered(md_file, monkeypatch):
    monkeypatch.setattr(bsm, "analyze_sections",
                        lambda text, subject: ({}, [Section("一", "一、基础·运用", None, 1, 7)]))
    conn = FakeConn(results=[[(10, 5, None, 5, None, 0, 1, "答案")], [(10, "C0101")]])
    stats = bsm.build_paper(conn, _cfg(), 1, md_file, apply=True, review_out=[])
    assert stats["classified"] == 1
    assert (10, "basic") in [p for s, p in conn.statements if "question_section_override" in s]
    assert "DELETE FROM question_section_override" not in conn.sql_text()


def test_conflict_sql_has_coalesce_case_and_having():
    sql = bsm.CONFLICT_SQL
    assert "COALESCE" in sql and "CASE WHEN" in sql and "HAVING nb>1" in sql
    assert "GROUP BY q.id" in sql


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
    assert calls["user"].endswith("那年冬天……")  # 文章正文在 user prompt 末尾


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