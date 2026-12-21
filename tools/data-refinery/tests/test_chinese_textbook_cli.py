import json
from pathlib import Path
from types import SimpleNamespace

import chinese_textbook_cli as cli


def _book(tmp_path: Path):
    d = tmp_path / "data" / "语文" / "初中" / "统编版" / "七年级" / "下册" / "语文七下"
    d.mkdir(parents=True)
    for n in (1, 2):
        (d / f"page_{n:03d}.jpg").write_bytes(b"\xff\xd8")
    (d / "meta.json").write_text(json.dumps({
        "classification": {"grade": "七年级", "semester": "下册",
                           "level": "初中", "title": "语文七下"}
    }, ensure_ascii=False), encoding="utf-8")
    return d


def test_parse_args_requires_exactly_one_action_and_book():
    import pytest
    with pytest.raises(SystemExit):
        cli.parse_args(["--book", "七年级 下册"])
    with pytest.raises(SystemExit):
        cli.parse_args(["--toc"])
    a = cli.parse_args(["--load", "--book", "七年级 下册"])
    assert a.load is True and a.memorize_required == 1


def test_toc_writes_candidates(tmp_path, monkeypatch):
    _book(tmp_path)
    captured = {}

    def fake_toc(client, page_items, **kw):
        captured["pages"] = [n for n, _ in page_items]
        return [{"title": "孙权劝学", "author": "《资治通鉴》", "printed_page": 20,
                 "unit": "第一单元", "uncertain": False}]

    monkeypatch.setattr(cli, "build_flash_client", lambda cfg: object())
    monkeypatch.setattr(cli, "preflight_flash", lambda client: None)
    monkeypatch.setattr(cli, "extract_toc", fake_toc)
    rc = cli.main(["--toc", "--book", "七年级 下册",
                   "--input-dir", str(tmp_path / "data"),
                   "--output-dir", str(tmp_path / "out")])
    assert rc == 0
    out = tmp_path / "out" / "语文" / "下册" / "语文七下"
    cand = json.loads((out / "candidates.json").read_text(encoding="utf-8"))
    assert cand[0]["title"] == "孙权劝学"
    assert captured["pages"] == [1, 2]


def test_extract_writes_jsonl_review_unresolved(tmp_path, monkeypatch):
    _book(tmp_path)
    out = tmp_path / "out" / "语文" / "下册" / "语文七下"
    out.mkdir(parents=True)
    (out / "candidates.json").write_text(json.dumps([
        {"title": "孙权劝学", "author": "《资治通鉴》", "printed_page": 20,
         "unit": "第一单元", "uncertain": False},
        {"title": "木兰诗", "author": "", "printed_page": 46,
         "unit": "第二单元", "uncertain": False},
    ], ensure_ascii=False), encoding="utf-8")

    monkeypatch.setattr(cli, "build_flash_client", lambda cfg: object())
    monkeypatch.setattr(cli, "preflight_flash", lambda client: None)
    monkeypatch.setattr(cli, "calibrate_offset", lambda client, page_items: 7)

    def fake_extract(client, **kw):
        if kw["candidate"]["title"] == "木兰诗":
            return None, ["正文未完整且已达最大页数"], []
        return {"found": True, "author": "《资治通鉴》", "dynasty": "宋",
                "genre": "prose", "form": "wen",
                "body": "初，权谓吕蒙曰：“卿今当涂掌事，不可不学！”",
                "sentences": [{"text": "初，权谓吕蒙曰：“卿今当涂掌事，不可不学！”",
                               "translation": "当初，孙权对吕蒙说：“你现在掌权管事，不能不学习！”"}],
                "key_terms": [{"term": "当涂", "gloss": "当权，掌权。"}],
                "full_translation": "当初，孙权对吕蒙说：“你现在掌权管事，不能不学习！”",
                "source_pages": [27], "complete": True, "uncertain": False, "notes": ""}, [], []

    monkeypatch.setattr(cli, "extract_passage", fake_extract)
    rc = cli.main(["--extract", "--book", "七年级 下册",
                   "--input-dir", str(tmp_path / "data"),
                   "--output-dir", str(tmp_path / "out")])
    assert rc == 0
    rows = [json.loads(l) for l in (out / "语文七下.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    assert len(rows) == 1 and rows[0]["work_title"] == "孙权劝学"
    assert rows[0]["genre"] == "prose"
    assert rows[0]["key_terms"][0]["sentenceIndex"] == 0
    assert "木兰诗" in (out / "语文七下-unresolved.md").read_text(encoding="utf-8")


def test_load_defaults_memorize_1_and_skips_existing(tmp_path, monkeypatch):
    _book(tmp_path)
    out = tmp_path / "out" / "语文" / "下册" / "语文七下"
    out.mkdir(parents=True)
    row = {"work_title": "孙权劝学", "author": "《资治通鉴》", "dynasty": "宋",
           "body": "初，权谓吕蒙曰。", "genre": "prose", "semester": "下册",
           "grade_band": "junior", "grade": "七年级", "_sort_order": 1,
           "source_ref": "语文七下 第一单元", "verified": 1,
           "key_terms": [], "sentences": [{"text": "初，权谓吕蒙曰。", "translation": "x"}],
           "full_translation": "x"}
    (out / "语文七下.jsonl").write_text(json.dumps(row, ensure_ascii=False) + "\n", encoding="utf-8")
    calls = {}

    class FakeDictLoader:
        def __init__(self, *a):
            pass

        def load_passages(self, items, **kw):
            calls["dict"] = kw
            calls["items"] = items
            return {"passages_upserted": 1, "skipped_existing": []}

        def close(self):
            pass

    class FakeInterpLoader:
        def __init__(self, *a):
            pass

        def load_passages(self, items):
            calls["interp_items"] = items
            return {"updated": len(items), "skipped": [], "warnings": []}

        def close(self):
            pass

    monkeypatch.setattr(cli, "DictationLoader", FakeDictLoader)
    monkeypatch.setattr(cli, "InterpretationLoader", FakeInterpLoader)
    rc = cli.main(["--load", "--book", "七年级 下册",
                   "--input-dir", str(tmp_path / "data"),
                   "--output-dir", str(tmp_path / "out")])
    assert rc == 0
    assert calls["dict"]["default_memorize_required"] == 1
    assert calls["dict"]["write_genre"] is True
    assert calls["dict"]["skip_existing"] is True
    assert calls["dict"]["normalize_title_match"] is True
    assert len(calls["interp_items"]) == 1


def test_load_filters_normalized_skipped_items_before_interpretation(tmp_path, monkeypatch):
    _book(tmp_path)
    out = tmp_path / "out" / "语文" / "下册" / "语文七下"
    out.mkdir(parents=True)
    row = {"work_title": "水调歌头（明月几时有）", "author": "苏轼", "dynasty": "宋",
           "body": "明月几时有。", "genre": "poem", "semester": "下册",
           "grade_band": "junior", "grade": "七年级", "_sort_order": 1,
           "source_ref": "语文七下 第一单元", "verified": 1,
           "key_terms": [], "sentences": [{"text": "明月几时有。", "translation": "x"}],
           "full_translation": "x"}
    other = {**row, "work_title": "孙权劝学", "genre": "prose"}
    (out / "语文七下.jsonl").write_text(
        "\n".join(json.dumps(x, ensure_ascii=False) for x in (row, other)) + "\n",
        encoding="utf-8")
    calls = {}

    class FakeDictLoader:
        def __init__(self, *a):
            pass

        def load_passages(self, items, **kw):
            return {"passages_upserted": 1,
                    "skipped_existing": [("水调歌头（明月几时有）", "下册")]}

        def close(self):
            pass

    class FakeInterpLoader:
        def __init__(self, *a):
            pass

        def load_passages(self, items):
            calls["interp_items"] = items
            return {"updated": len(items), "skipped": [], "warnings": []}

        def close(self):
            pass

    monkeypatch.setattr(cli, "DictationLoader", FakeDictLoader)
    monkeypatch.setattr(cli, "InterpretationLoader", FakeInterpLoader)
    rc = cli.main(["--load", "--book", "七年级 下册",
                   "--input-dir", str(tmp_path / "data"),
                   "--output-dir", str(tmp_path / "out")])
    assert rc == 0
    assert [it["work_title"] for it in calls["interp_items"]] == ["孙权劝学"]
