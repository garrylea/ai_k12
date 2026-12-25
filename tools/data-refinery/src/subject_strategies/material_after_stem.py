"""语文「题后材料」找回：题号之后出现的独立材料块归到引用它的题。

切题状态机只把「题号之前」的材料挂给当前/下一题（`between_material` 是单向的），
题后材料遇到下一节标题就被清掉（海淀 202507 模拟二题12 的《行香子》就是这么丢的）。
本模块作为 `split_page` 的后置钩子运行，读原始 lines，不改状态机：

1. 找候选块：题号之后、下一节/大题/答案区之前的独立标题 + 长正文；
2. 定归属：优先题干里的 `《标题》` 精确引用，其次是「本节唯一带未决指代标记的题目」；
3. 判不出时留 pending 记录交 LLM 兜底（`question_extract._resolve_post_material_llm`），
   绝不猜、绝不写进题干。
"""

from __future__ import annotations

import re

from question_splitter import (
    is_answer_keyword, is_group_header, is_main_stem, is_part_header, is_section_header,
)

_BOOK_TITLE_RE = re.compile(r"《([^》]{1,40})》")
_UNRESOLVED_RE = re.compile(
    r"本诗|这首词|该诗|上述材料|上面材料|以上材料|上文|画线句|相关句子|结合材料|下面材料"
)
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_HEAD_RE = re.compile(r"^\s*#{1,6}\s*(.+?)\s*$")
_PUNCT_RE = re.compile(r"[。！？；：:，,、0-9A-Za-z《》]")
# 带圈数字（①②③…⑳）是选项/子项序号，绝不是材料标题（2026-11-22 海淀模拟一
# 行45「②铸魂育人」被误认成《第三站》的标题，把整段串进 Q2 材料）。
_CIRCLED_ITEM_RE = re.compile(r"^\s*[①-⑳]")
MIN_BLOCK_CJK = 40
MIN_BODY_CHARS = 30


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def _cjk_len(text: str) -> int:
    return len(_CJK_RE.findall(text or ""))


def _is_boundary(line: str) -> bool:
    """小节/大题/部分/答案区边界；普通 `##` 标题（如 `## 秦观`）不是边界。"""
    return bool(
        is_section_header(line)
        or is_group_header(line)[0]
        or is_part_header(line)[0]
        or is_answer_keyword(line)
    )


def _stem_lines(lines: list[str]) -> list[tuple[int, int]]:
    """[(题号, 行号)]，答案区之后不再收，避免答案题号冒充主题号。"""
    out: list[tuple[int, int]] = []
    for i, line in enumerate(lines):
        if is_answer_keyword(line):
            break
        ok, number = is_main_stem(line)
        if ok and number is not None:
            out.append((number, i))
    return out


def _title_at(lines: list[str], i: int) -> str | None:
    """i 行是否是一个独立材料标题（短、纯中文、后面有长正文）。"""
    line = lines[i].strip()
    if not line or _is_boundary(line) or is_main_stem(line)[0]:
        return None
    if _CIRCLED_ITEM_RE.match(line):       # ①②③ 序号行不是标题
        return None
    m = _HEAD_RE.match(line)
    is_heading = m is not None           # i 自身是 markdown 标题
    title = (m.group(1) if m else line).strip()
    if not (2 <= len(title) <= 12) or _PUNCT_RE.search(title):
        return None
    scanned = 0
    for j in range(i + 1, min(i + 6, len(lines))):
        nxt = lines[j].strip()
        if not nxt:
            continue
        if nxt.startswith("#"):
            # 自身是标题时，紧随的下一个标题是作者/篇名子标题（如「## 行香子」
            # 后的「## 秦观」），属同一材料块，跳过继续找正文。
            if is_heading:
                continue
            # 普通小标题后遇到 markdown 标题 = 另一节，不能跨节认领正文。
            return None
        if _is_boundary(nxt) or is_main_stem(nxt)[0]:
            return None
        if len(nxt) >= MIN_BODY_CHARS:
            return title
        scanned += 1
        if scanned >= 4:
            return None
    return None


def find_post_material_blocks(lines: list[str]) -> list[dict]:
    """找题号之后、边界之前的独立材料块；每道题最多取一块。

    返回 dict：``start``/``end``（0-based，end 不含）、``title``、``text``。
    """
    stems = _stem_lines(lines)
    stem_indexes = {idx for _, idx in stems}
    blocks: list[dict] = []
    seen: set[str] = set()

    for _number, stem_idx in stems:
        end = len(lines)
        block_heading: int | None = None
        for j in range(stem_idx + 1, len(lines)):
            stripped = lines[j].strip()
            if j in stem_indexes or _is_boundary(lines[j]):
                end = j
                break
            if stripped.startswith("#"):
                # 块内第一个 markdown 标题是材料标题本身（如「## 行香子」）。
                if block_heading is None:
                    block_heading = j
                    continue
                # 再遇到 # 标题：若中间夹过正文，说明是新的一节材料（如「## 第三站」），
                # 块到此为止；若只是紧随的作者/篇名子标题（「## 秦观」），继续累积。
                between = [lines[k].strip() for k in range(block_heading + 1, j)]
                if any(b and not b.startswith("#") for b in between):
                    end = j
                    break
        for i in range(stem_idx + 1, end):
            title = _title_at(lines, i)
            if not title:
                continue
            text = "\n".join(lines[i:end]).rstrip()
            if _cjk_len(text) < MIN_BLOCK_CJK:
                break
            key = _norm(title)
            if key in seen:
                break
            seen.add(key)
            blocks.append({"start": i, "end": end, "title": title, "text": text})
            break
    return blocks


def _section_start(lines: list[str], block_start: int) -> int:
    for i in range(block_start - 1, -1, -1):
        if is_section_header(lines[i]):
            return i
    return 0


def _candidates(questions, lines: list[str], block: dict) -> list:
    """与材料块同一小节、且位于块之前的题（按题号顺序）。"""
    section = _section_start(lines, block["start"])
    by_order = {}
    for order, idx in _stem_lines(lines):
        by_order.setdefault(order, idx)
    out = [q for q in questions
           if section <= by_order.get(q.group_order, -1) < block["start"]]
    return sorted(out, key=lambda q: q.group_order)


def resolve_owner(questions, block: dict, lines: list[str]) -> tuple[int | None, str]:
    """返回 (题号, 口径)；口径 = exact | nearest | ambiguous | none。"""
    candidates = _candidates(questions, lines, block)
    if not candidates:
        return None, "none"

    section_line = lines[_section_start(lines, block["start"])]
    title = _norm(block["title"])

    exact: list = []
    marked: list = []
    for q in candidates:
        content = q.content or ""
        current = q.material_text or ""
        refs = {_norm(t) for t in _BOOK_TITLE_RE.findall(content)}
        refs = {t for t in refs if t and t not in _norm(current) and t not in _norm(section_line)}
        if title in refs:
            exact.append(q)
        if _UNRESOLVED_RE.search(content):
            marked.append(q)

    if len(exact) == 1:
        return exact[0].group_order, "exact"
    if len(exact) > 1:
        return None, "ambiguous"
    if len(marked) == 1:
        return marked[0].group_order, "nearest"
    if len(marked) > 1:
        return None, "ambiguous"
    return None, "none"


def append_block(question, text: str) -> None:
    """把找回块追加到 material_text，同时记下原标题给人标注/写 JSONL 时拆分。"""
    base = getattr(question, "post_material_base", None)
    if base is None:
        base = question.material_text or ""
        question.post_material_base = base
    question.material_text = base.rstrip() + "\n\n" + text.strip()
    question.post_material_appended = text.strip()


def attach_post_material(questions, lines: list[str], paper_stem: str = "") -> int:
    """split_page 后置钩子：真正挂材料，模糊块留 pending 交 LLM。返回挂上的块数。"""
    blocks = find_post_material_blocks(lines)
    hits = 0
    for block_id, block in enumerate(blocks):
        candidates = _candidates(questions, lines, block)
        # 去重限「同节」：同节某题材料已含该块（标题或全文）=已挂过，跳过；
        # 跨节同名（下一节另一个「材料一」）不算已挂，不跳过
        # （2026 海淀二模 15 题曾被 17 题的同名材料一误伤）。
        block_section = _section_start(lines, block["start"])
        stem_idx = {n: i for n, i in _stem_lines(lines)}
        title_n = _norm(block["title"])
        text_n = _norm(block["text"])
        already = False
        for q in questions:
            qi = stem_idx.get(q.group_order)
            if qi is None or _section_start(lines, qi) != block_section:
                continue
            mat = _norm(q.material_text or "")
            if title_n in mat or text_n in mat:
                already = True
                break
        if already:
            continue
        owner, status = resolve_owner(questions, block, lines)
        if status in ("exact", "nearest"):
            for q in questions:
                if q.group_order == owner:
                    append_block(q, block["text"])
                    hits += 1
                    print(f"[post-material] {paper_stem}: 题{owner} ← 《{block['title']}》"
                          f"@{block['start'] + 1}（{status}）", flush=True)
                    break
        elif status == "ambiguous":
            pending = {
                "block_id": block_id,
                "block_text": block["text"],
                "block_line": block["start"] + 1,
                "candidate_orders": [q.group_order for q in candidates],
                "section_key": lines[_section_start(lines, block["start"])],
                "stems": {str(q.group_order): (q.content or "")[:200] for q in candidates},
                "block_excerpt": block["text"][:200],
            }
            for q in candidates:
                q.post_material_pending = (q.post_material_pending or []) + [pending]
            print(f"[post-material] {paper_stem}: 题后材料《{block['title']}》归属不明"
                  f"（候选 {pending['candidate_orders']}），交 LLM 复核", flush=True)
    return hits


# 题干显式说「在后面语段…填写」→ 题后「材料N/注」归材料、末尾带空的语段归题干。
_FILL_RE = re.compile(r"在后面语段.*填写|横线上填写|横线处填写")
# 仅真题干两段式（「后面语段/下面横线/上文横线」）走本钩子；「在文段横线处填写…恰当
# 的一项是」是选择题，不能把 A/B/C 选项当私有材料（东城模拟一 Q3）。
_FILL_PASSAGE_RE = re.compile(
    r"后面语段|语段[^\n。]{0,12}(?:横线|填写)|"
    r"(?:下面|后面|上文|下列)[^\n。]{0,6}横线"
)
# 空标记：带圈数字前后是空白/引号/标点。排除材料注释的 <sup>⑥</sup> 上标角注。
_BLANK_RE = re.compile(r"[“\"\s][①-⑳]|[①-⑳][”\"\s，,。；;]|_{2,}")


def _stem_index(lines: list[str]) -> dict[int, int]:
    idx: dict[int, int] = {}
    for i, line in enumerate(lines):
        if is_answer_keyword(line):
            break
        ok, n = is_main_stem(line)
        if ok:
            idx[n] = i
    return idx


# MinerU 常把「材料一/材料二」这种小标题粘在题干行尾（如大兴 2026 Q15：
# 「…(3分)材料一」），切题器认不出这是材料标题，材料正文会被并进题干。
# 从题干行尾剥出小标题，作为私有材料区第一行补回。
_GLUED_MATERIAL_HEAD_RE = re.compile(r"\s*(材料[一二三四五六七八九十\d]+)\s*$")


def _set_post_material(question, text: str) -> None:
    """把私有材料记到题后材料通道：写 JSONL 时与共享文章拆成两列。"""
    text = text.strip()
    current = (question.material_text or "").strip()
    appended = getattr(question, "post_material_appended", None)
    if appended and current.endswith(appended.strip()):
        base = current[: -len(appended.strip())].rstrip()
    elif text and text in current:
        base = current.replace(text, "", 1).strip()
    else:
        base = current
    question.post_material_base = base
    question.post_material_appended = text
    question.material_text = ((base + "\n\n" + text).strip() if base else text)


def attach_fill_paragraph(questions, lines: list[str]) -> int:
    """语段归题干：题干显式指代「后面语段填写」时，题后末尾带空段落进 content，
    其前的材料N/注进 material。块边界靠「最后一个带空标记的非注/非取材行」定位。

    私有材料落 post_material_appended（写 JSONL 时拆到 _post_material_text，
    publish 在共享文章外置后再注回 material_text，避免和共享文章混成一组）。
    """
    idx = _stem_index(lines)
    hits = 0
    for q in questions:
        if not _FILL_RE.search(q.content or ""):
            continue
        if not _FILL_PASSAGE_RE.search(q.content or ""):
            continue
        i = idx.get(q.group_order)
        if i is None:
            continue
        j = i + 1
        region: list[str] = []
        while j < len(lines):
            l = lines[j].strip()
            if is_main_stem(l)[0] or _is_boundary(l):
                break
            if l:
                region.append(l)
            j += 1
        k = None
        for t in range(len(region) - 1, -1, -1):
            l = region[t]
            if l.startswith(("#", "注", "（取材", "(取材")):
                continue
            if _BLANK_RE.search(l):
                k = t
                break
        if k is None:
            continue
        tail = "\n".join(region[k:])
        head_lines = region[:k]

        # 题干行尾粘着的「材料一」：剥出小标题，内容另算（见 _GLUED_MATERIAL_HEAD_RE）
        c_lines = (q.content or "").split("\n")
        first_idx = next((ii for ii, l in enumerate(c_lines) if l.strip()), None)
        glued_head = None
        if first_idx is not None and head_lines:
            m = _GLUED_MATERIAL_HEAD_RE.search(c_lines[first_idx].rstrip())
            if m:
                glued_head = m.group(1)
                c_lines[first_idx] = c_lines[first_idx].rstrip()[:m.start()].rstrip()

        # 无标题题后材料可能已被主切题器整段塞进 content：把属于 head 的行从
        # content 剥掉，再补末尾语段（否则 35中 q17 / 大兴 Q15 材料混进题干重复）。
        head_norm = {_norm(l) for l in head_lines}
        kept = [l for l in c_lines if _norm(l) not in head_norm]
        while kept and not kept[-1].strip():
            kept.pop()
        body = "\n".join(kept).strip()
        if tail and _norm(tail) not in _norm(body):
            body = (body + "\n\n" + tail).strip() if body else tail
        q.content = body

        head_full = "\n".join(([glued_head] if glued_head else []) + head_lines).strip()
        if head_full:
            _set_post_material(q, head_full)
        hits += 1
    return hits


def merge_placeholder_material(questions) -> int:
    """题干引用【甲】【乙】而材料缺其一时，回补同大题内含该标记的前题材料块。"""
    hits = 0
    for q in questions:
        need = set(re.findall(r"【([甲乙丙丁])】", q.content or ""))
        have = set(re.findall(r"【([甲乙丙丁])】", q.material_text or ""))
        miss = need - have
        if not miss:
            continue
        add: list[str] = []
        for prev in questions:
            if prev.group_order >= q.group_order or prev.group_id != q.group_id:
                continue
            pm = prev.material_text or ""
            if any(f"【{m}】" in pm for m in miss):
                add.append(pm)
                have |= set(re.findall(r"【([甲乙丙丁])】", pm))
                miss = need - have
            if not miss:
                break
        if add:
            q.material_text = ("\n\n".join(add) + "\n\n" + (q.material_text or "")).strip()
            hits += 1
    return hits


def attach_post_stem_semantics(questions, lines: list[str]) -> int:
    """题后语义组合钩子：语段归题干 + 跨块占位材料回补。"""
    return attach_fill_paragraph(questions, lines) + merge_placeholder_material(questions)