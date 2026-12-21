import json
from pathlib import Path

import chinese_textbook_extract as ex

FIX = Path(__file__).resolve().parent / "fixtures" / "chinese_textbook"


def _parsed(name: str) -> dict:
    raw = json.loads((FIX / name).read_text(encoding="utf-8"))
    return raw["parsed"]


def test_toc_9shang_fixture_has_24_ancient_entries():
    data = _parsed("toc_9shang_ds.json")
    sent = {p["image_page"] for p in data["pages"]}
    got = ex.validate_toc_payload(data, sent)
    entries = [
        e for p in data["pages"] if p.get("is_toc")
        for e in (p.get("entries") or []) if e.get("is_ancient") is True
    ]
    assert len(entries) == 24
    assert any(e["title"] == "沁园春·雪" and e["printed_page"] == 3 for e in entries)


def test_toc_7xia_fixture_has_19_ancient_entries_and_expands_groups():
    data = _parsed("toc_7xia_ds.json")
    entries = [
        e for p in data["pages"] if p.get("is_toc")
        for e in (p.get("entries") or []) if e.get("is_ancient") is True
    ]
    titles = [e["title"] for e in entries]
    assert len(entries) == 19
    assert "木兰诗" in titles and "陋室铭" in titles and "爱莲说" in titles
    assert "泊秦淮" in titles and "约客" in titles


def test_passage_fixture_format_and_content_regressions():
    shuidiao = _parsed("shuidiaogetou_final_ds.json")
    assert ex.validate_passage_payload(shuidiao) == []
    assert len(ex.normalize_body(shuidiao["body"])) == 114
    assert len(shuidiao["key_terms"]) == 9

    yueyang = _parsed("yueyanglouji_temp0_ds.json")
    assert ex.validate_passage_payload(yueyang) == []
    assert len(ex.normalize_body(yueyang["body"])) == 446
    assert "日星隐曜" in ex.normalize_body(yueyang["body"])
    assert len(yueyang["key_terms"]) == 49

    shiwu = _parsed("shiwucongjunzheng4_ds.json")
    assert ex.validate_passage_payload(shiwu) == []
    body = ex.normalize_body(shiwu["body"])
    assert "舂谷持作饭" in body and "不知饴阿谁" in body
    assert len(shiwu["key_terms"]) == 12

    sunquan = _parsed("sunquanquanxue4_ds.json")
    assert ex.validate_passage_payload(sunquan) == []
    joined = "".join(s["text"] for s in sunquan["sentences"])
    assert ex.normalize_body(joined) == ex.normalize_body(sunquan["body"])
    assert sunquan["genre"] == "prose" and sunquan["form"] == "wen"
