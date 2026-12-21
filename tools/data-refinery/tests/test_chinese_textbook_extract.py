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
    assert ex.offset_mode([(20, 13), (70, 60)]) is None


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


def test_calibrate_offset_unreliable_requires_manual_offset():
    raw = json.dumps({"pages": [
        {"image_page": 47, "printed_page": 40, "readable": True},
        {"image_page": 94, "printed_page": None, "readable": False},
        {"image_page": 140, "printed_page": None, "readable": False},
    ]})
    client = _FakeFlash([raw])
    with pytest.raises(ValueError, match="--offset"):
        ex.calibrate_offset(client, _page_items(list(range(1, 187))))
