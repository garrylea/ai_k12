"""语文古诗文课本图片管线：找课本目录、读 meta、按页序列图片、编码 data URL。"""

from __future__ import annotations

import base64
import io
import json
from pathlib import Path

from PIL import Image

from scope_filter import match_keyword

_LEVEL_TO_BAND = {"小学": "primary", "初中": "junior", "高中": "senior"}
#: deepseek-flash 上下文 1M，一次可放 5–6 张图；发图前统一降采样到 60% 并转 JPEG q60，
#: 降低码率（原图约 1303×1842、几百 KB，缩放后约 780×1105）。
IMAGE_SCALE = 0.6
JPEG_QUALITY = 60


def find_book_dir(input_root: Path | str, book: str, subject: str = "语文") -> Path:
    """在 crawler 素材根下找含 page_*.jpg 的课本目录；book 用关键词分词匹配相对路径。"""
    root = Path(input_root)
    hits: list[Path] = []
    for d in sorted(root.rglob("*")):
        if not d.is_dir() or not list(d.glob("page_*.jpg")):
            continue
        rel = d.relative_to(root)
        if subject and rel.parts and rel.parts[0] != subject:
            continue
        if match_keyword(rel, book):
            hits.append(d)
    if not hits:
        raise FileNotFoundError(f"在 {root}/{subject} 下没有找到含 page_*.jpg 的课本：{book}")
    if len(hits) > 1:
        exact = [d for d in hits if d.relative_to(root).as_posix().casefold() == book.casefold()]
        if len(exact) == 1:
            return exact[0]
        names = "；".join(d.relative_to(root).as_posix() for d in hits[:8])
        raise ValueError(f"匹配到多本课本：{names}；请把 --book/--file 写得更具体")
    return hits[0]


def list_image_pages(book_dir: Path) -> list[tuple[int, Path]]:
    """返回按图片页序号升序的 [(页序号, 图片路径)]。"""
    out: list[tuple[int, Path]] = []
    for p in book_dir.glob("page_*.jpg"):
        digits = "".join(c for c in p.stem if c.isdigit())
        if digits:
            out.append((int(digits), p))
    return sorted(out, key=lambda pair: pair[0])


def read_book_meta(book_dir: Path) -> dict:
    """读课本 meta.json → {grade, semester, grade_band, title}。"""
    meta_path = book_dir / "meta.json"
    if not meta_path.exists():
        raise FileNotFoundError(f"课本缺少 meta.json：{meta_path}")
    data = json.loads(meta_path.read_text(encoding="utf-8"))
    cls = data.get("classification") or {}
    return {
        "grade": str(cls.get("grade") or "").strip(),
        "semester": str(cls.get("semester") or "").strip(),
        "grade_band": _LEVEL_TO_BAND.get(str(cls.get("level") or "").strip(), "junior"),
        "title": str(cls.get("title") or book_dir.name).strip(),
    }


def encode_image_data_url(path: Path) -> str:
    """整页图片降采样到 60%、转 JPEG q60 再编码 data URL（降低发给 deepseek-flash 的码率）。"""
    with Image.open(path) as im:
        rgb = im.convert("RGB")
        small = rgb.resize(
            (max(1, int(rgb.width * IMAGE_SCALE)), max(1, int(rgb.height * IMAGE_SCALE))),
            Image.LANCZOS,
        )
        buf = io.BytesIO()
        small.save(buf, format="JPEG", quality=JPEG_QUALITY, optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"
