"""自建专题卷：手工 Markdown 的格式归一与元数据构造。

与正式试卷（MinerU 转出、题号/答案分散在页面上）不同，自建卷是老师手写的
单文件：

    ## 试卷
    1. 题干……
    ![](images/fig1.jpg)
    ## 参考答案
    1.
    ### 答案
    ……
    ### 思路
    ……
    ### 解析
    ……（可内嵌 <svg>）

现有切题器只认 `答案：`（带冒号）/`【答案】`，且 `解析` 按正式卷口径归到
`approach`（思路）。自建卷需要：
- 小标题冒号可有可无；
- `解析` 写 `explanation`（前端「解析」），`思路` 写 `approach`；
- 目录不在 `学科/学段/学期/年份` 下也能生成 `PaperMeta`。

本模块只被 `--self-built` 分支调用，正式试卷路径不受影响。
"""

import hashlib
import re
import shutil
from datetime import datetime
from pathlib import Path
from typing import Callable

from paper_meta import PaperMeta

_IMAGE_REF_RE = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")
# 自建卷常从题库复制别的卷的规范图片引用（questions/math/<旧hash>/...）。
# publish 见 questions/ 会当成已物化而原样保留，导致新卷挂到旧卷资源目录。
_CANONICAL_LOCAL_PREFIXES = ("questions/", "textbooks/", "materials/", "material/")

# 答案区标题：`## 答案` / `# 参考答案`；只认 1-2 级，避免把每题 `### 答案` 当区标题。
_ANSWER_SECTION_RE = re.compile(r"^#{1,2}\s*(?:参考)?答案\s*$")

# 每题小标题：`### 答案` / `### 思路` / `### 解析`，冒号可有可无。
# (?=...) 挡住「答案解析」这类正文式标题被误切成「答案：解析」。
_LABEL_RE = re.compile(
    r"^(?P<indent>[ \t]{0,3})(?P<hashes>#{3,6})[ \t]*"
    r"(?P<label>答案|正确答案|参考答案|思路|解题思路|解析|分析|详解|解答|点评|点睛)"
    r"(?=[ \t:：（(]|$)[ \t]*(?P<rest>.*)$"
)

# 自建卷里「解析/分析」就是详细过程，统一改成「详解」——
# 现有 answer_sections 的标签映射里只有 详解/解答/点评/点睛 进 explanation。
_LABEL_CANONICAL = {
    "答案": "答案",
    "正确答案": "答案",
    "参考答案": "答案",
    "思路": "思路",
    "解题思路": "思路",
    "解析": "详解",
    "分析": "详解",
    "详解": "详解",
    "解答": "解答",
    "点评": "点评",
    "点睛": "点睛",
}

_LEVEL_TO_BAND = {"小学": "primary", "初中": "junior", "高中": "senior"}
_DEFAULT_GRADE = {"primary": "六年级", "junior": "初三", "senior": "高三"}
_GRADE_OPTIONS = ["初一", "初二", "初三", "高一", "高二", "高三"]
_GRADE_RE = re.compile(r"(初[一二三]|高[一二三]|小[一二三四五六])")
_PAPER_TITLE_RE = re.compile(r"^#{1,2}\s*试卷\s*[:：]\s*(.+?)\s*$", re.MULTILINE)
_YEAR_RE = re.compile(r"(?:19|20)\d{2}")
_EXAM_RE = re.compile(r"零模|模拟[一二三]|[一二三]模|期中|期末")
_EXAM_LABELS = {
    "一模": "模拟一",
    "二模": "模拟二",
    "三模": "模拟三",
}
_VALID_EXAMS = {"期中", "期末", "模拟一", "模拟二", "零模"}
_TERM_OPTIONS = ["上学期", "下学期"]


def normalize_self_built_markdown(text: str) -> tuple[str, int]:
    """把自建卷的答案小标题归一成现有解析器认识的格式。

    - 答案区标题统一成 `# 参考答案`；
    - 每题 `### 答案/思路/解析` → `### 答案：/思路：/详解：`（缺冒号就补）；
    - 只在答案区生效，题目区不动；``` 围栏内不动；
    - 已规范的行输出不变（幂等）。

    Returns:
        (归一后的全文, 实际改动的行数)
    """
    out: list[str] = []
    in_answers = False
    in_fence = False
    changes = 0

    for line in (text or "").split("\n"):
        stripped = line.strip()

        if stripped.startswith("```"):
            in_fence = not in_fence
            out.append(line)
            continue
        if in_fence:
            out.append(line)
            continue

        if _ANSWER_SECTION_RE.match(stripped):
            new_line = "# 参考答案"
            out.append(new_line)
            in_answers = True
            if new_line != line:
                changes += 1
            continue

        if in_answers:
            m = _LABEL_RE.match(line)
            if m:
                label = m.group("label")
                canonical = _LABEL_CANONICAL[label]
                rest = m.group("rest").strip()
                if rest.startswith(("：", ":")):
                    rest = "：" + rest[1:].lstrip()
                elif rest:
                    rest = "：" + rest
                else:
                    rest = "："
                new_line = (
                    f"{m.group('indent')}{m.group('hashes')} {canonical}{rest}"
                )
                out.append(new_line)
                if new_line != line:
                    changes += 1
                continue

        out.append(line)

    return "\n".join(out), changes


def materialize_self_built_images(
    md_path: Path,
    text: str,
    assets_root: Path,
) -> tuple[str, int]:
    """把自建卷里「别的卷的规范图片引用」拷到本卷 images/，并改写为相对引用。

    老师写自建卷时经常直接复制题库里的 `questions/math/<旧hash>/1/stem_01.jpg`。
    publish 看到 `questions/` 会认为已经物化，原样保留，于是新卷挂到了旧卷的
    资源目录（目录对不上）。这里把源文件复制到 md 同级的 `images/`，改写成
    `images/selfbuilt_<hash>.jpg`，后续 publish 会按本卷 source_key 重新物化。

    只处理本地规范前缀（questions/textbooks/materials/material）；http/data/
    `/assets/` 原样保留。源文件不存在时告警并保留原引用。
    """
    images_dir = md_path.parent / "images"
    copied: dict[str, str] = {}

    def replace(match: re.Match) -> str:
        ref = match.group(1)
        if not ref.startswith(_CANONICAL_LOCAL_PREFIXES):
            return match.group(0)
        src = assets_root / ref
        if not src.is_file():
            print(f"[WARN] [self-built] 图片源不存在，保留原引用：{ref}"
                  f"（查找 {src}）", flush=True)
            return match.group(0)
        if ref not in copied:
            digest = hashlib.sha1(ref.encode("utf-8")).hexdigest()[:10]
            name = f"selfbuilt_{digest}{src.suffix or '.png'}"
            dst = images_dir / name
            if not dst.exists():
                images_dir.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
            copied[ref] = f"images/{name}"
        return match.group(0).replace(f"]({ref})", f"]({copied[ref]})")

    new_text = _IMAGE_REF_RE.sub(replace, text or "")
    return new_text, len(copied)


def _first_year(value) -> int | None:
    if not value:
        return None
    match = _YEAR_RE.search(str(value))
    return int(match.group(0)) if match else None


def _semester_hint(value) -> str | None:
    raw = (value or "").lower()
    if any(marker in raw for marker in ("下", "second", "下册")):
        return "second"
    if any(marker in raw for marker in ("上", "first", "上册")):
        return "first"
    return None


def _exam_type_hint(value) -> str | None:
    match = _EXAM_RE.search(value or "")
    if not match:
        return None
    label = _EXAM_LABELS.get(match.group(0), match.group(0))
    return label if label in _VALID_EXAMS else None


def build_self_built_meta(
    rel_jsonl: str | Path,
    text: str,
    *,
    year=None,
    term=None,
    grade=None,
    semester=None,
    exam_type=None,
    ask_choice: Callable[[str, list[str], str | None], str | None] | None = None,
) -> PaperMeta | None:
    """按「学科/学段」目录 + 文件名构造自建卷元数据。

    路径不足两段或学段不认识时返回 None（宁可不建卷，也不拼假数据）。
    年级/学期/年份/考试阶段优先取显式参数、文件名或卷面标题；仍缺失时通过
    ``ask_choice`` 询问用户。默认值只在兼容旧调用（未注入 ask_choice）时使用。
    """
    rel = str(rel_jsonl).replace("\\", "/")
    parts = Path(rel).parts
    if len(parts) < 2:
        return None

    subject, level = parts[0], parts[1]
    grade_band = _LEVEL_TO_BAND.get(level)
    if not subject or grade_band is None:
        return None

    stem = Path(rel).stem
    grade_match = _GRADE_RE.search(stem)
    title_match = _PAPER_TITLE_RE.search(text or "")
    title = title_match.group(1).strip() if title_match else stem

    title_grade = _GRADE_RE.search(title)
    grade = grade or (grade_match.group(1) if grade_match else None) \
        or (title_grade.group(1) if title_grade else None)
    semester = semester or _semester_hint(term) or _semester_hint(stem) \
        or _semester_hint(title)
    exam_type = exam_type or _exam_type_hint(stem) or _exam_type_hint(title)
    year = _first_year(year) or _first_year(stem) or _first_year(title)

    if not grade:
        grade = ask_choice("年级", _GRADE_OPTIONS,
                           _DEFAULT_GRADE[grade_band]) if ask_choice \
            else _DEFAULT_GRADE[grade_band]
        if not grade:
            return None
    if not semester:
        semester_answer = ask_choice("学期", _TERM_OPTIONS, "上学期") if ask_choice else None
        semester = _semester_hint(semester_answer) if ask_choice else "first"
        if not semester:
            return None
    if exam_type not in _VALID_EXAMS:
        exam_type = ask_choice(
            "考试阶段", ["期中", "期末", "模拟一", "模拟二", "零模"], "期末",
        ) if ask_choice else "期末"
        exam_type = _exam_type_hint(exam_type)
        if not exam_type:
            return None
    if year is None:
        current_year = datetime.now().year
        year_answer = ask_choice(
            "年份", [str(current_year - i) for i in range(3)], str(current_year),
        ) if ask_choice else str(current_year)
        year = _first_year(year_answer)
        if year is None:
            return None

    return PaperMeta(
        subject=subject,
        grade=grade,
        grade_band=grade_band,
        semester=semester,
        year=year,
        district="",
        exam_type=exam_type,
        file_type="试卷",
        title=title,
        location=None,
    )
