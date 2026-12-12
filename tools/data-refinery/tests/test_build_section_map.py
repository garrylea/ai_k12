"""build_section_map 单测：纯逻辑 + mock conn 的 SQL 行为（不连真库、不 --apply）。"""
from types import SimpleNamespace
from unittest.mock import MagicMock

import build_section_map as bsm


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


def test_idempotent_genre_upsert_not_delete():
    conn = MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    bsm.upsert_genre(conn, "materials/chinese/abc/content.md", "narrative")
    sql = cur.execute.call_args[0][0]
    assert "ON DUPLICATE KEY UPDATE" in sql
    assert "DELETE" not in sql.upper()


def test_genre_upsert_skips_overlong_material_url():
    # passage_genre.material_url 是 VARCHAR(300)，超长直接跳过而非让写入失败
    conn = MagicMock()
    bsm.upsert_genre(conn, "x" * (bsm.MATERIAL_URL_MAX + 1), "narrative")
    conn.cursor.assert_not_called()


def test_section_subject_skips_type_mapping_for_chinese():
    # analyze_sections 对非「标题带题型」学科直接返回空 sections；
    # 语文只借大题标题/区间，必须传空 subject 才拿得到 sections。
    assert bsm.section_subject_for_analysis("chinese") == ""
    assert bsm.section_subject_for_analysis("math") == "math"


def _cfg():
    return SimpleNamespace(
        llm_provider="local", llm_api_key=None, llm_auth_token=None,
        llm_model="m", llm_base_url="http://127.0.0.1:12345/v1",
        llm_timeout=10, llm_max_tokens=64, llm_max_retries=0,
    )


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