import json
from pathlib import Path
from types import SimpleNamespace

import pytest

import chinese_textbook_extract as ex


@pytest.fixture(autouse=True)
def _stub_image_encoding(monkeypatch):
    # 这些单测只验证请求编排，不读真实图片；把编码替换成文件名，避免构造假的 /tmp 图片
    monkeypatch.setattr(ex, "encode_image_data_url", lambda p: f"data:image/jpeg;base64,{Path(p).name}")


class _FakeFlash:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def complete_with_images(self, system, user, urls):
        self.calls.append((system, user, urls))
        if not self.responses:
            raise AssertionError("没有更多脚本化响应")
        r = self.responses.pop(0)
        if isinstance(r, Exception):
            raise r
        return SimpleNamespace(content=r)


def _page_items(ns):
    return [(n, Path(f"/tmp/page_{n:03d}.jpg")) for n in ns]


def test_batch_defaults_allow_five_to_six_images():
    assert ex.TOC_BATCH_PAGES >= 5
    assert ex.MAX_SPAN_PAGES >= 6


def test_extract_toc_filters_ancient_and_dedupes():
    payload = {"pages": [{"image_page": 4, "is_toc": True, "entries": [
        {"title": "1 岳阳楼记", "author": "范仲淹", "printed_page": 50,
         "unit": "第三单元", "is_ancient": True},
        {"title": "现代诗", "author": "某人", "printed_page": 51,
         "unit": "第一单元", "is_ancient": False},
        {"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
         "unit": "第三单元", "is_ancient": True},
    ]}]}
    client = _FakeFlash([json.dumps(payload, ensure_ascii=False)])
    got = ex.extract_toc(client, _page_items([4]))
    assert got == [{"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
                    "unit": "第三单元", "uncertain": False}]
    assert len(client.calls) == 1


def test_extract_toc_batches_and_requires_all_pages_reported():
    def p(page, entries=None):
        return {"image_page": page, "is_toc": bool(entries), "entries": entries or []}
    r1 = {"pages": [p(4, [{"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
                            "unit": "第三单元", "is_ancient": True}]), p(5)]}
    r2 = {"pages": [p(6), p(7, [{"title": "水调歌头", "author": "苏轼", "printed_page": 58,
                                 "unit": "第三单元", "is_ancient": True}])]}
    r_all = {"pages": [p(4, [{"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
                              "unit": "第三单元", "is_ancient": True}]), p(5), p(6),
                       p(7, [{"title": "水调歌头", "author": "苏轼", "printed_page": 58,
                              "unit": "第三单元", "is_ancient": True}])]}
    client = _FakeFlash([json.dumps(r_all, ensure_ascii=False)])
    got = ex.extract_toc(client, _page_items([4, 5, 6, 7]), batch_size=4)
    assert [x["title"] for x in got] == ["岳阳楼记", "水调歌头"]
    assert len(client.calls) == 1

    client2 = _FakeFlash([json.dumps(r1, ensure_ascii=False), json.dumps(r2, ensure_ascii=False)])
    got2 = ex.extract_toc(client2, _page_items([4, 5, 6, 7]), batch_size=2)
    assert len(got2) == 2 and len(client2.calls) == 2


def test_validate_toc_payload_rejects_missing_page():
    data = {"pages": [{"image_page": 4, "is_toc": False, "entries": []}]}
    with pytest.raises(ValueError, match="image_page|图片页"):
        ex.validate_toc_payload(data, {4, 5})


def test_validate_toc_payload_ignores_malformed_non_ancient_entries():
    data = {"pages": [{"image_page": 4, "is_toc": True, "entries": [
        {"title": "写作", "printed_page": None, "is_ancient": False},
    ]}]}
    assert ex.validate_toc_payload(data, {4}) == []


def test_offset_mode():
    assert ex.offset_mode([(20, 13), (70, 63), (120, 113)]) == 7
    assert ex.offset_mode([(20, 13)]) == 7          # 一个可读样本即可
    assert ex.offset_mode([(20, 13), (70, 60)]) is None  # 多个样本冲突时仍拒绝


def test_select_offset_sample_pages_distinct_and_inside():
    assert ex.select_offset_sample_pages(list(range(1, 187))) == [47, 94, 140]


def test_calibrate_offset_reads_footer_page_numbers():
    raw = json.dumps({"pages": [
        {"image_page": 47, "printed_page": 40, "readable": True},
        {"image_page": 94, "printed_page": 87, "readable": True},
        {"image_page": 140, "printed_page": 133, "readable": True},
    ]})
    client = _FakeFlash([raw])
    pages = _page_items(list(range(1, 187)))
    assert ex.calibrate_offset(client, pages) == 7


def test_calibrate_offset_single_readable_page_is_enough():
    raw = json.dumps({"pages": [
        {"image_page": 47, "printed_page": 40, "readable": True},
        {"image_page": 94, "printed_page": None, "readable": False},
        {"image_page": 140, "printed_page": None, "readable": False},
    ]})
    client = _FakeFlash([raw])
    pages = _page_items(list(range(1, 187)))
    assert ex.calibrate_offset(client, pages) == 7


def test_calibrate_offset_unreliable_requires_manual_offset():
    raw = json.dumps({"pages": [
        {"image_page": 47, "printed_page": 40, "readable": True},
        {"image_page": 94, "printed_page": 90, "readable": True},
        {"image_page": 140, "printed_page": None, "readable": False},
    ]})
    client = _FakeFlash([raw])
    with pytest.raises(ValueError, match="--offset"):
        ex.calibrate_offset(client, _page_items(list(range(1, 187))))


def _good_payload(**over):
    p = {
        "found": True, "work_title": "岳阳楼记", "author": "范仲淹", "dynasty": "宋",
        "genre": "prose", "form": "wen",
        "body": "庆历四年春，滕子京谪守巴陵郡。越明年，政通人和。",
        "sentences": [
            {"text": "庆历四年春，滕子京谪守巴陵郡。", "translation": "庆历四年的春天，滕子京被贬到巴陵郡做太守。"},
            {"text": "越明年，政通人和。", "translation": "到了第二年，政事顺利，百姓和乐。"},
        ],
        "key_terms": [{"term": "谪守", "gloss": "因罪贬谪流放，出任外官。"}],
        "full_translation": "庆历四年的春天，滕子京被贬到巴陵郡做太守。到了第二年，政事顺利，百姓和乐。",
        "source_pages": [57], "complete": True, "uncertain": False, "notes": "",
    }
    p.update(over)
    return p


def test_validate_passage_payload_accepts_complete_payload():
    assert ex.validate_passage_payload(_good_payload()) == []


def test_validate_passage_payload_detects_sentence_join_mismatch():
    bad = _good_payload(sentences=[{"text": "庆历四年春，滕子京谪守巴陵郡！", "translation": "x"}])
    assert any("拼接" in e for e in ex.validate_passage_payload(bad))


def test_validate_passage_payload_rejects_bad_genre_and_missing_translation():
    bad = _good_payload(genre="shi")
    bad["sentences"][0]["translation"] = ""
    errs = ex.validate_passage_payload(bad)
    assert any("genre" in e for e in errs) and any("translation" in e or "译文" in e for e in errs)


def test_window_for_respects_next_candidate_and_max_span():
    c = {"printed_page": 50}
    nxt = {"printed_page": 53}
    assert ex.window_for(c, nxt, 7, 170) == [57, 58, 59, 60]
    assert ex.window_for(c, None, 7, 170, max_span=3) == [57, 58, 59]
    assert ex.window_for(c, None, 7, 58) == [57, 58]


def test_window_for_same_page_next_candidate_uses_full_span():
    # 组合标题（如 词四首）共享 printed_page：下一篇同页不能把窗口压成 1 页
    assert ex.window_for({"printed_page": 58}, {"printed_page": 58}, 7, 170) == [
        65, 66, 67, 68, 69, 70
    ]


def test_extract_passage_retries_with_validation_error_then_succeeds():
    first = _good_payload(sentences=[
        {"text": "庆历四年春，滕子京谪守巴陵郡！", "translation": "x"}])
    client = _FakeFlash([
        json.dumps(first, ensure_ascii=False),
        json.dumps(_good_payload(), ensure_ascii=False),
    ])
    payload, errs, warns = ex.extract_passage(
        client, candidate={"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50},
        next_candidate=None, offset=7, pages_by_no={57: Path("/tmp/57.jpg")},
        total_pages=170, max_span=1,
    )
    assert payload is not None and not errs
    assert len(client.calls) == 2
    assert "未通过校验" in client.calls[1][1]


def test_extract_passage_extends_window_when_incomplete():
    incomplete = _good_payload(complete=False)
    client = _FakeFlash([
        json.dumps(incomplete, ensure_ascii=False),
        json.dumps(_good_payload(), ensure_ascii=False),
    ])
    payload, errs, _ = ex.extract_passage(
        client, candidate={"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50},
        next_candidate={"title": "醉翁亭记", "printed_page": 53}, offset=7,
        pages_by_no={n: Path(f"/tmp/{n}.jpg") for n in (57, 58, 59, 60, 61)},
        total_pages=170, max_span=6,
    )
    assert payload is not None and not errs
    assert len(client.calls) == 2
    assert len(client.calls[0][2]) == 4   # 首次按下一篇边界发 57-60
    assert len(client.calls[1][2]) == 5   # complete=false 后扩到 61


def test_extract_passage_fails_closed_when_uncertain():
    client = _FakeFlash([json.dumps(_good_payload(uncertain=True, notes="字迹模糊"), ensure_ascii=False)])
    payload, errs, _ = ex.extract_passage(
        client, candidate={"title": "岳阳楼记", "printed_page": 50},
        next_candidate=None, offset=7, pages_by_no={57: Path("/tmp/57.jpg")},
        total_pages=170, max_span=1,
    )
    assert payload is None and any("不确定" in e or "字迹模糊" in e for e in errs)


def test_assemble_item_attributes_terms_and_builds_loader_shape():
    item, errs, warns = ex.assemble_item(
        _good_payload(),
        meta={"grade": "九年级", "semester": "上册", "grade_band": "junior", "title": "统编版语文九年级上册"},
        book_name="统编版语文九年级上册", sort_order=1,
        candidate={"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
                   "unit": "第三单元", "uncertain": False},
    )
    assert not errs, errs
    assert item["genre"] == "prose"
    assert "memorize_required" not in item  # 默认值由 loader 负责，JSONL 不写
    assert item["key_terms"] == [
        {"term": "谪守", "gloss": "因罪贬谪流放，出任外官。", "src": "textbook", "sentenceIndex": 0}
    ]
    assert len(item["sentences"]) == 2 and item["full_translation"]
    assert item["source_ref"] == "统编版语文九年级上册 第三单元"
    assert item["semester"] == "上册" and item["grade"] == "九年级"
