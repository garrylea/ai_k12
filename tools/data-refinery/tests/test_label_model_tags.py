# -*- coding: utf-8 -*-
"""label_model_tags 纯函数测试（不连 LLM/DB）。"""

from types import SimpleNamespace

import pytest

from label_model_tags import (
    ModelConfig, PaperFilter, build_question_where, filter_papers_by_keyword,
    format_question_line, label_one, load_model_config, paper_label,
    parse_paper_filter, parse_tags_response, resolve_paper, write_tags,
)
from api_key_crypto import encrypt_api_key
from model_tags import Tag, normalize_base_url


def test_parse_tags_response_valid():
    raw = '{"tags":[{"category":"geometry_synthesis","model":"median_doubling"}]}'
    assert parse_tags_response(raw) == [
        {"category": "geometry_synthesis", "model": "median_doubling"}
    ]


def test_parse_tags_response_empty_and_invalid():
    assert parse_tags_response('{"tags":[]}') == []
    assert parse_tags_response("不是 JSON") is None
    assert parse_tags_response('{"foo":1}') is None
    assert parse_tags_response('{"tags":"bad"}') is None


def test_parse_tags_response_strips_fence_and_think():
    raw = '<think>先想</think>\n```json\n{"tags":[{"category":"extremum"}]}\n```'
    assert parse_tags_response(raw) == [{"category": "extremum"}]


def test_parse_tags_response_rejects_non_object_json():
    # 合法 JSON 但不是对象：必须返回 None，不能抛 TypeError
    assert parse_tags_response("5") is None
    assert parse_tags_response('"tags"') is None
    assert parse_tags_response("true") is None
    assert parse_tags_response("[]") is None
    assert parse_tags_response('{"tags":[]}') == []


def test_parse_tags_response_all_invalid_entries_is_failure():
    # 非空 tags 但全不是对象 = 模型没按格式输出，不能当「无标签」清库
    assert parse_tags_response('{"tags":[1,2]}') is None
    assert parse_tags_response('{"tags":[null]}') is None


# ---- label_one ----

class _FakeLLM:
    """只回固定 content；compose 走 complete 即可（with_images=False）。"""

    def __init__(self, content: str):
        self.content = content
        self.calls = 0

    def complete(self, system_prompt: str, user_prompt: str) -> SimpleNamespace:
        self.calls += 1
        return SimpleNamespace(content=self.content)

    def complete_with_images(self, system_prompt: str, user_prompt: str,
                             image_data_urls: list[str]) -> SimpleNamespace:
        self.calls += 1
        return SimpleNamespace(content=self.content)


def test_label_one_returns_validate_failed_instead_of_empty_tags(tmp_path):
    llm = _FakeLLM('{"tags":[{"category":"不存在的类"}]}')
    question = {
        "id": 7, "type": "解答题", "difficulty": 3,
        "content": "如图，AB=AC。", "options": None,
        "explanation": "连接 AD。", "approach": None,
    }
    outcome = label_one(question, llm, "system", tmp_path, with_images=False)

    assert outcome.error == "validate_failed"
    assert outcome.tags == []
    assert outcome.dropped == 1
    assert "不存在的类" in outcome.raw
    assert llm.calls == 1  # 解析成功（只是校验全丢），不该再重试


# ---- write_tags ----

class _FakeCursor:
    def __init__(self, conn: "_FakeConn"):
        self._conn = conn

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *exc_info) -> bool:
        return False

    def execute(self, sql: str, params=None) -> None:
        self._conn.log.append(("execute", sql, params))

    def executemany(self, sql: str, rows) -> None:
        if self._conn.fail_insert:
            raise RuntimeError("insert boom")
        self._conn.log.append(("executemany", sql, list(rows)))


class _FakeConn:
    def __init__(self, fail_insert: bool = False):
        self.log: list[tuple] = []
        self.fail_insert = fail_insert

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def begin(self) -> None:
        self.log.append(("begin",))

    def commit(self) -> None:
        self.log.append(("commit",))

    def rollback(self) -> None:
        self.log.append(("rollback",))


def test_write_tags_deletes_llm_rows_then_inserts_and_commits():
    conn = _FakeConn()
    write_tags(conn, 42, [Tag("geometry_synthesis", "median_doubling", 0.9, "倍长构造")])

    assert [entry[0] for entry in conn.log] == [
        "begin", "execute", "executemany", "execute", "commit"]

    _, delete_sql, delete_params = conn.log[1]
    assert "DELETE FROM question_model_tags" in delete_sql
    assert "source='llm'" in delete_sql
    assert delete_params == (42,)

    _, insert_sql, insert_rows = conn.log[2]
    assert "INSERT IGNORE INTO question_model_tags" in insert_sql
    assert insert_rows == [
        (42, "geometry_synthesis", "几何综合",
         "median_doubling", "倍长中线", 0.9, "倍长构造"),
    ]

    _, mark_sql, mark_params = conn.log[3]
    assert "UPDATE questions SET model_tagged_at" in mark_sql
    assert "model_tag_source='llm'" in mark_sql
    assert mark_params == (42,)


def test_write_tags_skips_insert_for_empty_tags():
    conn = _FakeConn()
    write_tags(conn, 43, [])

    assert [entry[0] for entry in conn.log] == [
        "begin", "execute", "execute", "commit"]
    # 空结果也必须置已处理标记，否则每次增量都会重调 LLM
    assert "UPDATE questions SET model_tagged_at" in conn.log[2][1]
    assert conn.log[3] == ("commit",)


def test_build_question_where_default_only_untagged():
    where, params = build_question_where(None, only_untagged=True)
    assert "q.model_tagged_at IS NULL" in where
    assert params == [1]

    where_all, _ = build_question_where(None, only_untagged=False)
    assert "q.model_tagged_at IS NULL" not in where_all


def test_build_question_where_restricts_question_ids():
    where, params = build_question_where([7, 8], only_untagged=True)
    assert "q.id IN (%s,%s)" in where
    assert params == [1, 7, 8]


def test_write_tags_rolls_back_when_insert_fails():
    conn = _FakeConn(fail_insert=True)
    with pytest.raises(RuntimeError):
        write_tags(conn, 7, [Tag("extremum", "hu_bu_gui", 0.8, "胡不归")])

    ops = [entry[0] for entry in conn.log]
    assert "rollback" in ops
    assert "commit" not in ops


def test_format_question_line_preview():
    q = {
        "id": 42, "type": "解答题", "difficulty": 4,
        "paper_refs": "2026年北京市初三模拟一 第27题",
        "content": "如图，\n  已知 AB=AC，" + "很长的题干" * 20,
    }
    line = format_question_line(q)
    assert "id=42" in line
    assert "第27题" in line
    assert "解答题" in line and "难度4" in line
    assert "\n" not in line and line.endswith("…")
    short = format_question_line(
        {"id": 1, "type": None, "difficulty": None, "paper_refs": None,
         "content": "已知 x=1"})
    assert "id=1" in short and "-" in short and "已知 x=1" in short


def test_model_config_repr_hides_api_key():
    cfg = ModelConfig("qwen", "qwen-max", "https://x/v1", "sk-secret")
    assert "sk-secret" not in repr(cfg)


def test_build_question_where_never_touches_manual_edited():
    # 人工改过（含人工清空）的题：增量与 --redo 都必须排除
    where, _ = build_question_where(None, only_untagged=False)
    assert "COALESCE(q.model_tag_source, '') <> 'manual'" in where
    assert any("qmt_manual.source = 'manual'" in w for w in where)


def test_parse_paper_filter_normalizes_values():
    f = parse_paper_filter(
        subject="数学", years="2026, 2025", grades="初三",
        semesters="上,second,上册", question_nos="27,27,26",
        exam_types="期末,模拟一", districts="海淀, 西城",
    )
    assert f.years == (2026, 2025)
    assert f.grades == ("初三",)
    assert f.semesters == ("first", "second")
    assert f.question_nos == (27, 26)
    assert f.exam_types == ("期末", "模拟一")
    assert f.districts == ("海淀", "西城")
    assert f.active
    assert "year=2026,2025" in f.describe()
    assert "question_no=27,26" in f.describe()


def test_parse_paper_filter_empty_is_inactive():
    f = parse_paper_filter()
    assert not f.active
    assert f.describe() == ""


@pytest.mark.parametrize("kwargs", [
    {"subject": "语文"},
    {"years": "26"},
    {"years": "abc"},
    {"question_nos": "0"},
    {"semesters": "上学期末"},
])
def test_parse_paper_filter_rejects_bad_values(kwargs):
    with pytest.raises(ValueError):
        parse_paper_filter(**kwargs)


def test_build_question_where_with_paper_filter():
    f = parse_paper_filter(years="2026", grades="初三",
                           semesters="first", question_nos="27")
    where, params = build_question_where(None, only_untagged=True,
                                         paper_filter=f)
    exists = [w for w in where if w.startswith("EXISTS (")]
    assert len(exists) == 1
    sql = exists[0]
    assert "paper_questions fpq" in sql and "exam_papers fep" in sql
    assert "fpq.question_id = q.id" in sql
    assert "fep.year IN (%s)" in sql
    assert "fep.grade IN (%s)" in sql
    assert "fep.semester IN (%s)" in sql
    assert "fpq.question_no IN (%s)" in sql
    # q.subject_id + EXISTS 内 fep.subject_id 固定数学，再按条件顺序
    assert params == [1, 1, 2026, "初三", "first", 27]


def test_build_question_where_without_paper_filter_has_no_exists():
    where, _ = build_question_where(None, only_untagged=True,
                                    paper_filter=PaperFilter())
    assert not any("EXISTS (SELECT 1 FROM paper_questions fpq" in w
                   for w in where)


def test_build_question_where_with_paper_id():
    where, params = build_question_where(None, only_untagged=True, paper_id=42)
    exists = [w for w in where if w.startswith("EXISTS (")]
    assert len(exists) == 1
    assert "fpq.paper_id=%s" in exists[0]
    assert params == [1, 1, 42]


def test_build_question_where_paper_id_and_filter_same_paper():
    f = parse_paper_filter(years="2026")
    where, params = build_question_where(
        None, only_untagged=True, paper_filter=f, paper_id=42)
    exists = [w for w in where if w.startswith("EXISTS (")]
    assert len(exists) == 1
    sql = exists[0]
    assert "fpq.paper_id=%s" in sql and "fep.year IN (%s)" in sql
    assert params == [1, 1, 42, 2026]


def test_filter_papers_by_keyword_matches_title_and_source():
    rows = [
        (1, "2026年北京市初三模拟一", "数学/初中/first/2026/2026_海淀_模拟一"),
        (2, "2026年北京市初三期末", "数学/初中/first/2026/2026_西城_期末"),
        (3, "2025年北京市初三一模", "数学/初中/first/2025/2025_海淀_一模"),
    ]
    # 顺序无关；所有词都需命中 title/source_key
    assert [r[0] for r in filter_papers_by_keyword(rows, "模拟一 海淀")] == [1]
    assert [r[0] for r in filter_papers_by_keyword(rows, "西城　2026")] == [2]
    assert filter_papers_by_keyword(rows, "海淀 期末") == []
    assert filter_papers_by_keyword(rows, "  ") == []


def test_paper_label_disambiguates_same_title_by_source_leaf():
    assert paper_label("2026_海淀模拟一", "数学/初中/first/2026/2026_海淀模拟一") \
        == "2026_海淀模拟一"
    assert paper_label("2026 海淀模拟一", "数学/初中/first/2026/2026_海淀模拟一-副本") \
        == "2026 海淀模拟一（来源：2026_海淀模拟一-副本）"


class _PaperCursor:
    def __init__(self, conn):
        self.conn = conn
        self.rows = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        if "WHERE id=%s" in sql:
            pid = int(params[0])
            self.rows = [r for r in self.conn.rows if r[0] == pid]
        else:
            self.rows = list(self.conn.rows)

    def fetchall(self):
        return list(self.rows)

    def fetchone(self):
        return self.rows[0] if self.rows else None


class _PaperConn:
    def __init__(self, rows):
        self.rows = rows

    def cursor(self):
        return _PaperCursor(self)


def test_resolve_paper_unique_and_paper_id():
    rows = [
        (1, "2026年北京市初三模拟一", "数学/初中/first/2026/2026_海淀_模拟一"),
        (2, "2026年北京市初三期末", "数学/初中/first/2026/2026_西城_期末"),
    ]
    conn = _PaperConn(rows)
    out: list[str] = []
    sink = lambda msg, **kw: out.append(msg)

    assert resolve_paper(conn, keyword="海淀 模拟一", out=sink)[0] == 1
    assert resolve_paper(conn, paper_id=2, out=sink)[0] == 2
    assert resolve_paper(conn, paper_id=99, out=sink) is None
    assert any("不存在" in line for line in out)


def test_resolve_paper_multiple_needs_interactive_choice():
    rows = [
        (1, "2026年海淀初三模拟一", "数学/初中/first/2026/2026_海淀_模拟一"),
        (2, "2026年海淀初三模拟二", "数学/初中/first/2026/2026_海淀_模拟二"),
    ]
    conn = _PaperConn(rows)
    out: list[str] = []
    sink = lambda msg, **kw: out.append(msg)

    assert resolve_paper(conn, keyword="海淀", interactive=False, out=sink) is None
    assert any("非交互终端无法选择" in line for line in out)

    chosen = resolve_paper(
        conn, keyword="海淀", interactive=True,
        read_input=lambda _prompt: "2", out=sink)
    assert chosen[0] == 2
    assert any("命中 2 份试卷" in line for line in out)

    cancelled = resolve_paper(
        conn, keyword="海淀", interactive=True,
        read_input=lambda _prompt: "", out=sink)
    assert cancelled is None
    assert any("未选择试卷" in line for line in out)


# ---- load_model_config（先 llm_plans 后 llm_models，key 解密） ----

class _ScriptedCursor:
    def __init__(self, conn):
        self.conn = conn
        self._last = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append(sql)
        if "pm.is_label_default=1" in sql:
            self._last = self.conn.default_row
        elif "LIMIT 1" in sql and "llm_plan_models" in sql:
            self._last = self.conn.plan_row
        elif "FROM llm_models" in sql:
            self._last = self.conn.legacy_row
        elif "DISTINCT pm.model_id" in sql:
            self._last = self.conn.available
        else:
            self._last = None

    def fetchone(self):
        return self._last

    def fetchall(self):
        return list(self._last or [])


class _ScriptedConn:
    def __init__(self, *, plan_row=None, default_row=None, legacy_row=None, available=()):
        self.plan_row = plan_row
        self.default_row = default_row
        self.legacy_row = legacy_row
        self.available = list(available)
        self.sqls = []

    def cursor(self):
        return _ScriptedCursor(self)


def test_load_model_config_from_llm_plans_decrypts_key():
    enc = encrypt_api_key("sk-sp-realkey")
    conn = _ScriptedConn(plan_row=(
        "ali-token-plan-x-openai", "openai", "qwen", "qwen4-max",
        "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", enc,
    ))
    cfg = load_model_config(conn, "qwen4-max")
    assert cfg.provider == "qwen"
    assert cfg.model == "qwen4-max"
    assert cfg.base_url == "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
    assert cfg.api_key == "sk-sp-realkey"
    assert cfg.protocol == "openai"
    assert cfg.source == "ali-token-plan-x-openai"


def test_load_model_config_anthropic_keeps_base_without_v1():
    enc = encrypt_api_key("sk-ant-key")
    conn = _ScriptedConn(plan_row=(
        "ali-token-plan-x-anthropic", "anthropic", "anthropic", "qwen4-max",
        "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic", enc,
    ))
    cfg = load_model_config(conn, "qwen4-max")
    assert cfg.provider == "anthropic"
    assert cfg.protocol == "anthropic"
    assert cfg.base_url == "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic"
    assert cfg.api_key == "sk-ant-key"


def test_load_model_config_falls_back_to_legacy_llm_models_with_decrypt():
    enc = encrypt_api_key("sk-legacy-key")
    conn = _ScriptedConn(legacy_row=(
        "qwen", "qwen3.8-max", "https://dashscope.aliyuncs.com/compatible-mode", enc,
    ))
    cfg = load_model_config(conn, "qwen3.8-max")
    assert cfg.provider == "qwen"
    assert cfg.api_key == "sk-legacy-key"
    assert cfg.base_url == "https://dashscope.aliyuncs.com/compatible-mode/v1"
    assert cfg.source == "llm_models:qwen3.8-max"


def test_load_model_config_without_model_uses_db_label_default():
    enc = encrypt_api_key("sk-default-key")
    conn = _ScriptedConn(default_row=(
        "ali-token-plan", "openai", "qwen", "qwen3.8-max",
        "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", enc,
    ))
    cfg = load_model_config(conn, None)
    assert cfg.model == "qwen3.8-max"
    assert cfg.source == "ali-token-plan"
    assert cfg.api_key == "sk-default-key"
    assert any("pm.is_label_default=1" in sql for sql in conn.sqls)


def test_load_model_config_missing_lists_available_models():
    conn = _ScriptedConn(available=[("qwen4-max",), ("deepseek-flash",)])
    with pytest.raises(SystemExit) as exc:
        load_model_config(conn, "nope")
    assert "qwen4-max" in str(exc.value) and "deepseek-flash" in str(exc.value)
