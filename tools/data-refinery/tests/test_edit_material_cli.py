# research 后端专用 CLI：按旧 material_url 修改共享文章正文。
# 复用 apply_fixes._correct_article_doc（doc_key 重算、同卷兄弟题同步、override 防冲掉），
# 这里只测 CLI 自己的职责：定位试卷、拆 source_key 成 rec、参数校验、结果输出。
import json
from pathlib import Path

import pytest

import edit_material_cli as C


class FakeCursor:
    def __init__(self, rows):
        self.rows = list(rows)   # 每次 fetchone 依次弹出
        self.sql = []
        self._last = None

    def execute(self, sql, args=None):
        self.sql.append((sql, args))
        self._last = self.rows.pop(0) if self.rows else None

    def fetchone(self):
        return self._last

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class FakeConn:
    def __init__(self, rows):
        self.cur = FakeCursor(rows)
        self.committed = False
        self.closed = False

    def cursor(self):
        return self.cur

    def commit(self):
        self.committed = True

    def close(self):
        self.closed = True


SOURCE_KEY = "语文/初中/first/2026/语文-初三(上)-202607-顺义-期末-试卷/语文-初三(上)-202607-顺义-期末-试卷"
OLD_URL = "materials/chinese/079b71452319/content.md"


@pytest.fixture()
def body_file(tmp_path):
    p = tmp_path / "body.md"
    p.write_text("## 黄河的味道\n\n(1)修改后的正文。\n", encoding="utf-8")
    return p


@pytest.fixture()
def patched(monkeypatch, tmp_path):
    """打桩 DB 连接与 _correct_article_doc，记录调用参数。"""
    monkeypatch.setenv("REFINERY_OUTPUT_DIR", str(tmp_path / "out"))
    monkeypatch.setenv("REFINERY_INPUT_DIR", str(tmp_path / "in"))
    old_doc = tmp_path / "out" / "assets" / OLD_URL
    old_doc.parent.mkdir(parents=True)
    old_doc.write_text("旧正文", encoding="utf-8")
    calls = {}
    conn_holder = {}

    def fake_connect(rows):
        def _connect(**kwargs):
            conn_holder["conn"] = FakeConn(rows)
            conn_holder["kwargs"] = kwargs
            return conn_holder["conn"]
        return _connect

    def fake_correct(cur, rec, material_text, old_url, output_dir, *,
                     paper_id=None, paper_scope=None):
        calls["args"] = dict(rec=rec, body=material_text, old_url=old_url,
                             output_dir=output_dir, paper_id=paper_id)
        return "materials/chinese/newkey123456/content.md", "文章 doc_key a→b，已同步 4 道同卷题"

    monkeypatch.setattr(C, "_connect_db", fake_connect(
        [(1704, SOURCE_KEY), (4,)]))
    import apply_fixes
    monkeypatch.setattr(apply_fixes, "_correct_article_doc", fake_correct)
    return calls, conn_holder, tmp_path


def test_happy_path_updates_and_prints_result(patched, body_file, capsys):
    calls, conn_holder, tmp_path = patched
    rc = C.main(["--url", OLD_URL, "--body-file", str(body_file),
                 "--paper-id", "1704"])
    assert rc == 0
    # rec 由 source_key 拆出：rel_path=目录、source=文件名
    assert calls["args"]["rec"] == {
        "rel_path": "语文/初中/first/2026/语文-初三(上)-202607-顺义-期末-试卷",
        "source": "语文-初三(上)-202607-顺义-期末-试卷",
    }
    assert calls["args"]["old_url"] == OLD_URL
    assert calls["args"]["paper_id"] == 1704
    assert "(1)修改后的正文。" in calls["args"]["body"]
    conn = conn_holder["conn"]
    assert conn.committed and conn.closed
    # 原地覆盖前必须备份旧正文（事故回归：无备份就没法找回中间版本）
    backups = list((tmp_path / "out" / "material_doc_backups").glob("079b71452319_*.md"))
    assert len(backups) == 1 and backups[0].read_text(encoding="utf-8") == "旧正文"

    out = capsys.readouterr().out
    result_line = [l for l in out.splitlines() if l.startswith(C.RESULT_PREFIX)][0]
    payload = json.loads(result_line[len(C.RESULT_PREFIX):])
    assert payload["oldUrl"] == OLD_URL
    assert payload["newUrl"] == "materials/chinese/newkey123456/content.md"


def test_paper_without_url_reference_rejected(monkeypatch, body_file, capsys):
    """给了 paper-id 但该卷没有题引用这个 URL → 拒绝，不动任何数据。"""
    conn_holder = {}

    def _connect(**kwargs):
        conn_holder["conn"] = FakeConn([(1704, SOURCE_KEY), (0,)])
        return conn_holder["conn"]

    monkeypatch.setattr(C, "_connect_db", _connect)
    rc = C.main(["--url", OLD_URL, "--body-file", str(body_file),
                 "--paper-id", "1704"])
    assert rc == 2
    assert not conn_holder["conn"].committed


def test_unknown_url_rejected(monkeypatch, body_file, capsys):
    conn_holder = {}

    def _connect(**kwargs):
        conn_holder["conn"] = FakeConn([None])
        return conn_holder["conn"]

    monkeypatch.setattr(C, "_connect_db", _connect)
    rc = C.main(["--url", OLD_URL, "--body-file", str(body_file)])
    assert rc == 2
    err = capsys.readouterr().err
    assert "没有找到" in err


def test_empty_body_rejected(body_file, capsys):
    body_file.write_text("   \n", encoding="utf-8")
    rc = C.main(["--url", OLD_URL, "--body-file", str(body_file)])
    assert rc == 2
    assert "为空" in capsys.readouterr().err
