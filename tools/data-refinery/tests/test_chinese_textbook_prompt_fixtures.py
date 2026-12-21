import json
from pathlib import Path
from types import SimpleNamespace

import chinese_textbook_extract as ex

FIX = Path(__file__).resolve().parent / "fixtures" / "chinese_textbook"
SRC = Path(__file__).resolve().parents[1] / "src"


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


def test_passage_prompt_defines_complete_false():
    text = (SRC / "prompts" / "chinese_passage.txt").read_text(encoding="utf-8")
    assert "complete=false" in text or "complete: false" in text
    assert "complete 只在提供的页面完整包含" in text


class _ScriptedClient:
    def __init__(self, content):
        self.content = content
        self.calls = []

    def complete_with_images(self, system, user, urls):
        self.calls.append((system, user, urls))
        return SimpleNamespace(content=self.content)


class TestFixturePipelineSeam:
    def _candidates(self, name):
        data = _parsed(name)
        sent = {p["image_page"] for p in data["pages"]}
        entries = ex.validate_toc_payload(data, sent)
        return sorted(entries, key=lambda e: e["printed_page"])

    def test_all_toc_candidates_get_multi_page_windows(self):
        for name in ("toc_9shang_ds.json", "toc_7xia_ds.json"):
            cands = self._candidates(name)
            same_page_children = 0
            for i, c in enumerate(cands):
                nxt = cands[i + 1] if i + 1 < len(cands) else None
                w = ex.window_for(c, nxt, 7, 170, ex.MAX_SPAN_PAGES)
                start = c["printed_page"] + 7
                if start > 170:
                    assert w == []
                    continue
                expected_end = min(170, start + ex.MAX_SPAN_PAGES - 1)
                if nxt is not None and nxt["printed_page"] == c["printed_page"]:
                    same_page_children += 1
                    assert w == list(range(start, expected_end + 1)), (name, c, w)
                assert len(w) > 1, (name, c, w)
            assert same_page_children > 0

    def test_shuidiao_fixture_through_extract_and_assemble(self, tmp_path, monkeypatch):
        monkeypatch.setattr(
            ex, "encode_image_data_url",
            lambda p: f"data:image/jpeg;base64,{Path(p).name}")
        cands = self._candidates("toc_9shang_ds.json")
        idx = next(i for i, c in enumerate(cands)
                   if c["title"] == "水调歌头（明月几时有）")
        cand = cands[idx]
        nxt = cands[idx + 1] if idx + 1 < len(cands) else None
        payload = _parsed("shuidiaogetou_final_ds.json")
        assert ex.validate_passage_payload(payload) == []
        client = _ScriptedClient(json.dumps(payload, ensure_ascii=False))
        pages_by_no = {n: tmp_path / f"page_{n:03d}.jpg" for n in range(65, 75)}
        got, errs, warns = ex.extract_passage(
            client, candidate=cand, next_candidate=nxt, offset=7,
            pages_by_no=pages_by_no, total_pages=170,
        )
        assert got is not None and not errs, (errs, warns)
        assert len(client.calls) == 1
        assert len(client.calls[0][2]) > 1   # 窗口包含后续页，不是 1 页
        item, aerrs, _ = ex.assemble_item(
            got,
            meta={"grade": "九年级", "semester": "上册",
                  "grade_band": "junior", "title": "统编版语文九年级上册"},
            book_name="统编版语文九年级上册", sort_order=1, candidate=cand,
        )
        assert item is not None and not aerrs, aerrs
        assert item["genre"] == "poem"
        assert "".join(s["text"] for s in item["sentences"]) == item["body"]
        assert item["key_terms"]
        assert all(isinstance(t["sentenceIndex"], int) for t in item["key_terms"])
        json.dumps(item, ensure_ascii=False)   # JSONL 兼容
