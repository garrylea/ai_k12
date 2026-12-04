"""import_cli --preview 参数装配与互斥校验（不跑真实转换）。"""

from pathlib import Path
from types import SimpleNamespace

import pytest

from import_cli import (_print_no_match, extract_argv, meta_argv, parse_args)
from scope_filter import build_scope


def _args(*argv):
    return parse_args(list(argv))


def test_preview_forces_extract_dry_run():
    args = _args("--file", "某卷", "--preview")
    assert "--dry-run" in extract_argv(args)
    assert args.preview is True


def test_dry_run_still_forwarded():
    args = _args("--file", "某卷", "--dry-run")
    assert "--dry-run" in extract_argv(args)


def test_preview_rejects_dry_run():
    with pytest.raises(SystemExit):
        _args("--file", "某卷", "--preview", "--dry-run")


def test_preview_rejects_fix_only():
    with pytest.raises(SystemExit):
        _args("--preview", "--fix-only")


def test_self_built_requires_file():
    with pytest.raises(SystemExit):
        _args("--self-built")


def test_self_built_forwarded_to_extract_and_meta():
    args = _args("--file", "自建专项题1", "--self-built")
    assert "--self-built" in extract_argv(args)
    assert "--self-built" in meta_argv(args)


def test_self_built_rejects_cards_only():
    with pytest.raises(SystemExit):
        _args("--file", "自建专项题1", "--self-built", "--cards-only")


def test_no_match_self_built_lists_self_built_candidates(capsys):
    """--self-built 0 命中时列出「自建」候选，避免 专题/专项 一字之差翻 728 份。"""
    args = SimpleNamespace(file="自建专题1", self_built=True,
                           subject=None, stage=None, term=None, year=None)
    _print_no_match(args, build_scope(), [Path("数学/初中/自建题/自建专项题1")])
    out = capsys.readouterr().out
    assert "自建卷候选" in out
    assert "数学/初中/自建题/自建专项题1" in out
