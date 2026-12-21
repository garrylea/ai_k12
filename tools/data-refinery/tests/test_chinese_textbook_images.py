import base64
import io
import json
from pathlib import Path

import pytest
from PIL import Image

from chinese_textbook_images import (
    encode_image_data_url, find_book_dir, list_image_pages, read_book_meta,
)


def _make_book(root: Path, rel: str, name: str = "书", meta: dict | None = None):
    d = root / rel / name
    d.mkdir(parents=True, exist_ok=True)
    for i in (2, 1, 10):
        (d / f"page_{i:03d}.jpg").write_bytes(b"\xff\xd8" + bytes([i]))
    if meta is not None:
        (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return d


def test_find_book_dir_by_keyword_tokens(tmp_path):
    _make_book(tmp_path, "语文/初中/统编版/七年级/下册")
    found = find_book_dir(tmp_path, "七年级 下册")
    assert found is not None and found.name == "书"


def test_find_book_dir_ignores_other_subjects(tmp_path):
    _make_book(tmp_path, "数学/初中/人教版/七年级/下册", name="数学书")
    _make_book(tmp_path, "语文/初中/统编版/七年级/下册", name="语文书")
    found = find_book_dir(tmp_path, "七年级 下册", subject="语文")
    assert found.name == "语文书"


def test_find_book_dir_multiple_hits_requires_more_specific(tmp_path):
    _make_book(tmp_path, "语文/初中/统编版/七年级/下册", name="甲")
    _make_book(tmp_path, "语文/初中/统编版/七年级/上册", name="乙")
    with pytest.raises(ValueError, match="匹配到多本|多本"):
        find_book_dir(tmp_path, "七年级")


def test_list_image_pages_numeric_order(tmp_path):
    d = _make_book(tmp_path, "语文/七下")
    pages = list_image_pages(d)
    assert [n for n, _ in pages] == [1, 2, 10]


def test_read_book_meta_maps_level_to_grade_band(tmp_path):
    d = _make_book(tmp_path, "语文/七下", meta={
        "classification": {"grade": "七年级", "semester": "下册",
                           "level": "初中", "title": "语文七年级下册"}
    })
    meta = read_book_meta(d)
    assert meta == {"grade": "七年级", "semester": "下册",
                    "grade_band": "junior", "title": "语文七年级下册"}


def test_encode_image_data_url_downscales_to_jpeg(tmp_path):
    p = tmp_path / "page_001.jpg"
    Image.new("RGB", (1000, 1400), (255, 255, 255)).save(p, format="JPEG", quality=95)
    raw_size = p.stat().st_size

    url = encode_image_data_url(p)
    assert url.startswith("data:image/jpeg;base64,")
    decoded = base64.b64decode(url.split(",", 1)[1])
    out = Image.open(io.BytesIO(decoded))
    assert out.size == (600, 840)          # 60% 分辨率
    assert len(decoded) < raw_size         # 码率下降


def test_prompt_files_exist_and_require_json():
    base = Path(__file__).resolve().parents[1] / "src" / "prompts"
    for name in ("chinese_toc", "chinese_passage", "chinese_page_number"):
        text = (base / f"{name}.txt").read_text(encoding="utf-8")
        assert "JSON" in text
