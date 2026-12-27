"""import_cli --add 追加自建题：参数校验、目标选择确认、阶段装配。"""

from pathlib import Path

import pytest

import import_cli
from import_cli import (
    _filter_add_candidates, _resolve_add_target, load_argv, parse_args,
)


class FakeStdin:
    def __init__(self, tty: bool, lines=()):
        self._tty = tty
        self._lines = iter(lines)

    def isatty(self):
        return self._tty

    def readline(self):
        return next(self._lines, "")


def _add_args(kw="自建专项题1", extra=()):
    return parse_args(["--file", "自建专项题2", "--self-built",
                       "--add", kw, *extra])


def test_add_requires_self_built_and_file():
    with pytest.raises(SystemExit):
        parse_args(["--file", "自建专项题2", "--add", "自建专项题1"])
    with pytest.raises(SystemExit):
        parse_args(["--file", "自建专项题2", "--self-built", "--add", " "])
    with pytest.raises(SystemExit):
        parse_args(["--files", "自建专项题2", "--self-built", "--add", "自建专项题1"])
    for flag in (
        ["--preview"], ["--answers", "x.md"], ["--fix-only"],
        ["--cards-only"], ["--questions-only"], ["--reload-paper"],
        ["--chinese-passages"],
    ):
        with pytest.raises(SystemExit):
            parse_args(["--file", "x", "--self-built", "--add", "卷", *flag])


def test_add_args_parse_ok():
    args = _add_args()
    assert args.add == "自建专项题1"
    assert args.self_built is True
    assert args.file == "自建专项题2"


def test_load_argv_add_branch_uses_append_paper_id():
    args = _add_args()
    args._add_paper_id = 123
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    argv = load_argv(args)
    assert "--append-paper-id" in argv
    assert argv[argv.index("--append-paper-id") + 1] == "123"
    assert "--file-exact" in argv
    assert "数学/初中/自建题/自建专项题2" in argv
    assert "--load-cards" not in argv


def test_filter_add_candidates_tokens_nfkc():
    rows = [
        (1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5),
        (2, "初二 力学专项", "物理/初中/自建题/力学(一)", 3),
        (3, "自建专项题10", "数学/初中/自建题/自建专项题10", 2),
    ]
    assert [r[0] for r in _filter_add_candidates(rows, "自建专项题1")] == [1, 3]
    assert [r[0] for r in _filter_add_candidates(rows, "力学（一）")] == [2]
    assert _filter_add_candidates(rows, "不存在") == []


def _patch_rows(monkeypatch, rows):
    monkeypatch.setattr(import_cli, "_papers_for_subject",
                        lambda cfg, code: rows)


def test_resolve_target_zero_candidates(capsys, monkeypatch):
    _patch_rows(monkeypatch, [(1, "别的卷", "数学/初中/x", 2)])
    args = _add_args("没有这个卷")
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    assert _resolve_add_target(args, object()) is None
    out = capsys.readouterr().out
    assert "没有匹配到" in out


def test_resolve_target_single_requires_y(capsys, monkeypatch):
    _patch_rows(monkeypatch, [(1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5)])
    args = _add_args()
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(True, ["n\n"]))
    assert _resolve_add_target(args, object()) is None
    out = capsys.readouterr().out
    assert "未追加" in out

    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(True, ["y\n"]))
    assert _resolve_add_target(args, object()) == 1
    out = capsys.readouterr().out
    assert "确认追加" in out


def test_resolve_target_single_non_tty_refuses(capsys, monkeypatch):
    _patch_rows(monkeypatch, [(1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5)])
    args = _add_args()
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(False, []))
    assert _resolve_add_target(args, object()) is None
    assert "非交互终端无法确认" in capsys.readouterr().out


def test_resolve_target_multi_choose(capsys, monkeypatch):
    _patch_rows(monkeypatch, [
        (1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5),
        (2, "自建专项题10", "数学/初中/自建题/自建专项题10", 2),
    ])
    args = _add_args()
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin",
                        FakeStdin(True, ["x\n", "2\n", "y\n"]))
    assert _resolve_add_target(args, object()) == 2
    out = capsys.readouterr().out
    assert "命中 2 份试卷" in out and "请输入 1–2" in out


def test_resolve_target_multi_non_tty_refuses(capsys, monkeypatch):
    _patch_rows(monkeypatch, [
        (1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5),
        (2, "自建专项题10", "数学/初中/自建题/自建专项题10", 2),
    ])
    args = _add_args()
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(False, []))
    assert _resolve_add_target(args, object()) is None
    assert "非交互终端无法选择" in capsys.readouterr().out


def test_resolve_target_dry_run_no_confirm(capsys, monkeypatch):
    _patch_rows(monkeypatch, [(1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5)])
    args = _add_args(extra=["--dry-run"])
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(False, []))
    assert _resolve_add_target(args, object()) == 1
    out = capsys.readouterr().out
    assert "[dry-run]" in out and "确认追加" not in out


def test_resolve_target_dry_run_multi_refuses(capsys, monkeypatch):
    _patch_rows(monkeypatch, [
        (1, "自建专项题1", "数学/初中/自建题/自建专项题1", 5),
        (2, "自建专项题10", "数学/初中/自建题/自建专项题10", 2),
    ])
    args = _add_args(extra=["--dry-run"])
    args._resolved_rel = "数学/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(True, ["1\n"]))
    assert _resolve_add_target(args, object()) is None
    assert "非交互终端无法选择" in capsys.readouterr().out


def test_resolve_target_unknown_subject_is_not_math(capsys, monkeypatch):
    called = []
    monkeypatch.setattr(import_cli, "_papers_for_subject",
                        lambda cfg, code: called.append(code) or [])
    args = _add_args()
    args._resolved_rel = "未知学科/初中/自建题/自建专项题2"
    monkeypatch.setattr(import_cli.sys, "stdin", FakeStdin(True, ["y\n"]))
    assert _resolve_add_target(args, object()) is None
    assert called == []
    out = capsys.readouterr().out
    assert "无法从路径推导" in out and "数学" not in out


def _stub_pipeline(monkeypatch, captured):
    calls = []

    def rec(name):
        def fn(argv=None):
            calls.append((name, argv))
            return 0
        return fn

    for name in ("extract_main", "publish_main", "db_loader_main",
                 "paper_meta_main"):
        monkeypatch.setattr(import_cli, name, rec(name))
    for entry in ("_section_map_entry", "_model_tags_entry", "_scan_entry",
                  "_fix_entry", "_apply_entry"):
        monkeypatch.setattr(import_cli, entry,
                            lambda args, n=entry: rec(n))

    def resolve_target(args, cfg):
        captured.append(args)
        return 77

    monkeypatch.setattr(import_cli, "_resolve_add_target", resolve_target)
    monkeypatch.setattr(import_cli, "_collect_candidates",
                        lambda cfg: ([Path("数学/初中/自建题/自建专项题2")], []))
    return calls


def test_add_stage_assembly_skips_meta_sections_review(monkeypatch):
    captured = []
    calls = _stub_pipeline(monkeypatch, captured)
    rc = import_cli.main(["--file", "自建专项题2", "--self-built",
                          "--add", "自建专项题1"])
    assert rc == 0
    names = [c[0] for c in calls]
    assert "extract_main" in names and "publish_main" in names
    assert "db_loader_main" in names
    assert "paper_meta_main" not in names
    assert "_section_map_entry" not in names
    assert "_scan_entry" not in names and "_fix_entry" not in names
    assert "_apply_entry" not in names
    load_argv_called = dict(calls)["db_loader_main"]
    assert "--append-paper-id" in load_argv_called
    assert load_argv_called[load_argv_called.index("--append-paper-id") + 1] == "77"
    assert "--load-cards" not in load_argv_called
    assert captured[0]._resolved_paper_id == 77
    assert captured[0]._add_paper_id == 77


def test_add_skip_load_does_not_resolve_target(monkeypatch):
    captured = []
    calls = _stub_pipeline(monkeypatch, captured)
    rc = import_cli.main(["--file", "自建专项题2", "--self-built",
                          "--add", "自建专项题1", "--skip-load"])
    assert rc == 0
    names = [c[0] for c in calls]
    assert names == ["extract_main", "publish_main"]
    assert captured == []


def test_add_dry_run_skips_load_stage(monkeypatch, capsys):
    captured = []
    calls = _stub_pipeline(monkeypatch, captured)
    rc = import_cli.main(["--file", "自建专项题2", "--self-built",
                          "--add", "自建专项题1", "--dry-run"])
    assert rc == 0
    names = [c[0] for c in calls]
    assert "extract_main" in names and "publish_main" in names
    assert "db_loader_main" not in names
    assert "paper_meta_main" not in names
    assert "跳过入库阶段" in capsys.readouterr().out
