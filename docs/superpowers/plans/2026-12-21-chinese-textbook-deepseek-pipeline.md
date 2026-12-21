# 语文古诗文课本图片直读（deepseek-flash）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 `import_cli.py --chinese-passages` 作为唯一总入口，把已下载的语文课本扫描页直接交给 deepseek-flash，一次输出「目录候选 → 正文 + 课下注释重点字词 + 逐句译文 + 整篇译文 → chinese_passages 入库」，不再经过 MinerU / Markdown。

**Architecture:** `import_cli.py` 只做参数校验与阶段编排；新增 `chinese_textbook_cli.py` 提供 `--toc / --extract / --load` 三个子步骤，分别调用 `chinese_textbook_images.py`（找课本/读 meta/取图片）、`chinese_textbook_client.py`（deepseek-flash 客户端 + 图片预检 + JSON 解析）、`chinese_textbook_extract.py`（目录/页码偏移/正文与字词译文提取/校验/组装），入库复用并小改 `dictation_loader.py`（新增默认必背=1、写 genre、跳过已有）与 `interpretation_loader.py`（只更新三列内容）。旧 `dictation_locate.py` / `dictation_slice.py` / `dictation_repair.py` 及旧 prompt 全部保留，不删不改。

**Tech Stack:** Python 3、pytest、pymysql、PIL、现有 `llm.py` 的 `complete_with_images`、复用 `interpretation_split.py` / `interpretation_check.py` / `dictation_check.py` / `interpretation_loader.py`。

## Global Constraints

- **旧脚本不删**：`dictation_locate.py`、`dictation_slice.py`、`dictation_repair.py`、`prompts/dictation_locate.txt`、`prompts/dictation_identity.txt`、`prompts/dictation_repair.txt` 及对应旧测试原样保留；本次只新增文件，旧 `dictation_cli.py` 不改（体裁标定/旧入口暂留）。
- **唯一总入口**：用户面向的正式入口是 `python src/import_cli.py --chinese-passages ...`；`import_cli.py` 内只解析参数与按顺序调用 `chinese_textbook_cli.main()`，具体逻辑都在子脚本/模块。
- **只导显式指定的新课本**：`--chinese-passages` 必须带 `--file` 或 `--files`（如 `--subject 语文 --term 下册 --file "七年级"`）；不传范围直接报错。默认按 `(work_title, semester)` 跳过数据库中已有篇目，只有显式 `--overwrite-existing` 才更新已有行（保护已在库的九上/九下）。
- **模型口径**：使用现有 `LLMClient.complete_with_images` 调 `deepseek-flash`（不叫 VLM；不关心内部分支），`temperature=0.0`、提示词必须含 “JSON” 字样（DeepSeek JSON mode 要求），启动做红色小图预检。
- **输出口径**：同一个模型响应同时输出正文 / `key_terms` / `sentences`（逐句原文+译文）/ `full_translation` / `author` / `dynasty` / `genre` / `form`。`genre` 写数据库列，取值 `poem|prose`；`form` 为内部自检值 `shi|ci|qu|wen`。默认 `memorize_required=1`。
- **质量门（已于 2026-12-21 实测通过）**：`tools/data-refinery/output/prompt_eval/chinese_flash/` 保存了评估脚本与原始结果；目录页九上 24/24、七下 19/19；正文 8 篇在最终提示词 + `temperature=0` 下逐字对照课本通过；重点字词与课本注释一致；本地 Qwen3.8-27B 对照明显不达标（九上目录漏 2 页、岳阳楼记字词 recall 57.1%）。
- **不改 schema**：不改 `tools/db/schema.sql`，只写既有 `chinese_passages` 列。
- **测试离线**：所有单元测试 mock `complete_with_images`，不访问真实 API/DB。

---

### Task 1: `llm.py` 支持 `temperature` 透传

**Files:**
- Modify: `tools/data-refinery/src/llm.py`
- Test: `tools/data-refinery/tests/test_llm.py`

**Interfaces:**
- Consumes: 现有 `LLMClient.__init__` / `create_llm_client(**kwargs)`。
- Produces: `LLMClient(..., temperature: float | None = None)`；设置有值时 `_build_kwargs` 返回的请求带 `temperature`，未设置时请求不含该键；`AnthropicCompatClient.__init__` 接受并忽略 `temperature`。

- [ ] **Step 1: 写失败测试**

在 `tests/test_llm.py` 追加：

```python
def test_temperature_forwarded_when_set():
    from llm import LLMClient
    c = LLMClient(api_key="fake", model="m", temperature=0.0)
    assert c._build_kwargs("sys", "user")["temperature"] == 0.0


def test_temperature_absent_by_default():
    from llm import LLMClient
    c = LLMClient(api_key="fake", model="m")
    assert "temperature" not in c._build_kwargs("sys", "user")


def test_anthropic_compat_accepts_temperature_kwarg():
    from llm import AnthropicCompatClient
    from unittest.mock import patch
    with patch("anthropic.Anthropic"):
        llm = AnthropicCompatClient(api_key="fake", model="m", temperature=0.0)
    assert llm.model == "m"
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_llm.py -k "temperature" -v`
Expected: FAIL（`TypeError: unexpected keyword argument 'temperature'`）。

- [ ] **Step 3: 最小实现**

`llm.py` 中 `LLMClient.__init__` 参数末尾加 `temperature: float | None = None`，在 `__init__` 里存：

```python
        self._temperature = temperature
```

`_build_kwargs` 在 `kwargs` 定义后加入：

```python
        if self._temperature is not None:
            kwargs["temperature"] = self._temperature
```

`AnthropicCompatClient.__init__` 参数末尾加 `temperature: float | None = None`（不存、不使用，仅接收避免工厂传参 TypeError）。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_llm.py -v`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/llm.py tools/data-refinery/tests/test_llm.py
git commit -m "feat(llm): support temperature passthrough for deterministic extraction"
```

---

### Task 2: 提示词文件 + 课本图片定位/元信息模块

**Files:**
- Create: `tools/data-refinery/src/prompts/chinese_toc.txt`
- Create: `tools/data-refinery/src/prompts/chinese_passage.txt`
- Create: `tools/data-refinery/src/prompts/chinese_page_number.txt`
- Create: `tools/data-refinery/src/chinese_textbook_images.py`
- Test: `tools/data-refinery/tests/test_chinese_textbook_images.py`

**Interfaces:**
- Produces:
  - `find_book_dir(input_root: Path, book: str, subject: str = "语文") -> Path`
  - `list_image_pages(book_dir: Path) -> list[tuple[int, Path]]`
  - `read_book_meta(book_dir: Path) -> dict`（键：`grade` / `semester` / `grade_band` / `title`）
  - `encode_image_data_url(path: Path) -> str`

- [ ] **Step 1: 写失败测试**

创建 `tests/test_chinese_textbook_images.py`：

```python
import base64
import json
from pathlib import Path

import pytest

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


def test_encode_image_data_url(tmp_path):
    p = tmp_path / "page_001.jpg"
    p.write_bytes(b"abc")
    assert encode_image_data_url(p) == (
        "data:image/jpeg;base64," + base64.b64encode(b"abc").decode()
    )


def test_prompt_files_exist_and_require_json():
    base = Path(__file__).resolve().parents[1] / "src" / "prompts"
    for name in ("chinese_toc", "chinese_passage", "chinese_page_number"):
        text = (base / f"{name}.txt").read_text(encoding="utf-8")
        assert "JSON" in text
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_images.py -v`
Expected: FAIL（模块与 prompt 文件不存在）。

- [ ] **Step 3: 写三个提示词文件**

`src/prompts/chinese_toc.txt`（与已验证评估用提示词一致）：

```text
你是语文教材目录识别与目录抽取助手。用户会给你若干张连续的教材页图片，并标出每张图片对应的图片页序号。请判断哪些图片是“目录”页，并从目录中抽取所有条目。

只输出一个 JSON 对象（不要 Markdown 代码围栏、不要解释），格式：
{
  "pages": [
    {
      "image_page": 4,
      "is_toc": true,
      "entries": [
        {"title":"...", "author":"...", "printed_page":3, "unit":"第一单元 活动·探究", "is_ancient": true, "uncertain": false}
      ]
    }
  ]
}

规则：
1. 每张输入图片都必须在 pages 里出现一次，image_page 填用户消息给出的图片页序号；不是目录页则 is_toc=false、entries=[]。
2. printed_page 是目录行最右侧印在书上的页码（整数），不是图片页序号。组合标题下的子篇目如果没有单独标页码，沿用组合标题的印刷页码。
3. 只把古诗、词、曲、文言文标为 is_ancient=true；现代文、现代诗（自由诗）、名著导读、整本书阅读、写作、口语交际、综合性学习、活动探究、阅读综合实践、专题学习活动等标 false。注意：近现代人写的旧体诗词（如《沁园春·雪》）属于古诗词曲形式，标 true。
4. 组合标题（如“诗词三首”“课外古诗词诵读”“词四首”“短文两篇”“古代诗歌五首”）本身不要作为条目输出；只输出其下展开的单篇。每个子篇目继承组合标题的印刷页码与单元。
5. title 去掉课号前缀（如 "11 "、"13* "），只留篇名原文；author 抄目录中 "/" 后面的作者（没有则空字符串）；不要编造。
6. unit 用目录里的单元名（如“第三单元”“第一单元 活动·探究”）；拿不准就写当前所属单元或空字符串。
7. 拿不准的条目标 uncertain=true，但尽量给出结果。
```

`src/prompts/chinese_passage.txt`（与已验证评估用提示词一致）：

```text
你是语文教材古诗文提取助手。用户会给你某篇古诗文所在页面的扫描图片（带图片页序号），以及目标篇名、目录作者、下一篇边界。请一次性输出这篇作品的正文、课下注释重点字词、逐句译文、整篇译文与元信息。

只输出一个 JSON 对象（不要 Markdown 代码围栏、不要解释），格式：
{
  "found": true,
  "work_title": "...",
  "author": "...",
  "dynasty": "...",
  "genre": "poem",
  "form": "shi",
  "body": "...",
  "sentences": [{"text":"原句", "translation":"白话译文"}],
  "key_terms": [{"term":"词条", "gloss":"注释原文"}],
  "full_translation": "...",
  "source_pages": [57,58],
  "complete": true,
  "uncertain": false,
  "notes": ""
}

规则：
1. body 只收作品正文。不要收：标题行、课号、作者/朝代行、预习、阅读提示、写作背景、课后思考与练习、活动探究、阅读综合实践、课下注释、注释编号/角标、页眉页脚、页码、插图与图注。词前小序（如《水调歌头》“丙辰中秋……”）不算正文，不收。
2. body 按阅读顺序跨页拼接成一个字符串，不加换行/空格，保留原文用字和标点（通假字、异体字不改，不润色、不按记忆补写）。标点逐字照图片原文抄写，不要增删或替换标点；引号、书名号、括号必须成对，但不要因为分页或句子中间停顿而自行补引号、闭合引号。逐字核对生僻字与通假字：遇到课下注释中带拼音的字，正文必须使用该注释词条所用的原字，不要替换成形近的常用字（如把“舂（chōng）谷”写成“春谷”）；注释写“同X”时，正文仍用词条原字，如〔饴〕同“贻”表示正文写“饴”而不是“贻”。
3. sentences 必须把 body 按中文句末标点 。！？； 切句（标点留在句尾；不在逗号、顿号、冒号处切）；每句 text 必须逐字来自 body，句末标点后紧跟的引号（如 `！”`、`。”`、`？”`）必须保留在该句 text 末尾，不能丢掉；所有 text 拼起来必须逐字等于 body（包括所有标点与引号）。每句给 translation（白话译文，译文里的引号、书名号也要成对完整）。
4. key_terms 只收本课课下注释里“〔词条〕释义”形式的词语注释，并且词条必须出现在 body 中（去掉注音括号后能在正文中定位到才收）。不要收篇名出处、作者简介、写作背景、人物生卒年/字号介绍（如“吕蒙（178—220）”）等非词语注释。term 与 gloss 照抄课本原文，保留词条里的拼音注音（如“谪（zhé）守”）；跨行续行合并成一条；单字词条（如〔井〕、〔属〕）也要收，不要因为只有一个字就漏掉；同一个 term 只保留一次；没有就返回 []。
5. genre 区分：诗、词、曲填 poem，文言文填 prose。form 只能是 shi（诗）、ci（词）、qu（曲）、wen（文言文）之一。
6. dynasty 写通行简称：宋、唐、汉、元、明、清、先秦、现代等，不要写“北宋/南宋/唐代”。
7. author：如果用户给了目录作者，优先采用目录作者；否则读页面标题处作者。
8. full_translation 给整篇连贯的白话译文。
9. source_pages 填实际包含正文的图片页序号（整数数组）。
10. 如果这些页里找不到目标篇目，found=false；如果不确定或图片看不清，uncertain=true 并在 notes 说明，仍尽量输出，不要编造正文。
```

`src/prompts/chinese_page_number.txt`（已实测七下 page 20/70/120 读出 13/63/113，偏移 +7）：

```text
你是教材页码识别助手。用户会给你若干张教材页面图片，并标出每张图片对应的图片页序号（文件名里的序号）。请读出每张图片页脚上印刷的页码（课本上印的页码，不是图片文件名的序号）。只输出一个 JSON 对象（不要 Markdown 代码围栏、不要解释），格式：{"pages":[{"image_page":20,"printed_page":13,"readable":true}]}。page 必须与用户给出的图片页序号一一对应；如果某页看不到或无法确定印刷页码，readable=false、printed_page=null。
```

- [ ] **Step 4: 写 `chinese_textbook_images.py`**

```python
"""语文古诗文课本图片管线：找课本目录、读 meta、按页序列图片、编码 data URL。"""

from __future__ import annotations

import base64
import json
from pathlib import Path

from scope_filter import match_keyword

_LEVEL_TO_BAND = {"小学": "primary", "初中": "junior", "高中": "senior"}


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
    """整页原始 JPEG 编码为 data URL（线上评估使用原图，不做缩放）。"""
    b64 = base64.b64encode(Path(path).read_bytes()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"
```

- [ ] **Step 5: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_images.py -v`
Expected: 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add tools/data-refinery/src/prompts/chinese_toc.txt \
        tools/data-refinery/src/prompts/chinese_passage.txt \
        tools/data-refinery/src/prompts/chinese_page_number.txt \
        tools/data-refinery/src/chinese_textbook_images.py \
        tools/data-refinery/tests/test_chinese_textbook_images.py
git commit -m "feat(chinese-textbook): add prompts and image book helpers"
```

---

### Task 3: deepseek-flash 客户端、预检、JSON 解析

**Files:**
- Create: `tools/data-refinery/src/chinese_textbook_client.py`
- Test: `tools/data-refinery/tests/test_chinese_textbook_client.py`

**Interfaces:**
- Produces:
  - `build_flash_client(config: RefineryConfig) -> LLMClient`
  - `preflight_flash(client) -> None`（失败抛 `RuntimeError`）
  - `parse_json_object(raw: str) -> dict`（失败抛 `ValueError`）

- [ ] **Step 1: 写失败测试**

创建 `tests/test_chinese_textbook_client.py`：

```python
import io
import json
from types import SimpleNamespace

import pytest

import chinese_textbook_client as mod


class _FakeClient:
    def __init__(self, content=None, exc=None):
        self.content = content
        self.exc = exc
        self.calls = []

    def complete_with_images(self, system, user, urls):
        self.calls.append((system, user, urls))
        if self.exc:
            raise self.exc
        return SimpleNamespace(content=self.content)


def test_build_flash_client_uses_fallback_config_and_temperature(monkeypatch):
    captured = {}

    def fake_factory(**kwargs):
        captured.update(kwargs)
        return _FakeClient()

    monkeypatch.setattr(mod, "create_llm_client", fake_factory)
    monkeypatch.delenv("FLASH_LLM_PROVIDER", raising=False)
    monkeypatch.delenv("FLASH_LLM_MODEL", raising=False)
    monkeypatch.delenv("FLASH_LLM_BASE_URL", raising=False)
    monkeypatch.delenv("FLASH_LLM_API_KEY", raising=False)
    cfg = SimpleNamespace(
        llm_fallback_provider="deepseek", llm_fallback_model="deepseek-flash",
        llm_fallback_base_url="https://api.deepseek.com",
        llm_fallback_api_key="sk-test", llm_timeout=600,
        llm_max_tokens=16384, llm_max_retries=2,
    )
    mod.build_flash_client(cfg)
    assert captured["provider"] == "deepseek"
    assert captured["model"] == "deepseek-flash"
    assert captured["base_url"] == "https://api.deepseek.com"
    assert captured["api_key"] == "sk-test"
    assert captured["temperature"] == 0.0
    assert captured["thinking"] is False


def test_preflight_passes_when_model_sees_red():
    client = _FakeClient(content='{"color":"红色"}')
    mod.preflight_flash(client)
    _, user, urls = client.calls[0]
    assert "JSON" in user and urls[0].startswith("data:image/png;base64,")


def test_preflight_raises_when_model_misses_red():
    client = _FakeClient(content='{"color":"白色"}')
    with pytest.raises(RuntimeError, match="多模态|预检|红色"):
        mod.preflight_flash(client)


def test_preflight_wraps_exception():
    client = _FakeClient(exc=RuntimeError("boom"))
    with pytest.raises(RuntimeError, match="deepseek-flash 预检失败"):
        mod.preflight_flash(client)


def test_parse_json_object_strips_code_fence():
    assert mod.parse_json_object('```json\n{"a":1}\n```') == {"a": 1}


def test_parse_json_object_rejects_non_object():
    with pytest.raises(ValueError, match="JSON 对象"):
        mod.parse_json_object("[1,2]")
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_client.py -v`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 写 `chinese_textbook_client.py`**

```python
"""deepseek-flash 客户端封装（课本图片提取专用）。

环境变量 FLASH_LLM_* 优先，缺省回落到 refinery 现有 LLM_FALLBACK_* （当前 = deepseek /
deepseek-flash）；temperature 固定 0.0（线上实测可消除生僻字/异体字漂移）。
"""

from __future__ import annotations

import base64
import io
import json
import os
import re

from PIL import Image

from config import RefineryConfig
from llm import create_llm_client

_FENCE_RE = re.compile(r"^\s*```[a-zA-Z0-9_-]*\s*\n(.*?)\n?\s*```\s*$", re.DOTALL)


def build_flash_client(config: RefineryConfig):
    provider = os.getenv("FLASH_LLM_PROVIDER") or config.llm_fallback_provider or "deepseek"
    model = os.getenv("FLASH_LLM_MODEL") or config.llm_fallback_model or "deepseek-flash"
    api_key = os.getenv("FLASH_LLM_API_KEY") or config.llm_fallback_api_key or ""
    base_url = os.getenv("FLASH_LLM_BASE_URL") or config.llm_fallback_base_url or None
    return create_llm_client(
        provider=provider, api_key=api_key, model=model, base_url=base_url,
        timeout=config.llm_timeout, max_tokens=config.llm_max_tokens,
        max_retries=config.llm_max_retries, thinking=False, temperature=0.0,
    )


def _red_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), (255, 0, 0)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def preflight_flash(client) -> None:
    """启动预检：用红色小图确认 deepseek-flash 能真正看到图片。"""
    try:
        resp = client.complete_with_images(
            "你是图片识别助手。",
            '这张图是什么颜色？只输出 JSON：{"color":"..."}',
            [_red_png_data_url()],
        )
    except Exception as exc:
        raise RuntimeError(f"deepseek-flash 预检失败：{exc}") from exc
    text = (resp.content or "").lower()
    if not any(k in text for k in ("红", "red", "255")):
        raise RuntimeError(f"deepseek-flash 多模态预检失败：模型没识别出红色（{resp.content!r}）")


def parse_json_object(raw: str) -> dict:
    text = (raw or "").strip()
    m = _FENCE_RE.match(text)
    if m:
        text = m.group(1).strip()
    try:
        data = json.loads(text)
    except Exception as exc:
        raise ValueError(f"模型输出不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("模型输出顶层不是 JSON 对象")
    return data
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_client.py -v`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/chinese_textbook_client.py tools/data-refinery/tests/test_chinese_textbook_client.py
git commit -m "feat(chinese-textbook): add deepseek-flash client and preflight"
```

---

### Task 4: 目录抽取 + 印刷页偏移校准

**Files:**
- Create: `tools/data-refinery/src/chinese_textbook_extract.py`
- Test: `tools/data-refinery/tests/test_chinese_textbook_extract.py`

**Interfaces:**
- Produces in `chinese_textbook_extract.py`:
  - `validate_toc_payload(data: dict, sent_pages: set[int]) -> list[dict]`
  - `extract_toc(client, page_items: list[tuple[int, Path]], *, batch_size: int = 4) -> list[dict]`
  - `offset_mode(pairs: list[tuple[int, int]], min_samples: int = 3, min_share: float = 0.5) -> int | None`
  - `select_offset_sample_pages(page_nos: list[int]) -> list[int]`
  - `calibrate_offset(client, page_items: list[tuple[int, Path]]) -> int`
- 常量：`TOC_SCAN_PAGES = 12`、`TOC_BATCH_PAGES = 4`、`MAX_SPAN_PAGES = 6`

- [ ] **Step 1: 写失败测试**

创建 `tests/test_chinese_textbook_extract.py`（Task 5 会继续向此文件追加正文测试）：

```python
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
    yyl = {"title": "岳阳楼记", "author": "范仲淹", "printed_page": 50,
           "unit": "第三单元", "is_ancient": True}
    sdgt = {"title": "水调歌头", "author": "苏轼", "printed_page": 58,
            "unit": "第三单元", "is_ancient": True}
    r_all = {"pages": [p(4, [yyl]), p(5), p(6), p(7, [sdgt])]}
    client = _FakeFlash([json.dumps(r_all, ensure_ascii=False)])
    got = ex.extract_toc(client, _page_items([4, 5, 6, 7]), batch_size=4)
    assert [x["title"] for x in got] == ["岳阳楼记", "水调歌头"]
    assert len(client.calls) == 1

    r1 = {"pages": [p(4, [yyl]), p(5)]}
    r2 = {"pages": [p(6), p(7, [sdgt])]}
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_extract.py -v`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 写 `chinese_textbook_extract.py` 的目录/偏移部分**

```python
"""语文古诗文课本 → deepseek-flash 提取的纯程序部分：目录、偏移、正文 schema/重试/组装。"""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path

from chinese_textbook_client import parse_json_object
from chinese_textbook_images import encode_image_data_url
from extract_cli import _load_prompt
from interpretation_check import check_passage
from interpretation_input import InputKeyTerm, norm_title
from interpretation_split import attribute_terms

TOC_SCAN_PAGES = 12
TOC_BATCH_PAGES = 4
MAX_SPAN_PAGES = 6


def _chunks(seq, size):
    for i in range(0, len(seq), size):
        yield seq[i:i + size]


def _norm_title(text: str) -> str:
    return norm_title(text)


# ---------- 目录抽取 ----------

def _toc_user_prompt(page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return (
        f"图片页序号与顺序：{ordered}。\n"
        "请识别这些页里哪些是目录页，并抽取古诗、词、曲、文言文条目。只输出 JSON。"
    )


def validate_toc_payload(data: dict, sent_pages: set[int]) -> list[dict]:
    if not isinstance(data, dict):
        raise ValueError("目录输出不是 JSON 对象")
    pages = data.get("pages")
    if not isinstance(pages, list):
        raise ValueError("目录输出缺少 pages 数组")
    seen: set[int] = set()
    out: list[dict] = []
    for p in pages:
        if not isinstance(p, dict):
            raise ValueError("pages 中存在非对象项")
        ip = p.get("image_page")
        if not isinstance(ip, int) or isinstance(ip, bool) or ip not in sent_pages:
            raise ValueError(f"返回的 image_page 不在发送的图片页序号里：{ip!r}")
        seen.add(ip)
        if not p.get("is_toc"):
            continue
        entries = p.get("entries") or []
        if not isinstance(entries, list):
            raise ValueError(f"image_page={ip} 的 entries 不是数组")
        for e in entries:
            if not isinstance(e, dict):
                raise ValueError("entries 中存在非对象项")
            if e.get("is_ancient") is not True:
                continue  # 非古诗文条目不关心/不校验，避免现代文无页码把整批打挂
            title = re.sub(r"^\d+\*?\s*", "", str(e.get("title") or "").strip())
            printed = e.get("printed_page")
            if not title or not isinstance(printed, int) or isinstance(printed, bool) or printed <= 0:
                raise ValueError(f"目录条目缺合法 title/printed_page：{e!r}")
            out.append({
                "title": title,
                "author": str(e.get("author") or "").strip(),
                "printed_page": printed,
                "unit": str(e.get("unit") or "").strip(),
                "uncertain": bool(e.get("uncertain", False)),
            })
    missing = sent_pages - seen
    if missing:
        raise ValueError(f"模型未返回这些图片页的结果：{sorted(missing)}")
    return out


def extract_toc(client, page_items: list[tuple[int, Path]], *,
                batch_size: int = TOC_BATCH_PAGES) -> list[dict]:
    prompt = _load_prompt("chinese_toc")
    raw: list[dict] = []
    for batch in _chunks(list(page_items), batch_size):
        nos = [n for n, _ in batch]
        resp = client.complete_with_images(
            prompt, _toc_user_prompt(nos),
            [encode_image_data_url(p) for _, p in batch],
        )
        data = parse_json_object(resp.content)
        raw.extend(validate_toc_payload(data, set(nos)))
    dedup: dict[tuple[str, int], dict] = {}
    for e in raw:
        key = (_norm_title(e["title"]), e["printed_page"])
        dedup.setdefault(key, e)
    return sorted(dedup.values(), key=lambda e: e["printed_page"])


# ---------- 印刷页码偏移 ----------

def offset_mode(pairs: list[tuple[int, int]], min_samples: int = 3,
                min_share: float = 0.5) -> int | None:
    if len(pairs) < min_samples:
        return None
    counts: dict[int, int] = {}
    for img, printed in pairs:
        diff = img - printed
        counts[diff] = counts.get(diff, 0) + 1
    offset, n = max(counts.items(), key=lambda kv: kv[1])
    return offset if n / len(pairs) >= min_share else None


def select_offset_sample_pages(page_nos: list[int]) -> list[int]:
    n = len(page_nos)
    if n == 0:
        raise ValueError("课本没有图片页")
    indices = [min(n - 1, max(0, int(n * f))) for f in (0.25, 0.5, 0.75)]
    out: list[int] = []
    for idx in indices:
        if page_nos[idx] not in out:
            out.append(page_nos[idx])
    for n in page_nos:
        if len(out) >= min(3, len(page_nos)):
            break
        if n not in out:
            out.append(n)
    return out


def _page_number_user_prompt(page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return f"图片顺序与图片页序号：{ordered}。请只输出 JSON。"


def calibrate_offset(client, page_items: list[tuple[int, Path]]) -> int:
    by_no = dict(page_items)
    sample_nos = select_offset_sample_pages(sorted(by_no))
    resp = client.complete_with_images(
        _load_prompt("chinese_page_number"),
        _page_number_user_prompt(sample_nos),
        [encode_image_data_url(by_no[n]) for n in sample_nos],
    )
    data = parse_json_object(resp.content)
    pages = data.get("pages")
    if not isinstance(pages, list):
        raise ValueError("页码校准输出缺少 pages 数组")
    pages_by_no = {p.get("image_page"): p for p in pages if isinstance(p, dict)}
    if set(pages_by_no) != set(sample_nos):
        raise ValueError("页码校准返回的 image_page 与发送的图片页序号不一致")
    pairs: list[tuple[int, int]] = []
    for n in sample_nos:
        p = pages_by_no[n]
        printed = p.get("printed_page")
        if p.get("readable") and isinstance(printed, int) and not isinstance(printed, bool):
            pairs.append((n, printed))
    offset = offset_mode(pairs)
    if offset is None:
        raise ValueError("印刷页码偏移不可靠（样本不足/不一致），请用 --offset 手动指定")
    return offset
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_extract.py -v`
Expected: Task 4 用例全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/chinese_textbook_extract.py tools/data-refinery/tests/test_chinese_textbook_extract.py
git commit -m "feat(chinese-textbook): extract TOC candidates and calibrate page offset"
```

---

### Task 5: 正文/字词/译文提取、schema 校验、分页扩展与组装

**Files:**
- Modify: `tools/data-refinery/src/chinese_textbook_extract.py`
- Modify: `tools/data-refinery/src/interpretation_split.py`
- Test: `tools/data-refinery/tests/test_chinese_textbook_extract.py`
- Test: `tools/data-refinery/tests/test_interpretation_split.py`

**Interfaces:**
- Produces in `chinese_textbook_extract.py`:
  - `normalize_body(raw: str) -> str`
  - `build_passage_user_prompt(title, author, next_title, page_nos) -> str`
  - `validate_passage_payload(data: dict) -> list[str]`
  - `window_for(candidate, next_candidate, offset, total_pages, max_span=6) -> list[int]`
  - `extract_passage(client, *, candidate, next_candidate, offset, pages_by_no, total_pages, max_span=6, max_retries=1) -> tuple[dict | None, list[str], list[str]]`
  - `assemble_item(payload, *, meta, book_name, sort_order, candidate) -> tuple[dict | None, list[str], list[str]]`
- `interpretation_split.attribute_terms(sentences, terms, *, src: str = "user")`：保留旧默认 `"user"`，新管线传 `"textbook"`。

- [ ] **Step 1: 写失败测试**

在 `tests/test_interpretation_split.py` 追加：

```python
def test_attribute_terms_supports_src_override():
    from interpretation_input import InputKeyTerm
    got = attribute_terms(["谪守巴陵郡。"], [InputKeyTerm("谪守", "贬官")], src="textbook")
    assert got.key_terms[0]["src"] == "textbook"
```

在 `tests/test_chinese_textbook_extract.py` 追加：

```python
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_extract.py tests/test_interpretation_split.py -k "passage or attribute_terms_supports_src" -v`
Expected: FAIL（缺函数/参数）。

- [ ] **Step 3: 修改 `interpretation_split.py`**

`attribute_terms` 签名改为：

```python
def attribute_terms(sentences: list[str], terms: list[InputKeyTerm],
                    *, src: str = "user") -> AttributionResult:
```

把里面的 `"src": "user",` 改为 `"src": src,`。

- [ ] **Step 4: 追加 `chinese_textbook_extract.py` 正文/组装代码**

在模块顶部补充 `from interpretation_split import join_sentences`（保留已导入的 `attribute_terms`）及本段：

```python
# ---------- 正文 + 字词 + 译文提取 ----------

_REQUIRED_PASSAGE_KEYS = (
    "found", "work_title", "author", "dynasty", "genre", "form", "body",
    "sentences", "key_terms", "full_translation", "source_pages", "complete",
    "uncertain", "notes",
)


def normalize_body(raw: str) -> str:
    text = re.sub(r"\$\^\{[^}]*\}\$", "", raw or "")
    return re.sub(r"\s+", "", text)


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def build_passage_user_prompt(title: str, author: str, next_title: str,
                              page_nos: list[int]) -> str:
    ordered = "；".join(
        f"第{i + 1}张=page_{n:03d}（图片页序号{n}）" for i, n in enumerate(page_nos)
    )
    return (
        f"请处理目标篇目：《{title}》\n"
        f"目录作者：{author or '（无）'}\n"
        f"下一篇标题（边界，不收录其内容）：{next_title or '（无）'}\n"
        f"图片顺序与图片页序号：{ordered}\n"
        "请只输出 JSON。"
    )


def validate_passage_payload(data: dict) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["输出不是 JSON 对象"]
    for key in _REQUIRED_PASSAGE_KEYS:
        if key not in data:
            errors.append(f"缺少字段 {key}")
    if data.get("genre") not in ("poem", "prose"):
        errors.append(f"genre 非法：{data.get('genre')!r}（只能是 poem 或 prose）")
    if data.get("form") not in ("shi", "ci", "qu", "wen"):
        errors.append(f"form 非法：{data.get('form')!r}")
    body = normalize_body(str(data.get("body") or ""))
    if not body:
        errors.append("body 为空")
    sents = data.get("sentences")
    if not isinstance(sents, list) or not sents:
        errors.append("sentences 必须是非空数组")
    else:
        joined = ""
        for i, s in enumerate(sents):
            if not isinstance(s, dict):
                errors.append(f"sentences[{i}] 不是对象")
                continue
            text = _squash(str(s.get("text") or ""))
            trans = str(s.get("translation") or "").strip()
            if not text:
                errors.append(f"sentences[{i}].text 为空")
            if not trans:
                errors.append(f"sentences[{i}].translation 为空")
            joined += text
        if body and joined != body:
            errors.append("sentences 拼接与 body 不一致（含标点/引号必须逐字相等）")
    terms = data.get("key_terms")
    if not isinstance(terms, list):
        errors.append("key_terms 必须是数组")
    else:
        for i, t in enumerate(terms):
            if not isinstance(t, dict) or not str(t.get("term") or "").strip():
                errors.append(f"key_terms[{i}].term 为空或不是对象")
            elif not str(t.get("gloss") or "").strip():
                errors.append(f"key_terms[{i}].gloss 为空")
    if not str(data.get("full_translation") or "").strip():
        errors.append("full_translation 为空")
    if not isinstance(data.get("source_pages"), list):
        errors.append("source_pages 必须是数组")
    return errors


def window_for(candidate: dict, next_candidate: dict | None, offset: int,
               total_pages: int, max_span: int = MAX_SPAN_PAGES) -> list[int]:
    start = int(candidate["printed_page"]) + offset
    if start < 1 or start > total_pages:
        return []
    initial_end = min(total_pages, start + max_span - 1)
    if next_candidate:
        nxt = int(next_candidate["printed_page"]) + offset
        if 1 <= nxt <= total_pages:
            initial_end = min(initial_end, max(start, nxt))
    return list(range(start, initial_end + 1))


def extract_passage(client, *, candidate: dict, next_candidate: dict | None,
                    offset: int, pages_by_no: dict[int, Path], total_pages: int,
                    max_span: int = MAX_SPAN_PAGES, max_retries: int = 1
                    ) -> tuple[dict | None, list[str], list[str]]:
    prompt = _load_prompt("chinese_passage")
    window = window_for(candidate, next_candidate, offset, total_pages, max_span)
    if not window:
        return None, [f"目标起始页不在课本图片范围内（printed_page={candidate.get('printed_page')}，offset={offset}）"], []
    hard_end = min(total_pages, int(candidate["printed_page"]) + offset + max_span - 1)
    title = str(candidate.get("title") or "")
    author = str(candidate.get("author") or "")
    next_title = str(next_candidate.get("title") or "") if next_candidate else ""
    retries = 0
    last_errors: list[str] = []
    while True:
        user = build_passage_user_prompt(title, author, next_title, window)
        if last_errors:
            user += "\n上次输出未通过校验，请修正以下问题后重新输出完整 JSON：\n- " + "\n- ".join(last_errors)
        try:
            resp = client.complete_with_images(
                prompt, user,
                [encode_image_data_url(pages_by_no[n]) for n in window],
            )
            data = parse_json_object(resp.content)
        except Exception as exc:
            last_errors = [f"调用或解析失败：{exc}"]
            if retries < max_retries:
                retries += 1
                continue
            return None, last_errors, []
        if not data.get("found"):
            return None, ["模型未在给定页中找到目标篇目"], []
        if data.get("uncertain"):
            note = str(data.get("notes") or "无说明")
            return None, [f"模型标记不确定：{note}"], []
        if data.get("complete") is not True:
            if window[-1] < hard_end:
                window.append(window[-1] + 1)
                last_errors = []
                continue
            return None, ["正文未完整且已达最大页数"], []
        errors = validate_passage_payload(data)
        if not errors:
            return data, [], []
        last_errors = errors
        if retries < max_retries:
            retries += 1
            continue
        return None, errors, []


def assemble_item(payload: dict, *, meta: dict, book_name: str, sort_order: int,
                  candidate: dict) -> tuple[dict | None, list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    body = normalize_body(str(payload.get("body") or ""))
    sents_raw = payload.get("sentences") or []
    sentences = [
        {"text": _squash(str(s.get("text") or "")),
         "translation": str(s.get("translation") or "").strip()}
        for s in sents_raw if isinstance(s, dict)
    ]
    if join_sentences([s["text"] for s in sentences]) != body:
        return None, ["切句拼不回正文"], warnings
    input_terms: list[InputKeyTerm] = []
    for t in payload.get("key_terms") or []:
        if isinstance(t, dict):
            input_terms.append(InputKeyTerm(
                term=str(t.get("term") or ""), gloss=str(t.get("gloss") or "")))
    attr = attribute_terms([s["text"] for s in sentences], input_terms, src="textbook")
    for dropped in attr.dropped_terms:
        warnings.append(f"丢弃字词「{dropped}」：在正文里定位不到（挂不到句子）")
    key_terms = attr.key_terms
    full_translation = str(payload.get("full_translation") or "").strip()
    check = check_passage(
        body=body, sentences=[s["text"] for s in sentences],
        translations=[s["translation"] for s in sentences],
        key_terms=key_terms, full_translation=full_translation,
    )
    if not check.ok:
        return None, check.errors, warnings + check.warnings
    warnings.extend(check.warnings)
    cand_author = str(candidate.get("author") or "").strip()
    model_author = str(payload.get("author") or "").strip()
    author = cand_author or model_author
    if cand_author and model_author and cand_author != model_author:
        warnings.append(f"作者分歧：目录作「{cand_author}」，模型作「{model_author}」，已采用目录")
    item = {
        "subject_id": "chinese",
        "work_title": str(candidate["title"]),
        "author": author,
        "dynasty": str(payload.get("dynasty") or "").strip(),
        "body": body,
        "genre": payload["genre"],
        "semester": meta["semester"],
        "grade_band": meta["grade_band"],
        "grade": meta["grade"],
        "_sort_order": sort_order,
        "source_ref": f"{book_name} {candidate.get('unit') or ''}".strip(),
        "verified": 1,
        "key_terms": key_terms,
        "sentences": sentences,
        "full_translation": full_translation,
        "_form": payload["form"],
        "_source_pages": payload.get("source_pages") or [],
        "_needs_review": bool(candidate.get("uncertain") or payload.get("uncertain") or warnings),
        "_review_reasons": list(warnings),
        "_notes": str(payload.get("notes") or "").strip(),
    }
    return item, errors, warnings
```

注意：`test_assemble_item...` 中 JSONL 不写 `memorize_required`（loader 负责默认值），所以该断言可保留。

- [ ] **Step 5: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_extract.py tests/test_interpretation_split.py -v`
Expected: 全部 PASS。

- [ ] **Step 6: 提交**

```bash
git add tools/data-refinery/src/chinese_textbook_extract.py \
        tools/data-refinery/src/interpretation_split.py \
        tools/data-refinery/tests/test_chinese_textbook_extract.py \
        tools/data-refinery/tests/test_interpretation_split.py
git commit -m "feat(chinese-textbook): extract body/terms/translations and validate payload"
```

---

### Task 6: 扩展 loader（默认必背=1、写 genre、跳过已有）

**Files:**
- Modify: `tools/data-refinery/src/dictation_loader.py`
- Test: `tools/data-refinery/tests/test_dictation_loader.py`

**Interfaces:**
- Produces: `DictationLoader.load_passages(items, *, default_memorize_required: int = 0, write_genre: bool = False, skip_existing: bool = False) -> dict`
  - 默认调用行为与现状完全一致（统计仍为 `{"passages_upserted": N}`）。
  - `write_genre=True`：INSERT/UPDATE 包含 `genre` 列。
  - `skip_existing=True`：`(work_title, semester)` 已存在则跳过，不 UPDATE，返回 `skipped_existing: [(work_title, semester), ...]`。
  - `default_memorize_required` 只写在 INSERT，冲突 UPDATE 永不出现 `memorize_required`。

- [ ] **Step 1: 写失败测试**

在 `tests/test_dictation_loader.py` 追加：

```python
def test_default_behavior_unchanged_without_new_flags():
    loader = _loader([("FROM chinese_passages", [])])
    stats = loader.load_passages([ITEM])
    assert stats == {"passages_upserted": 1}
    upsert = [s for s in _sqls(loader) if "INSERT INTO chinese_passages" in s][0]
    assert "genre" not in upsert


def test_new_flags_write_genre_and_memorize_required_on_insert_only():
    loader = _loader([("FROM chinese_passages", [])])
    item = {**ITEM, "genre": "prose"}
    loader.load_passages([item], default_memorize_required=1, write_genre=True)
    upsert, args = [(s, a) for s, a in loader._conn.cur.executed
                    if "INSERT INTO chinese_passages" in s][0]
    assert "genre" in upsert and "genre=VALUES(genre)" in upsert
    assert "memorize_required=VALUES" not in upsert.replace(" ", "")
    assert args[9] == 1   # verified
    assert args[10] == 1  # memorize_required insert default
    assert args[11] == "prose"


def test_skip_existing_skips_update_and_reports():
    loader = _loader([("FROM chinese_passages", [(5036, "PIPELINE")])])
    stats = loader.load_passages([ITEM], default_memorize_required=1,
                                 write_genre=True, skip_existing=True)
    assert stats["passages_upserted"] == 0
    assert stats["skipped_existing"] == [("岳阳楼记", "上册")]
    assert not any("INSERT INTO chinese_passages" in s for s in _sqls(loader))
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_dictation_loader.py -v`
Expected: FAIL（新参数/skip 未实现）。

- [ ] **Step 3: 实现新参数**

`load_passages` 改为：

```python
    def load_passages(self, items: list[dict], *, default_memorize_required: int = 0,
                      write_genre: bool = False, skip_existing: bool = False) -> dict:
        upserted = 0
        skipped_existing: list[tuple[str, str]] = []
        for it in items:
            work_title = it["work_title"]
            semester = it["semester"]

            existing = self._query(
                "SELECT id, source_ref FROM chinese_passages "
                "WHERE work_title=%s AND semester=%s LIMIT 1",
                (work_title, semester),
            )
            if existing and skip_existing:
                skipped_existing.append((work_title, semester))
                continue
            if existing and existing[0][1] == "DEV-FIXTURE":
                print(f"[WARN] 《{work_title}》原为 DEV-FIXTURE（开发假数据），"
                      f"将由真实内容覆盖", flush=True)

            cols = [
                "work_title", "author", "dynasty", "body", "grade_band", "grade",
                "semester", "sort_order", "source_ref", "verified", "memorize_required",
            ]
            vals = ["%s"] * 11
            params: list = [
                work_title, it.get("author") or "", it.get("dynasty") or "", it["body"],
                it.get("grade_band"), it.get("grade"), semester,
                it.get("_sort_order", 0), it.get("source_ref"),
                int(it.get("verified", 1)), int(default_memorize_required),
            ]
            if write_genre:
                cols.append("genre")
                vals.append("%s")
                params.append(it.get("genre"))
            update = (
                "author=VALUES(author), dynasty=VALUES(dynasty), body=VALUES(body), "
                "grade_band=VALUES(grade_band), grade=VALUES(grade), "
                "sort_order=VALUES(sort_order), source_ref=VALUES(source_ref), "
                "verified=VALUES(verified)"
            )
            if write_genre:
                update += ", genre=VALUES(genre)"
            self._exec(
                f"INSERT INTO chinese_passages ({', '.join(cols)}) "
                f"VALUES ({', '.join(vals)}) ON DUPLICATE KEY UPDATE {update}",
                tuple(params),
            )
            upserted += 1

        self._conn.commit()
        stats = {"passages_upserted": upserted}
        if skip_existing:
            stats["skipped_existing"] = skipped_existing
        return stats
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_dictation_loader.py -v`
Expected: 全部 PASS（旧 8 条 + 新 3 条）。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/dictation_loader.py tools/data-refinery/tests/test_dictation_loader.py
git commit -m "feat(chinese-passages-loader): default memorize_required, genre, skip existing"
```

---

### Task 7: 新子脚本 `chinese_textbook_cli.py`（toc / extract / load）

**Files:**
- Create: `tools/data-refinery/src/chinese_textbook_cli.py`
- Test: `tools/data-refinery/tests/test_chinese_textbook_cli.py`

**Interfaces:**
- Produces CLI（供 `import_cli.py` 进程内调用 `main(argv)`）：
  - `python src/chinese_textbook_cli.py --toc --book <关键词/相对路径>`：写 `<output_dir>/chinese_textbook/语文/<semester>/<book_dir_name>/candidates.json`
  - `python src/chinese_textbook_cli.py --extract --book ... [--limit N] [--offset N] [--max-pages N]`：读 `candidates.json`，写 `<book_dir_name>.jsonl`、`-review.md`、`-unresolved.md`
  - `python src/chinese_textbook_cli.py --load --book ... [--memorize-required 1] [--overwrite-existing]`：先 `DictationLoader`（`default_memorize_required=1, write_genre=True, skip_existing=True` 默认），再把未跳过条目交 `InterpretationLoader` 更新三列内容
  - `--dry-run`：toc 只打印候选不写文件；load 只打印统计不写库；extract 只打印结果不写文件

- [ ] **Step 1: 写失败测试**

创建 `tests/test_chinese_textbook_cli.py`：

```python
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
    assert len(calls["interp_items"]) == 1
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_cli.py -v`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 写 `chinese_textbook_cli.py`**

```python
"""语文古诗文课本图片 → deepseek-flash → chinese_passages 的子步骤 CLI。

由 import_cli.py --chinese-passages 按阶段调用；也可单独调试：
  python src/chinese_textbook_cli.py --toc     --book "七年级 下册"
  python src/chinese_textbook_cli.py --extract --book "七年级 下册"
  python src/chinese_textbook_cli.py --load    --book "七年级 下册"
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from chinese_textbook_client import build_flash_client, preflight_flash
from chinese_textbook_extract import (
    MAX_SPAN_PAGES, TOC_SCAN_PAGES, assemble_item, calibrate_offset,
    extract_passage, extract_toc,
)
from chinese_textbook_images import (
    find_book_dir, list_image_pages, read_book_meta,
)
from config import RefineryConfig
from dictation_loader import DictationLoader
from interpretation_loader import InterpretationLoader

SUBJECT_DIR = "语文"


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="语文古诗文课本图片直读（deepseek-flash）")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--toc", action="store_true")
    group.add_argument("--extract", action="store_true")
    group.add_argument("--load", action="store_true")
    parser.add_argument("--book", required=True, help="课本相对路径或关键词，如 '七年级 下册'")
    parser.add_argument("--input-dir", help="素材根目录（默认 config.input_dir = tools/crawler/data）")
    parser.add_argument("--output-dir", help="产物根目录（默认 config.output_dir/chinese_textbook）")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--offset", type=int, help="手动指定 图片页序号 - 印刷页码")
    parser.add_argument("--limit", type=int, help="只处理前 N 篇（打样）")
    parser.add_argument("--max-pages", type=int, default=MAX_SPAN_PAGES)
    parser.add_argument("--toc-scan-pages", type=int, default=TOC_SCAN_PAGES)
    parser.add_argument("--memorize-required", type=int, choices=(0, 1), default=1)
    parser.add_argument("--overwrite-existing", action="store_true")
    return parser.parse_args(argv)


def _book_out_dir(args, config, meta: dict, book_dir: Path) -> Path:
    root = Path(args.output_dir) if args.output_dir else config.output_dir / "chinese_textbook"
    return root / SUBJECT_DIR / meta["semester"] / book_dir.name


def _paths(args, config, meta, book_dir):
    out = _book_out_dir(args, config, meta, book_dir)
    return {
        "dir": out,
        "candidates": out / "candidates.json",
        "jsonl": out / f"{book_dir.name}.jsonl",
        "review": out / f"{book_dir.name}-review.md",
        "unresolved": out / f"{book_dir.name}-unresolved.md",
    }


def _load_book(args, config):
    input_root = Path(args.input_dir) if args.input_dir else config.input_dir
    book_dir = find_book_dir(input_root, args.book)
    meta = read_book_meta(book_dir)
    return book_dir, meta, list_image_pages(book_dir)


def run_toc(args, config) -> int:
    book_dir, meta, pages = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    client = build_flash_client(config)
    preflight_flash(client)
    candidates = extract_toc(client, pages[: args.toc_scan_pages])
    if args.dry_run:
        print(f"[dry-run] 课本：{book_dir.name}；目录候选 {len(candidates)} 篇")
        for c in candidates:
            print(f"  - {c['title']}（p{c['printed_page']}，{c['unit'] or '单元未知'}）")
        return 0
    paths["dir"].mkdir(parents=True, exist_ok=True)
    paths["candidates"].write_text(
        json.dumps(candidates, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ok] 目录候选 {len(candidates)} 篇 -> {paths['candidates']}")
    return 0


def _render_review(meta, items, unresolved, warnings) -> str:
    lines = [f"# 古诗文提取过目清单：{meta['title']}", "",
             f"- 通过：**{len(items)}** 篇", f"- 未通过：**{len(unresolved)}** 篇",
             f"- 告警：**{len(warnings)}** 条", "", "## 通过篇目", "",
             "| 篇名 | 作者 | 朝代 | genre | form | 字数 | 句数 | 字词数 | 来源页 | 需复核 |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for it in items:
        flag = "；".join(it.get("_review_reasons") or []) if it.get("_needs_review") else ""
        lines.append(
            f"| {it['work_title']} | {it['author']} | {it['dynasty']} | {it['genre']} | "
            f"{it.get('_form','')} | {len(it['body'])} | {len(it['sentences'])} | "
            f"{len(it['key_terms'])} | {it.get('_source_pages')} | {flag} |"
        )
    if warnings:
        lines += ["", "## 告警", ""] + [f"- {w}" for w in warnings]
    if unresolved:
        lines += ["", "## 未通过", ""] + [f"- {u}" for u in unresolved]
    return "\n".join(lines) + "\n"


def run_extract(args, config) -> int:
    book_dir, meta, pages = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    if not paths["candidates"].exists():
        print(f"[ERROR] 候选清单不存在：{paths['candidates']}（先跑 --toc）")
        return 1
    candidates = json.loads(paths["candidates"].read_text(encoding="utf-8"))
    if args.limit:
        candidates = candidates[: args.limit]
    if not candidates:
        print("[ERROR] 候选清单为空")
        return 1
    pages_by_no = dict(pages)
    total_pages = max(pages_by_no) if pages_by_no else 0
    client = build_flash_client(config)
    preflight_flash(client)
    offset = args.offset if args.offset is not None else calibrate_offset(client, pages)
    items: list[dict] = []
    unresolved: list[str] = []
    warnings: list[str] = []
    for i, cand in enumerate(candidates):
        nxt = candidates[i + 1] if i + 1 < len(candidates) else None
        try:
            payload, errs, w = extract_passage(
                client, candidate=cand, next_candidate=nxt, offset=offset,
                pages_by_no=pages_by_no, total_pages=total_pages,
                max_span=args.max_pages,
            )
            warnings.extend(f"《{cand['title']}》{x}" for x in w)
            if payload is None:
                unresolved.append(f"《{cand['title']}》：{'；'.join(errs)}")
                continue
            item, aerrs, awarns = assemble_item(
                payload, meta=meta, book_name=meta["title"],
                sort_order=len(items) + 1, candidate=cand,
            )
            warnings.extend(f"《{cand['title']}》{x}" for x in awarns)
            if item is None:
                unresolved.append(f"《{cand['title']}》：{'；'.join(aerrs)}")
                continue
            items.append(item)
        except Exception as exc:
            unresolved.append(f"《{cand['title']}》：{type(exc).__name__}: {exc}")
    if args.dry_run:
        print(f"[dry-run] 通过 {len(items)} 篇，未通过 {len(unresolved)} 篇")
        for u in unresolved:
            print(f"  - {u}")
        return 0
    paths["dir"].mkdir(parents=True, exist_ok=True)
    with paths["jsonl"].open("w", encoding="utf-8") as f:
        for item in items:
            f.write(json.dumps(item, ensure_ascii=False) + "\n")
    paths["review"].write_text(_render_review(meta, items, unresolved, warnings), encoding="utf-8")
    paths["unresolved"].write_text(
        "# 待人工处理\n\n" + ("\n".join(f"- {u}" for u in unresolved) if unresolved else "（无）") + "\n",
        encoding="utf-8")
    print(f"[ok] 通过 {len(items)} 篇 / 未通过 {len(unresolved)} 篇 -> {paths['jsonl']}")
    return 0 if items or not unresolved else 1


def run_load(args, config) -> int:
    book_dir, meta, _ = _load_book(args, config)
    paths = _paths(args, config, meta, book_dir)
    if not paths["jsonl"].exists():
        print(f"[ERROR] JSONL 不存在：{paths['jsonl']}（先跑 --extract）")
        return 1
    items = DictationLoader.read_jsonl(paths["jsonl"])
    if not items:
        print("[WARN] JSONL 没有可入库的篇目")
        return 1
    if args.dry_run:
        print(f"[dry-run] 将入库 {len(items)} 篇（memorize_required={args.memorize_required}，"
              f"skip_existing={not args.overwrite_existing}）")
        return 0
    dl = DictationLoader(config.db_host, config.db_port, config.db_user,
                         config.db_pass, config.db_name)
    try:
        stats = dl.load_passages(
            items, default_memorize_required=args.memorize_required,
            write_genre=True, skip_existing=not args.overwrite_existing,
        )
    finally:
        dl.close()
    skipped = {tuple(x) for x in stats.get("skipped_existing", [])}
    to_update = [it for it in items if (it["work_title"], it["semester"]) not in skipped]
    interp_updated = 0
    if to_update:
        il = InterpretationLoader(config.db_host, config.db_port, config.db_user,
                                  config.db_pass, config.db_name)
        try:
            istats = il.load_passages(to_update)
            interp_updated = istats.get("updated", 0)
            for s in istats.get("skipped", []):
                print(f"[WARN] 解释内容跳过：{s}")
        finally:
            il.close()
    print(f"[ok] 古诗文入库：基础行 {stats.get('passages_upserted', 0)} 篇，"
          f"跳过已有 {len(skipped)} 篇，解释内容更新 {interp_updated} 篇")
    return 0


def main(argv=None) -> int:
    args = parse_args(argv)
    config = RefineryConfig.from_env()
    if args.toc:
        return run_toc(args, config)
    if args.extract:
        return run_extract(args, config)
    return run_load(args, config)


if __name__ == "__main__":
    raise SystemExit(main())
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_cli.py -v`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/chinese_textbook_cli.py tools/data-refinery/tests/test_chinese_textbook_cli.py
git commit -m "feat(chinese-textbook): add toc/extract/load sub-command CLI"
```

---

### Task 8: 接入 `import_cli.py --chinese-passages` 总入口

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`
- Test: `tools/data-refinery/tests/test_import_cli.py`

**Interfaces:**
- Produces:
  - `python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"`：依次调用 `chinese_textbook_cli.main(["--toc", ...])` → `["--extract", ...]` → `["--load", ...]`
  - `--dry-run`：只跑 `--toc --dry-run`（打印候选，不写文件、不提取正文、不写库）
  - `--skip-toc` / `--skip-extract` / `--skip-load` 可跳过对应阶段；`--overwrite-existing` 透传 load；`--limit N` 透传 extract
  - `--chinese-passages` 必须带 `--file` 或 `--files`；与 `--answers` / `--fix-only` / `--self-built` / `--preview` / `--reload-paper` / `--cards-only` / `--questions-only` 互斥；`--subject` 只能是语文（不写默认语文）。

- [ ] **Step 1: 写失败测试**

在 `tests/test_import_cli.py` 追加：

```python
def test_chinese_passages_requires_file_selector():
    import pytest
    with pytest.raises(SystemExit):
        parse_args(["--chinese-passages"])


def test_chinese_passages_rejects_other_modes():
    import pytest
    for extra in (["--answers", "a.md"], ["--fix-only"], ["--self-built"],
                  ["--preview"], ["--cards-only"]):
        with pytest.raises(SystemExit):
            parse_args(["--chinese-passages", "--file", "七年级 下册"] + extra)


def test_chinese_passages_default_subject():
    a = parse_args(["--chinese-passages", "--file", "七年级 下册"])
    assert a.subject == "语文"


def test_chinese_stage_specs_order_and_dry_run():
    a = parse_args(["--chinese-passages", "--subject", "语文",
                    "--file", "七年级 下册"])
    specs = import_cli.chinese_stage_specs(a, "语文/初中/统编版/七年级/下册/书")
    assert [s[0] for s in specs] == ["toc", "extract", "load"]
    assert specs[0][1][:3] == ["--toc", "--book", "语文/初中/统编版/七年级/下册/书"]
    assert specs[2][1][-1] != "--overwrite-existing"

    d = parse_args(["--chinese-passages", "--file", "七年级 下册", "--dry-run"])
    specs_d = import_cli.chinese_stage_specs(d, "语文/初中/统编版/七年级/下册/书")
    assert [s[0] for s in specs_d] == ["toc"]
    assert "--dry-run" in specs_d[0][1]

    o = parse_args(["--chinese-passages", "--file", "七年级 下册",
                    "--overwrite-existing", "--limit", "3"])
    specs_o = import_cli.chinese_stage_specs(o, "语文/初中/统编版/七年级/下册/书")
    assert "--limit" in specs_o[1][1] and specs_o[1][1][-1] == "3"
    assert "--overwrite-existing" in specs_o[2][1]


def test_execute_chinese_passages_calls_sub_cli_in_order(monkeypatch):
    calls = []
    monkeypatch.setattr(import_cli, "chinese_textbook_main",
                        lambda argv: calls.append(argv) or 0)
    monkeypatch.setattr(import_cli, "_resolve_file", lambda args, cfg: None)

    def fake_resolve(args, cfg):
        args._resolved_rel = "语文/初中/统编版/七年级/下册/书"
        return None

    monkeypatch.setattr(import_cli, "_resolve_file", fake_resolve)
    assert import_cli.main(["--chinese-passages", "--file", "七年级 下册"]) == 0
    assert [c[0] for c in calls] == ["--toc", "--extract", "--load"]
    assert calls[0][1:3] == ["--book", "语文/初中/统编版/七年级/下册/书"]
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_import_cli.py -k chinese -v`
Expected: FAIL（无 `--chinese-passages` / `chinese_stage_specs`）。

- [ ] **Step 3: 实现 import_cli 接入**

在 imports 加入：

```python
from chinese_textbook_cli import main as chinese_textbook_main
```

`parse_args` 的 argument 区加入：

```python
    parser.add_argument("--chinese-passages", action="store_true",
                        help="语文古诗文课本导入（deepseek-flash 直读图片；需 --file/--files 指定课本）")
    parser.add_argument("--skip-toc", action="store_true",
                        help="古诗文导入跳过目录识别（复用已有 candidates.json）")
    parser.add_argument("--overwrite-existing", action="store_true",
                        help="古诗文导入允许更新数据库已有同名篇目（默认跳过已有）")
    parser.add_argument("--limit", type=int, default=None,
                        help="古诗文导入只处理前 N 篇（打样）")
```

在 `parse_args` 返回前（现有冲突检查之后）加：

```python
    if args.chinese_passages:
        conflicts = []
        for given, flag in (
            (args.answers, "--answers"), (args.fix_only, "--fix-only"),
            (args.self_built, "--self-built"), (args.preview, "--preview"),
            (args.reload_paper, "--reload-paper"), (args.cards_only, "--cards-only"),
            (args.questions_only, "--questions-only"),
        ):
            if given:
                conflicts.append(flag)
        if conflicts:
            parser.error("--chinese-passages 只用于古诗文课本导入，不能与 "
                         + " / ".join(conflicts) + " 同用")
        if not (args.file or args.files):
            parser.error("--chinese-passages 需要 --file/--files 指定要导入的课本"
                         "（如 --file \"七年级 下册\"）")
        raw_subjects = str(args.subject or "").replace("，", ",").split(",")
        subjects = {s.strip().lower() for s in raw_subjects if s.strip()}
        if not subjects:
            args.subject = "语文"
        elif not subjects <= {"语文", "chinese"}:
            parser.error("--chinese-passages 只支持语文课本")
```

在 `import_cli.py` 中新增阶段拼装函数：

```python
def chinese_stage_specs(args, resolved_rel: str) -> list[tuple[str, list[str]]]:
    """古诗文课本导入的子阶段 [(stage_key, argv)]；dry-run 只跑 toc 预览。"""
    book = resolved_rel
    specs: list[tuple[str, list[str]]] = []
    if not args.skip_toc:
        argv = ["--toc", "--book", book]
        if args.dry_run:
            argv.append("--dry-run")
        specs.append(("toc", argv))
    if args.dry_run:
        return specs
    if not args.skip_extract:
        argv = ["--extract", "--book", book]
        if args.limit:
            argv += ["--limit", str(args.limit)]
        specs.append(("extract", argv))
    if not args.skip_load:
        argv = ["--load", "--book", book]
        if args.overwrite_existing:
            argv.append("--overwrite-existing")
        specs.append(("load", argv))
    return specs


def _execute_chinese_passages(args) -> int:
    cfg = RefineryConfig.from_env()
    print(f"=== import_cli 古诗文课本导入{' (dry-run)' if args.dry_run else ''} ===", flush=True)
    rc = _resolve_file(args, cfg)
    if rc is not None:
        return rc
    resolved = getattr(args, "_resolved_rel", None)
    if not resolved:
        print("[ERROR] 未能解析出唯一课本目录", flush=True)
        return 2
    specs = chinese_stage_specs(args, resolved)
    labels = {"toc": "1/3 目录识别（deepseek-flash）",
              "extract": "2/3 正文/字词/译文提取与自检（deepseek-flash）",
              "load": "3/3 入库 chinese_passages"}
    for key, argv in specs:
        label = labels[key]
        print(f"=== {label} ===", flush=True)
        print(f"    argv: {' '.join(argv)}", flush=True)
        code = chinese_textbook_main(argv)
        if code not in (None, 0):
            print(f"[ERROR] {label} 返回 {code}，已停止；后续阶段未执行", flush=True)
            return code
    print("=== 完成 ===", flush=True)
    return 0
```

`_execute` 最顶部（在 `answers_only` / `self_built` 逻辑之前）加入：

```python
    if getattr(args, "chinese_passages", False):
        return _execute_chinese_passages(args)
```

注意：`_main` 对 `--files` 会逐个 keyword 复制 args 调 `_execute`；每个 keyword 独立走上述流程，天然支持多本；`--limit` 仅用于调试。

- [ ] **Step 4: 跑测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_import_cli.py -v`
Expected: 全部 PASS（含既有全部用例与新增 chinese 用例）。

- [ ] **Step 5: 提交**

```bash
git add tools/data-refinery/src/import_cli.py tools/data-refinery/tests/test_import_cli.py
git commit -m "feat(import_cli): add --chinese-passages entry for textbook import"
```

---

### Task 9: 提示词输出 fixture 回归 + 文档更新 + 最终验收

**Files:**
- Create: `tools/data-refinery/tests/fixtures/chinese_textbook/*.json`（从已跑出的 `output/prompt_eval/chinese_flash/` 复制）
- Create: `tools/data-refinery/tests/test_chinese_textbook_prompt_fixtures.py`
- Modify: `docs/data-refinery-使用手册.md`（新增 §4.11 并给 §4.9 加指向新入口的注记）
- Modify: `docs/ai-core-changelog.md`（追加 2026-12-21 变更条目）
- Test: `tools/data-refinery/tests/test_chinese_textbook_prompt_fixtures.py`

**Interfaces:**
- 利用已实测的 deepseek-flash 真实输出作离线回归：验证提示词输出结构、正文与字词数量、关键生僻字，不再依赖 SQL/网络。

- [ ] **Step 1: 复制已验证 fixture**

```bash
mkdir -p tools/data-refinery/tests/fixtures/chinese_textbook
cp tools/data-refinery/output/prompt_eval/chinese_flash/toc_9shang_ds.json \
   tools/data-refinery/output/prompt_eval/chinese_flash/toc_7xia_ds.json \
   tools/data-refinery/output/prompt_eval/chinese_flash/shuidiaogetou_final_ds.json \
   tools/data-refinery/output/prompt_eval/chinese_flash/shiwucongjunzheng4_ds.json \
   tools/data-refinery/output/prompt_eval/chinese_flash/yueyanglouji_temp0_ds.json \
   tools/data-refinery/output/prompt_eval/chinese_flash/sunquanquanxue4_ds.json \
   tools/data-refinery/tests/fixtures/chinese_textbook/
```

- [ ] **Step 2: 写 fixture 测试**

创建 `tests/test_chinese_textbook_prompt_fixtures.py`：

```python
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
    # fixture 是古文/现代文混合过滤后的结果？这里重新统计 ancient 条目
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
```

- [ ] **Step 3: 跑 fixture 测试确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_textbook_prompt_fixtures.py -v`
Expected: 全部 PASS。

- [ ] **Step 4: 更新使用手册与 changelog**

`docs/data-refinery-使用手册.md`：

- 在 §4.9 开头加一段：

```markdown
> **2026-12-21 起新入口**：语文古诗文课本导入改走
> `python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"`
> （deepseek-flash 直读图片；正文+字词+逐句译文/整篇译文同一次提取；默认跳过已有篇目、
> 默认 `memorize_required=1`、`genre` 由模型给出）。本节旧的 `dictation_cli.py` / MinerU
> 流程与脚本暂保留待讨论，见 §4.11。
```

- 在 §4.10 之后新增 §4.11：写清唯一入口、单本/多本命令、`--dry-run`/`--skip-toc`/`--skip-extract`/`--skip-load`/`--overwrite-existing`/`--limit`、`temperature=0`、产物路径与四个文件、三种失败进 `-unresolved.md`、不覆盖已有行、`memorize_required=1` 与 `genre` 口径，以及「旧 B 类脚本暂不删除」。

`docs/ai-core-changelog.md` 追加一节 `## 2026-12-21 新增（语文古诗文课本图片直读 deepseek-flash：import_cli --chinese-passages）`，记录：新入口与子脚本、默认只导新课本+跳过已有、默认必背=1、模型输出 genre、`temperature=0`、提示词质量门结果、旧脚本保留不动。

- [ ] **Step 5: 最终验证**

Run:

```bash
cd tools/data-refinery && python3 -m pytest \
  tests/test_llm.py tests/test_interpretation_split.py tests/test_dictation_loader.py \
  tests/test_chinese_textbook_images.py tests/test_chinese_textbook_client.py \
  tests/test_chinese_textbook_extract.py tests/test_chinese_textbook_cli.py \
  tests/test_import_cli.py tests/test_chinese_textbook_prompt_fixtures.py -q
```

Expected: 全部 PASS；如果全量回归环境允许，再跑 `python3 -m pytest tests -q`（注意现有 changelog 记录：全量需离线端点，否则 `test_import_cli` 会真去连 LLM）。

人工冒烟（不写库只预览）：

```bash
cd tools/data-refinery
python3 src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级" --dry-run
python3 src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级" --skip-load
```

检查：只命中 `语文/初中/统编版/七年级/下册/...`；`candidates.json` 19 篇；`<book>.jsonl` 含 `body/key_terms/sentences/full_translation/genre`；`-review.md` 有 篇名/作者/朝代/体裁/字数/句数/字词数/来源页；`-unresolved.md` 无意外失败；九上/九下未被选中/修改。

- [ ] **Step 6: 提交**

```bash
git add tools/data-refinery/tests/fixtures/chinese_textbook \
        tools/data-refinery/tests/test_chinese_textbook_prompt_fixtures.py \
        docs/data-refinery-使用手册.md docs/ai-core-changelog.md
git commit -m "test+docs(chinese-textbook): add prompt fixtures and manual section"
```

---

## 执行后检查清单

- [ ] `git diff --name-only` 中**没有** `dictation_locate.py` / `dictation_slice.py` / `dictation_repair.py` / 旧 `dictation_*.txt` / 旧 `dictation_cli.py` 的改动或删除。
- [ ] 新增模块/CLI/提示词全部只有新文件（除 `llm.py`、`interpretation_split.py`、`dictation_loader.py`、`import_cli.py` 的必要小改）。
- [ ] `import_cli.py --chinese-passages` 不给 `--file/--files` 时退出码非 0；给了 `--subject 语文 --term 下册 --file "七年级"` 只选七下。
- [ ] 单元测试全绿，fixture 回归全绿；真实 `--skip-load` 冒烟输出中 `key_terms` 带 `sentenceIndex`、`sentences` 拼接等于 `body`、`genre` 为 `poem|prose`。
- [ ] 未改数据库 schema、未触碰已有九上/九下数据。
