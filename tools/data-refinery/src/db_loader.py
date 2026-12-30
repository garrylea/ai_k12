"""db_loader：把 published JSONL 加载进 MySQL，并派生教材结构（textbook_versions/semesters/units/lessons）。

本模块拆分为：
- 纯函数（subject 归一、rel_path 解析、中文数字、lesson_id 解析、sort_order 重排）：可单测。
- DbLoader 类：连库、find-or-create 结构、入库 cards/questions（集成测试覆盖）。
"""

import hashlib
import re
import unicodedata
from pathlib import Path

# ---------- subject 归一 ----------

SUBJECT_ALIASES = {
    "math": "math",
    "chem": "chemistry",
    "chemistry": "chemistry",
    "physics": "physics",
    "chinese": "chinese",
    "biology": "biology",
    "history": "history",
    "geography": "geography",
    "politics": "politics",
    "english": "english",
}


def normalize_subject(alias: str | None) -> str | None:
    """LLM 输出的 subject_id 别名（如 chem）归一到 subjects.canonical code。"""
    if not alias:
        return alias
    return SUBJECT_ALIASES.get(alias, alias)


# ---------- 题干规范化与去重哈希 ----------

def normalize_content(content: str | None) -> str:
    """题干规范化：NFKC 全半角归一 + 去所有空白 + 转小写。

    用于 content_hash 去重：同一道题不同排版/空白/全半角/大小写归一后哈希相同；
    换数换场景的变式题哈希不同（视为新题）。
    """
    if not content:
        return ""
    s = unicodedata.normalize("NFKC", content)
    s = re.sub(r"\s+", "", s)
    return s.lower()


_MAT_HEAD, _MAT_MID, _MAT_TAIL = 20, 10, 20


def material_fingerprint(material: str | None) -> str:
    """材料指纹：归一后取前 20 + 中点 10 + 后 20 字，避免整段长材料进哈希。

    语文阅读题的题干常是通用句（「文段中的画线句存在问题，请你修改」），
    不同卷材料完全不同；只按题干哈希会把它们合并成同一道 `questions` 行
    （实测 9 份卷共用一个 id，材料/答案互相覆盖）。取头中尾足以区分，
    且材料再长也只多 50 字，不会带来性能问题。
    """
    s = normalize_content(material)
    if not s:
        return ""
    if len(s) <= _MAT_HEAD + _MAT_MID + _MAT_TAIL:
        return s
    mid = len(s) // 2
    return s[:_MAT_HEAD] + s[mid - _MAT_MID // 2:mid + _MAT_MID // 2] + s[-_MAT_TAIL:]


def content_hash(content: str | None, options=None, material: str | None = None,
                 material_url: str | None = None) -> str:
    """题干（+ 选项 + 材料指纹）规范化后的 SHA-256，存 questions.content_hash 去重。

    必须带选项：`下列说法正确的是` 这类题题干相同、选项不同（2026-10-31 实测）。
    必须带材料指纹：跨卷同题干不同材料的语文阅读题不能被合并（2026-11-19 实测
    9 份卷共用一个 questions.id=5167，材料/答案互相覆盖）。
    材料指纹同时覆盖 material_url（语文文章已迁到 materials/ 下的 md 文件）。
    无材料时与旧口径完全一致——存量非材料题的哈希不变。
    """
    base = normalize_content(content)
    sig = options_signature(options)
    if sig:
        base = f"{base}\x1f{sig}"
    mat_input = f"{material_url or ''}\n{material or ''}"
    mat = material_fingerprint(mat_input)
    if mat:
        base = f"{base}\x1fmat:{mat}"
    return hashlib.sha256(base.encode("utf-8")).hexdigest()


# 图片引用与「已是物化产物」的路径前缀（publish 会改写成 questions/ 或 textbooks/）
_IMG_REF_RE = re.compile(r"!\[[^\]]*\]\(([^)]+)\)")
_CANONICAL_IMG_PREFIXES = (
    "questions/", "textbooks/", "materials/", "material/",
    "/assets/", "http://", "https://", "data:",
)


def assert_materialized_images(*, content=None, answer=None, approach=None,
                               explanation=None, material_text=None, options=None,
                               context: str = "") -> None:
    """入库前护栏：题干/答案/解析/材料/选项里的图片引用必须是物化后的规范路径。

    出现 ``images/xxx.jpg`` 这类 md 相对路径，说明这条数据绕过了 publish（例如人工
    补题直写库）。前端会拼成 ``/assets/images/...`` → 404，且破图被 onError 隐藏，
    学生完全看不到图（2026-10-31 北师大实验第 3/4 题事故）。宁可整条拒收，也不要
    静默入库。
    """
    texts = [
        content or "", answer or "", approach or "",
        explanation or "", material_text or "",
    ]
    for opt in options or []:
        texts.append(opt.get("text") or "")
    for text in texts:
        for ref in _IMG_REF_RE.findall(text):
            if not ref.startswith(_CANONICAL_IMG_PREFIXES):
                where = f"{context} " if context else ""
                raise ValueError(
                    f"{where}图片引用未物化：{ref}"
                    f"（必须是 questions/ 或 textbooks/ 开头的规范路径；先跑 publish）")


def options_signature(options) -> str:
    """选项归一签名：只看 label + 文本，不看顺序。

    content_hash 只覆盖题干，而「下列说法正确的是」「下列说法中正确的是」这类
    客观题题干完全相同、只有选项不同（物理/化学极常见，2026-10-31 实测：
    北师大实验卷题7 与题17 因此被当成同一题合并，整卷少了 1 题）。
    去重时用本签名做二次判定：题干哈希相同但选项不同 => 不是同一道题。
    无选项（填空/解答）返回空串，与原行为一致。
    """
    if not options:
        return ""
    data = options
    if isinstance(data, (str, bytes)):
        try:
            data = json.loads(data)
        except Exception:
            return normalize_content(str(options))
    if not isinstance(data, list):
        return ""
    items = []
    for opt in data:
        if not isinstance(opt, dict):
            continue
        items.append((str(opt.get("label") or "").strip(),
                      normalize_content(str(opt.get("text") or ""))))
    items.sort()
    return json.dumps(items, ensure_ascii=False)


# ---------- practice 题面子串校验 ----------

def _normalize_for_match(s: str) -> str:
    """与 content_hash 同口径的轻归一，用于子串校验（NFKC + 去空白 + lower）。"""
    if not s:
        return ""
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"\s+", "", s)
    return s.lower()


def question_text_valid(text: str | None, card_content: str) -> bool:
    """检查 question.text 是否是 card_content 的子串（NFKC 归一后）。

    LLM 摘录的题面应逐字来自卡片正文；若 LLM 改写/幻觉则校验失败。
    容全半角/空白差异（NFKC + 去空白 + lower 后做子串匹配）。
    """
    if not text:
        return False
    return _normalize_for_match(text) in _normalize_for_match(card_content)


def build_content_metadata(groups: list[dict] | None, card_content: str,
                           existing: dict | None) -> dict:
    """构建 content_metadata，合并 existing（如 images/override_scroll），
    对每个 group 的 questions 逐条做子串校验，无效则丢弃；
    若某 group 无有效题则丢弃整个 group；全部 group 无效则置 needs_fallback=True。

    Args:
        groups: [{"intro": str|None, "questions": [{"n":int,"text":str}]}] 或 None
        card_content: 卡片正文（用于子串校验）
        existing: 既有 content_metadata（如 publish 阶段写入的 images）

    Returns:
        合并后的 content_metadata dict
    """
    md = dict(existing or {})
    if groups is not None:
        valid_groups = []
        for g in groups:
            valid_qs = [q for q in g.get("questions", [])
                        if question_text_valid(q.get("text", ""), card_content)]
            if valid_qs:
                g2: dict = {"questions": valid_qs}
                if g.get("intro"):
                    g2["intro"] = g["intro"]
                valid_groups.append(g2)
        if valid_groups:
            md["groups"] = valid_groups
            md["needs_fallback"] = False
        else:
            md.pop("groups", None)
            md["needs_fallback"] = True
    return md


def rebuild_practice_content(groups: list[dict]) -> str:
    """用 labeler 输出的 groups 重组 practice 卡的 content。

    每个 group 的 intro 在前（若有），每题 text 用 \\n\\n 分隔；
    group 之间也用 \\n\\n 分隔。重组后每题独立成段。
    """
    parts: list[str] = []
    for g in groups:
        if g.get("intro") and g["intro"].strip():
            parts.append(g["intro"].strip())
        for q in g.get("questions", []):
            text = q.get("text", "")
            if text.strip():
                parts.append(text.strip())
    return "\n\n".join(parts)


# ---------- rel_path 解析（教材 card） ----------

def parse_book_rel_path(rel: str) -> dict | None:
    """解析教材 card 的 rel_path：subject/grade_band/publisher/grade/term/book/page.jsonl。

    返回 {subject, grade_band, publisher, grade, term, book}；非 6 段结构返回 None。
    """
    parts = Path(rel).parts
    if len(parts) < 7:
        return None
    subject, grade_band, publisher, grade, term, book = parts[:6]
    return {
        "subject": subject,
        "grade_band": grade_band,
        "publisher": publisher,
        "grade": grade,
        "term": term,
        "book": book,
    }


# ---------- 书名版次标记 ----------

_EDITION_RE = re.compile(r"^[（(]([^）)]+)[）)]")


def edition_from_book_name(book: str | None) -> str:
    """从书名提取版次标记：前导括号内容。

    如「（根据2022年版课程标准修订）义务教育教科书·数学九年级上册」
    ->「根据2022年版课程标准修订」；无前导括号返回 ''（旧版，2012 课标）。

    同一版次的九上/九下书名不同但前导括号相同 -> 归同一 textbook_version，
    故只用括号内容、不能用完整书名做版次标识。
    """
    if not book:
        return ""
    m = _EDITION_RE.match(book.strip())
    return m.group(1) if m else ""


# ---------- 中文数字 ----------

_CN_DIGITS = {"零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
              "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNITS = {"十": 10, "百": 100, "千": 1000}


def chinese_to_int(s: str) -> int:
    """中文数字转 int，如 二十六->26、一百零一->101。支持到千位。"""
    total = 0
    cur = 0
    for ch in s:
        if ch in _CN_DIGITS:
            cur = _CN_DIGITS[ch]
        elif ch in _CN_UNITS:
            u = _CN_UNITS[ch]
            if cur == 0:
                cur = 1  # 「十」单独出现视作一十
            total += cur * u
            cur = 0
    total += cur  # 末位数字（如 二十六 的「六」）
    return total


# ---------- lesson_id 解析 ----------

_CHAPTER_RE = re.compile(r"^第([一二三四五六七八九十百零]+)章\s+(.+)$")
_SECTION_RE = re.compile(r"^(\d+)\.(\d+)(?:\.(\d+))?\s+(.+)$")


def parse_lesson_id(label: str | None) -> dict | None:
    """解析 lesson_id 标签 -> {chapter, title, is_overview, section, label}。

    - 章综述「第N章 标题」-> is_overview=True, section=None
    - 节「N.M[.K] 标题」-> is_overview=False, section=(M[,K])
    - 非编号标题（练习等）或 None -> None（调用方应已继承，不应出现）
    """
    if not label:
        return None
    m = _CHAPTER_RE.match(label)
    if m:
        return {"chapter": chinese_to_int(m.group(1)), "title": m.group(2),
                "is_overview": True, "section": None, "label": label}
    m = _SECTION_RE.match(label)
    if m:
        chapter = int(m.group(1))
        sec = [int(m.group(2))]
        if m.group(3):
            sec.append(int(m.group(3)))
        return {"chapter": chapter, "title": m.group(4),
                "is_overview": False, "section": tuple(sec), "label": label}
    return None


# ---------- sort_order 全局重排 ----------

def renumber_sort_order(cards: list[dict]) -> list[dict]:
    """每个 lesson 内跨页把 sort_order 重排为 1..N（输入按页顺序）。

    抽取的 sort_order 是页内序（每页从 1 起），跨页会碰撞 uniq_cards_lesson_sort；
    入库前按 lesson 分组、按出现序全局重排。
    """
    out = []
    per_lesson: dict[str | None, int] = {}
    for c in cards:
        c2 = dict(c)
        lid = c2.get("lesson_id")
        per_lesson[lid] = per_lesson.get(lid, 0) + 1
        c2["sort_order"] = per_lesson[lid]
        out.append(c2)
    return out


# ---------- rel_path 段 -> code 映射 ----------

GRADE_BAND_MAP = {"小学": "primary", "初中": "junior", "高中": "senior"}
TERM_MAP = {"上册": "first", "下册": "second"}
_GRADE_RE = re.compile(r"^(.+)年级$")


def grade_to_code(grade: str) -> str:
    """九年级 -> grade_9（支持中文数字年级）。"""
    m = _GRADE_RE.match(grade)
    if not m:
        return grade
    return f"grade_{chinese_to_int(m.group(1))}"


def _subject_code_by_name_fallback(name: str) -> str:
    """根据 subject 中文名找 code，找不到返回原名。

    映射只在 `subject_codes.SUBJECT_NAME_TO_CODE` 维护一份（道法/道德与法治都在里面）；
    这里再存一份会漂移（2026-11-06：道法目录因缺别名在 extract 直接失败）。
    """
    from subject_codes import SUBJECT_NAME_TO_CODE

    return SUBJECT_NAME_TO_CODE.get(name, name)


def _grade_band_from_path(toc_path: str) -> str:
    """从 TOC 路径推断 grade_band。"""
    if "小学" in toc_path:
        return "primary"
    elif "高中" in toc_path:
        return "senior"
    return "junior"


# ---------- DbLoader ----------

# 按卷面题号重排 paper_questions.question_no（db_loader 与 apply_fixes 共用一份，
# 两处各写一份曾漂移：apply_fixes 漏掉 pq.group_order 优先级，把跨卷共用题的本卷
# 第 9 题写成原卷第 10 题，制造同号题/丢题号，2026-12-17 实测）。
# 跨卷复用题（同 content_hash）的 questions.group_order 是原卷题号，必须优先用本卷
# paper_questions.group_order，不能用 q.group_order 覆盖。
PAPER_QUESTION_RENUMBER_SQL = (
    "UPDATE paper_questions pq "
    "JOIN questions q ON q.id = pq.question_id "
    "JOIN ("
    "  SELECT pq2.question_id, "
    "         ROW_NUMBER() OVER (ORDER BY COALESCE(pq2.group_order, q2.group_order), "
    "                                    q2.sub_no, pq2.question_no) rn"
    "  FROM paper_questions pq2 JOIN questions q2 ON q2.id = pq2.question_id"
    "  WHERE pq2.paper_id=%s) t"
    " ON t.question_id = pq.question_id "
    "SET pq.question_no = COALESCE(pq.group_order, q.group_order, t.rn) "
    "WHERE pq.paper_id=%s"
)

import json  # noqa: E402

import pymysql  # noqa: E402

from lesson_anchor import (  # noqa: E402
    LessonAnchor,
    is_review_label,
    md_page_of,
    parse_chapter_from_content,
    parse_chapter_from_label,
)
from paper_meta import PaperMeta  # noqa: E402


class DbLoader:
    """连 MySQL，find-or-create 教材结构，入库 cards/questions。

    幂等：textbook_versions/semesters/units/lessons 用 find-or-create（按唯一键查再插）；
    cards/questions 用 full-reload（reset_* 先 DELETE 再重插）。
    full-reload 的 DELETE 会被业务表 FK（answers/错题本/variation_questions 等 ON DELETE
    RESTRICT）挡住：business_data_summary() 预检、purge_business_data() 显式清空
    （CLI 需传 --purge-business-data，否则遇业务数据直接报错退出）。
    """

    def __init__(self, host: str, port: int, user: str, password: str, db: str):
        self._conn = pymysql.connect(host=host, port=port, user=user,
                                     password=password, database=db, charset="utf8mb4")
        self._subj_name: dict[str, tuple] = {}   # name -> (id, code)
        self._subj_code: dict[str, int] = {}     # code -> id
        self._tv: dict[tuple, int] = {}          # (subject_code, publisher, gb, edition) -> id
        self._sem: dict[tuple, int] = {}         # (tv, grade, term) -> id
        self._unit: dict[tuple, int] = {}        # (sem, chapter) -> id
        self._lesson: dict[tuple, int] = {}      # (unit, name) -> id

    def close(self):
        self._conn.close()

    # --- 底层 ---
    def _exec(self, sql, args=None):
        with self._conn.cursor() as cur:
            cur.execute(sql, args)
            return cur.rowcount

    def _query(self, sql, args=None):
        with self._conn.cursor() as cur:
            cur.execute(sql, args)
            return cur.fetchall()

    def _count(self, table: str) -> int:
        return self._query(f"SELECT COUNT(*) FROM {table}")[0][0]

    def _table_exists(self, table: str) -> bool:
        """information_schema 查表是否存在（schema.sql 与线上库可能不同步，如 aux_error_books）。"""
        return bool(self._query(
            "SELECT 1 FROM information_schema.tables"
            " WHERE table_schema=DATABASE() AND table_name=%s", (table,)))

    def _column_exists(self, table: str, column: str) -> bool:
        """information_schema 查列是否存在（老库可能未跑迁移，如 questions.answer_verified）。"""
        return bool(self._query(
            "SELECT 1 FROM information_schema.columns"
            " WHERE table_schema=DATABASE() AND table_name=%s AND column_name=%s",
            (table, column)))

    def _delete(self, sql, args=None) -> int:
        """执行 DELETE 并返回影响行数。"""
        with self._conn.cursor() as cur:
            cur.execute(sql, args)
            return cur.rowcount

    # --- full-reload 业务数据守卫 ---
    # 会挡住 full-reload DELETE 的业务表（FK ON DELETE RESTRICT，或经 CASCADE 链传导）：
    # - questions 的 RESTRICT 引用：answers / aux_error_books / main_error_books / variation_questions / exam_answers / remediation_set_items
    #   （practice_questions 的 question_id 是 SET NULL、question_knowledge_points 是 CASCADE，不挡）
    # - textbook_versions 级联链（semesters->units->lessons->cards）的阻挡：
    #   progress.textbook_version_id RESTRICT；homeworks.lesson_id CASCADE 会连带删 homeworks，
    #   再被 homework_submissions.homework_id RESTRICT 挡住。
    QUESTIONS_BLOCKERS = ["answers", "aux_error_books", "main_error_books", "variation_questions", "exam_answers", "remediation_set_items"]
    # 人工/AI 核验内容（answer_importer 写入）的守卫计数键（非真实表名，purge 不按其删表）
    VERIFIED_QUESTIONS_KEY = "questions(answer_verified=1)"
    # practice_results.card_id 是 ON DELETE CASCADE——不挡 DELETE 但会**静默连带删除**
    # 学生练习记录，必须进守卫名单（与 homework_submissions 同理）
    CARDS_BLOCKERS = ["homework_submissions", "practice_results"]  # progress 单独处理（只清 textbook_version_id 非空行）

    def business_data_summary(self, reset_cards: bool, reset_questions: bool) -> dict[str, int]:
        """统计会挡住本次 full-reload 的业务数据行数（>0 的表会让 DELETE 报 FK 1451）。"""
        counts: dict[str, int] = {}
        if reset_questions:
            for t in self.QUESTIONS_BLOCKERS:
                if self._table_exists(t):
                    counts[t] = self._count(t)
            # error_redo_logs 多态挂在错题本上，错题本清空时一并清
            if self._table_exists("error_redo_logs"):
                counts["error_redo_logs"] = self._count("error_redo_logs")
            # 人工/AI 核验内容（answer_importer 写入）无 FK 挡，但 full-reload 会静默丢弃；
            # 计入守卫，让用户显式走 --purge-business-data 或改用增量入库
            if (self._table_exists("questions")
                    and self._column_exists("questions", "answer_verified")):
                verified = self._query(
                    "SELECT COUNT(*) FROM questions WHERE answer_verified=1")[0][0]
                if verified:
                    counts[self.VERIFIED_QUESTIONS_KEY] = verified
        if reset_cards:
            for t in self.CARDS_BLOCKERS:
                if self._table_exists(t):
                    counts[t] = self._count(t)
            if self._table_exists("progress"):
                counts["progress"] = self._query(
                    "SELECT COUNT(*) FROM progress WHERE textbook_version_id IS NOT NULL")[0][0]
        return counts

    def purge_business_data(self, reset_cards: bool, reset_questions: bool) -> dict[str, int]:
        """按 FK 安全顺序清空挡住 full-reload 的业务表（先子表后父表）。

        显式破坏性操作：仅当 CLI 传了 --purge-business-data 才应调用。
        """
        deleted: dict[str, int] = {}
        if reset_questions:
            # exam_sessions 先清：exam_answers.session_id 是 ON DELETE CASCADE 会连带清答案
            # （后续 blockers 里 DELETE FROM exam_answers 为幂等空操作）；
            # exam_sessions 本身不挡 questions DELETE，但答案清空后会话成孤儿，一并清
            # remediation_sets CASCADE 会连带清 groups/items，故只需在 questions 清理前删套题头
            for t in ["exam_sessions", "error_redo_logs", "remediation_sets"] + self.QUESTIONS_BLOCKERS:
                if self._table_exists(t):
                    deleted[t] = self._delete(f"DELETE FROM {t}")
        if reset_cards:
            if self._table_exists("homework_submissions"):
                deleted["homework_submissions"] = self._delete("DELETE FROM homework_submissions")
            # homeworks 经 lessons CASCADE 自动清；只删绑定了旧教材结构的 progress 行
            if self._table_exists("progress"):
                deleted["progress"] = self._delete(
                    "DELETE FROM progress WHERE textbook_version_id IS NOT NULL")
        self._conn.commit()
        return deleted

    # --- subject 查 ---
    def _subject_by_name(self, name: str):
        if name not in self._subj_name:
            row = self._query("SELECT id, code FROM subjects WHERE name=%s", (name,))
            if not row:
                raise ValueError(f"subjects 未 seed name={name!r}")
            self._subj_name[name] = row[0]
        return self._subj_name[name]

    def _subject_id_by_name(self, name: str) -> int:
        return self._subject_by_name(name)[0]

    def _subject_code_by_name(self, name: str) -> str:
        return self._subject_by_name(name)[1]

    def _subject_id_by_code(self, code: str) -> int:
        if code not in self._subj_code:
            row = self._query("SELECT id FROM subjects WHERE code=%s", (code,))
            if not row:
                raise ValueError(f"subjects 未 seed code={code!r}")
            self._subj_code[code] = row[0][0]
        return self._subj_code[code]

    # --- find-or-create 结构 ---
    def _find_or_create_textbook_version(self, subject_code: str, publisher: str,
                                          grade_band: str, edition: str = "") -> int:
        """按 (subject_id, publisher, grade_band, edition) 4 元组 find-or-create。

        edition 为书名前导括号提取的版次标记（edition_from_book_name）：
        ''=旧版（2012 课标），非空如「根据2022年版课程标准修订」。同一出版社
        不同课标版次 -> 各自独立的 textbook_version/semesters/units/lessons/cards。
        code 仅作展示/兜底唯一键（edition 非空时拼进 code 保证不撞 uniq_code）。
        """
        key = (subject_code, publisher, grade_band, edition)
        if key in self._tv:
            return self._tv[key]
        row = self._query(
            "SELECT id FROM textbook_versions WHERE subject_id=%s AND publisher=%s "
            "AND grade_band=%s AND edition=%s",
            (self._subject_id_by_code(subject_code), publisher, grade_band, edition))
        if row:
            self._tv[key] = row[0][0]
            return row[0][0]
        if edition:
            code = f"{subject_code}_{publisher}_{edition}_{grade_band}"
            name = f"{publisher}（{edition}）"
        else:
            code = f"{subject_code}_{publisher}_{grade_band}"
            name = publisher
        self._exec(
            "INSERT INTO textbook_versions (subject_id, name, code, grade_band, publisher, edition, is_active) "
            "VALUES (%s,%s,%s,%s,%s,%s,1)",
            (self._subject_id_by_code(subject_code), name, code, grade_band, publisher, edition),
        )
        tid = self._query(
            "SELECT id FROM textbook_versions WHERE subject_id=%s AND publisher=%s "
            "AND grade_band=%s AND edition=%s",
            (self._subject_id_by_code(subject_code), publisher, grade_band, edition))[0][0]
        self._tv[key] = tid
        return tid

    def _find_or_create_semester(self, tv_id: int, grade_code: str, term_code: str, name: str) -> int:
        key = (tv_id, grade_code, term_code)
        if key in self._sem:
            return self._sem[key]
        row = self._query(
            "SELECT id FROM semesters WHERE textbook_version_id=%s AND grade=%s AND term=%s",
            key,
        )
        if row:
            self._sem[key] = row[0][0]
            return row[0][0]
        grade_num = int(grade_code.replace("grade_", "")) if grade_code.startswith("grade_") else 0
        sort_order = grade_num * 2 + (1 if term_code == "second" else 0)
        self._exec(
            "INSERT INTO semesters (textbook_version_id, name, grade, term, sort_order) "
            "VALUES (%s,%s,%s,%s,%s)",
            (tv_id, name, grade_code, term_code, sort_order),
        )
        sid = self._query(
            "SELECT id FROM semesters WHERE textbook_version_id=%s AND grade=%s AND term=%s", key
        )[0][0]
        self._sem[key] = sid
        return sid

    def _find_or_create_unit(self, sem_id: int, chapter: int, name: str) -> int:
        key = (sem_id, chapter)
        if key in self._unit:
            return self._unit[key]
        row = self._query("SELECT id FROM units WHERE semester_id=%s AND sort_order=%s", key)
        if row:
            self._unit[key] = row[0][0]
            return row[0][0]
        self._exec(
            "INSERT INTO units (semester_id, name, sort_order, is_midterm_boundary) VALUES (%s,%s,%s,0)",
            (sem_id, name, chapter),
        )
        uid = self._query("SELECT id FROM units WHERE semester_id=%s AND sort_order=%s", key)[0][0]
        self._unit[key] = uid
        return uid

    def _find_or_create_lesson(self, unit_id: int, name: str, sort_order: int) -> int:
        key = (unit_id, name)
        if key in self._lesson:
            return self._lesson[key]
        row = self._query("SELECT id FROM lessons WHERE unit_id=%s AND name=%s", key)
        if row:
            self._lesson[key] = row[0][0]
            return row[0][0]
        self._exec(
            "INSERT INTO lessons (unit_id, name, sort_order, is_unit_last) VALUES (%s,%s,%s,0)",
            (unit_id, name, sort_order),
        )
        lid = self._query("SELECT id FROM lessons WHERE unit_id=%s AND name=%s", key)[0][0]
        self._lesson[key] = lid
        return lid

    def _match_lesson_by_name(self, name: str) -> int | None:
        """按 lesson name 查已有 lesson 的 DB id（全局按名查，向后兼容旧调用）。"""
        row = self._query("SELECT id FROM lessons WHERE name=%s", (name,))
        if row:
            return row[0][0]
        return None

    def _lookup_semester(self, info: dict) -> int | None:
        """find-only：按 rel_path 信息（含书名版次标记）查 semester id（不创建；查不到返回 None）。"""
        subject_code = _subject_code_by_name_fallback(info["subject"])
        gb = GRADE_BAND_MAP.get(info["grade_band"], "junior")
        grade_code = grade_to_code(info["grade"])
        term_code = TERM_MAP.get(info["term"], "first")
        edition = edition_from_book_name(info.get("book"))
        row = self._query(
            "SELECT s.id FROM semesters s JOIN textbook_versions tv ON s.textbook_version_id=tv.id "
            "WHERE tv.subject_id=%s AND tv.publisher=%s AND tv.grade_band=%s AND tv.edition=%s "
            "AND s.grade=%s AND s.term=%s",
            (self._subject_id_by_code(subject_code), info["publisher"], gb, edition,
             grade_code, term_code),
        )
        return row[0][0] if row else None

    def _lookup_unit(self, sem_id: int, chapter: int) -> int | None:
        """find-only：按 (semester_id, sort_order=chapter) 查 unit id（不创建）。"""
        row = self._query(
            "SELECT id FROM units WHERE semester_id=%s AND sort_order=%s", (sem_id, chapter))
        return row[0][0] if row else None

    def _semester_card_stats(self, sem_id: int) -> tuple[int, int]:
        """(该书已入库卡数, 其中被学生练习记录引用的卡数)。

        practice_results.card_id ON DELETE CASCADE（删卡会连带删学生练习记录），
        是按书替换前必须检查的业务数据；ai_dialogues.card_id 是 SET NULL 无损。
        """
        cards_n = self._query(
            "SELECT COUNT(*) FROM cards c JOIN lessons l ON c.lesson_id=l.id "
            "JOIN units u ON l.unit_id=u.id WHERE u.semester_id=%s", (sem_id,))[0][0]
        practice_n = 0
        if self._table_exists("practice_results"):
            practice_n = self._query(
                "SELECT COUNT(*) FROM practice_results pr JOIN cards c ON pr.card_id=c.id "
                "JOIN lessons l ON c.lesson_id=l.id JOIN units u ON l.unit_id=u.id "
                "WHERE u.semester_id=%s", (sem_id,))[0][0]
        return cards_n, practice_n

    def _replace_semester_cards(self, sem_id: int) -> int:
        """删除该书已入库的卡（重插前调用，保证增量入库幂等）。

        FK 语义：ai_dialogues.card_id ON DELETE SET NULL（无损）；
        practice_results.card_id ON DELETE CASCADE —— 调用方必须先用
        _semester_card_stats 确认练习记录为 0。
        """
        return self._delete(
            "DELETE c FROM cards c JOIN lessons l ON c.lesson_id=l.id "
            "JOIN units u ON l.unit_id=u.id WHERE u.semester_id=%s", (sem_id,))

    def _match_lesson_scoped(self, name: str, semester_id: int | None) -> int | None:
        """在书的 semester 作用域内按名匹配 lesson（修复跨书同名误匹配）。

        优先 unit 精确匹配（label 可解析出章号时按 (semester, chapter) 定位 unit），
        miss 再退到 semester 范围；semester_id 为 None 时退化为全局按名查（旧行为）。
        """
        if semester_id is None:
            return self._match_lesson_by_name(name)
        parsed = parse_lesson_id(name)
        if parsed:
            unit_id = self._lookup_unit(semester_id, parsed["chapter"])
            if unit_id is not None:
                row = self._query(
                    "SELECT id FROM lessons WHERE unit_id=%s AND name=%s", (unit_id, name))
                if row:
                    return row[0][0]
        row = self._query(
            "SELECT l.id FROM lessons l JOIN units u ON l.unit_id=u.id "
            "WHERE u.semester_id=%s AND l.name=%s", (semester_id, name))
        return row[0][0] if row else None

    def _match_parent_lesson(self, name: str, semester_id: int | None = None) -> int | None:
        """子节归并：'21.2.2 公式法' → 找父节 '21.2 解一元二次方程' 的 lesson id。

        仅当 name 形如 N.M.K 且有标题（节标题）时，逐级向上找 N.M 父节。
        semester_id 给定时在作用域内匹配（前缀 LIKE 也限定作用域）。
        """
        m = re.match(r"^(\d+\.\d+)\.\d+\s+(.+)$", name.strip())
        if not m:
            return None
        parent_prefix, parent_title = m.group(1), m.group(2)
        # 1) 精确父节：21.2 + 标题 的后缀 2) 仅前缀匹配已存在的 lesson（如 '21.2 解一元二次方程'）
        parent_label = f"{parent_prefix} {parent_title}"
        lid = self._match_lesson_scoped(parent_label, semester_id)
        if lid is not None:
            return lid
        # 前缀匹配：作用域内任何 name 以 '21.2 ' 开头的 lesson
        if semester_id is not None:
            row = self._query(
                "SELECT l.id FROM lessons l JOIN units u ON l.unit_id=u.id "
                "WHERE u.semester_id=%s AND l.name LIKE %s ORDER BY l.sort_order LIMIT 1",
                (semester_id, f"{parent_prefix} %"))
        else:
            row = self._query(
                "SELECT id FROM lessons WHERE name LIKE %s ORDER BY sort_order LIMIT 1",
                (f"{parent_prefix} %",))
        return row[0][0] if row else None

    # ---------- sort_order 防重复/重排 ----------

    _CHAPTER_OVERVIEW_RE = re.compile(r"^第[一二三四五六七八九十百零]+章\s+")
    _LESSON_NUM_RE = re.compile(r"^(\d+)\.(\d+)(?:\.(\d+))?\b")
    _PAGE_NUM_RE = re.compile(r"(\d+)")

    def _parse_sort_key(self, name: str) -> tuple:
        """用于 lessons 重排的排序键。数值越小越靠前。"""
        if not name:
            return (2, 0, 0, 0)
        if self._CHAPTER_OVERVIEW_RE.match(name):
            return (0, 0, 0, 0)
        m = self._LESSON_NUM_RE.match(name)
        if m:
            chap = int(m.group(1))
            main = int(m.group(2))
            sub = int(m.group(3)) if m.group(3) else 0
            return (0, chap, main, sub)
        # 无编号：靠页码兜底（在 _renumber_lessons 中填充第5个元素）
        return (1, 0, 0, 0)

    def _extract_page_num(self, textbook_page: str | None) -> int:
        """从 textbook_page（如 'P8'、'12'、'P12-13'）提取首个数字，失败返回 999999。"""
        if not textbook_page:
            return 999999
        m = self._PAGE_NUM_RE.search(textbook_page)
        return int(m.group(1)) if m else 999999

    def _renumber_lessons(self, unit_id: int):
        """按 lesson name 语义重新分配 sort_order（0 起，连续无重复）。

        策略：
        1. 有明确章节编号的（如 21.2 / 21.2.1）按编号排序
        2. 章综述（第N章）排最前
        3. 无编号的按内容首次出现的页码排序（页码也缺失的保持原相对顺序）
        """
        rows = self._query("SELECT id, name, sort_order FROM lessons WHERE unit_id=%s", (unit_id,))
        if len(rows) <= 1:
            return

        lesson_ids = [r[0] for r in rows]
        # 查询每个 lesson 关联 cards 的最小页码
        page_map: dict[int, int] = {}
        if lesson_ids:
            placeholders = ",".join(["%s"] * len(lesson_ids))
            page_rows = self._query(
                f"SELECT lesson_id, MIN(textbook_page) FROM cards WHERE lesson_id IN ({placeholders}) GROUP BY lesson_id",
                tuple(lesson_ids),
            )
            for lid, tp in page_rows:
                page_map[lid] = self._extract_page_num(tp)

        rows_with_key = []
        for rid, name, old_so in rows:
            base_key = self._parse_sort_key(name)
            # 排序键：(类别标识, chapter, main, sub, 页码)
            # 有编号：base_key[0]==0，页码=0（编号已足够）
            # 无编号：base_key[0]==1，页码兜底
            # 综述：base_key[0]==0 且全0
            page = page_map.get(rid, 999999)
            if base_key[0] == 0:
                sort_key = (0, base_key[1], base_key[2], base_key[3], 0)
            else:
                sort_key = (1, 0, 0, 0, page)
            rows_with_key.append((rid, name, old_so, sort_key))

        rows_with_key.sort(key=lambda x: (x[3], x[2]))  # 键相同则保持原顺序
        for new_order, (rid, name, old_so, key) in enumerate(rows_with_key):
            self._exec("UPDATE lessons SET sort_order=%s WHERE id=%s", (new_order, rid))

    def load_toc_structure(self, toc_path: str) -> dict:
        """用 TOC JSON 全量建教材骨架。

        从 TOC JSON 文件路径推导 rel_path 结构，逐条 find-or-create：
        textbook_version → semester → units → lessons。
        幂等：已存在的 unit/lesson 不重复创建。

        路径格式：output/toc/{subject}/{grade_band}/{publisher}/{grade}/{term}/{book}.json

        Returns:
            dict: {toc_path: str, chapters: int, lessons: int}
        """
        with open(toc_path, encoding="utf-8") as f:
            toc = json.load(f)

        toc_file = Path(toc_path)
        parent_parts = toc_file.parent.parts
        # Path: .../toc/{subject}/{grade_band}/{publisher}/{grade}/{term}/
        # Take the last 5 segments (matches book_dir structure from toc_parse_cli)
        if len(parent_parts) >= 5:
            subject_name = parent_parts[-5]
            grade_band_raw = parent_parts[-4]   # "初中"
            publisher = parent_parts[-3]         # "人教版"
            grade = parent_parts[-2]             # "九年级"
            term = parent_parts[-1]              # "上册"
        else:
            raise ValueError(
                f"无法从 TOC 路径解析教材结构，期望 5 级父目录 "
                f"{{subject}}/{{grade_band}}/{{publisher}}/{{grade}}/{{term}}/，"
                f"实际: {toc_file.parent}"
            )

        subject_code = _subject_code_by_name_fallback(subject_name)
        gb = GRADE_BAND_MAP.get(grade_band_raw, "junior")
        grade_code = grade_to_code(grade)
        term_code = TERM_MAP.get(term, "first")

        # 书名 = TOC 文件名（剥 .merged.json 后缀），用于提取版次标记
        book = toc_file.stem
        if book.endswith(".merged"):
            book = book[: -len(".merged")]
        edition = edition_from_book_name(book)

        tv_id = self._find_or_create_textbook_version(subject_code, publisher, gb, edition)
        sem_name = f"{grade}{term}"
        sem_id = self._find_or_create_semester(tv_id, grade_code, term_code, sem_name)

        chapters_count = 0
        lessons_count = 0

        for ch in toc.get("chapters", []):
            chapter_num = ch.get("number", 0)
            chapter_label = ch.get("label", f"第{chapter_num}章")

            # 建 unit（章）
            unit_id = self._find_or_create_unit(sem_id, chapter_num, chapter_label)
            chapters_count += 1

            # 建 章综述 lesson (sort_order=0)
            self._find_or_create_lesson(unit_id, chapter_label, 0)
            lessons_count += 1
            last_lesson_name = chapter_label

            # 建 节 lessons
            lesson_sort = 0
            for sec in ch.get("sections", []):
                lesson_sort += 1
                sec_label = sec.get("label", "")
                if sec_label:
                    self._find_or_create_lesson(unit_id, sec_label, lesson_sort)
                    lessons_count += 1
                    last_lesson_name = sec_label

                for sub in sec.get("subsections", []):
                    lesson_sort += 1
                    sub_label = sub.get("label", "")
                    if sub_label:
                        self._find_or_create_lesson(unit_id, sub_label, lesson_sort)
                        lessons_count += 1
                        last_lesson_name = sub_label

            # 建 supplement lessons (排在所有节之后)
            for supp in ch.get("supplements", []):
                lesson_sort += 1
                supp_label = supp.get("label", "")
                if supp_label:
                    self._find_or_create_lesson(unit_id, supp_label, lesson_sort)
                    lessons_count += 1
                    last_lesson_name = supp_label

            # 标记单元最后一课：先清再设，保证重跑幂等
            self._exec("UPDATE lessons SET is_unit_last=0 WHERE unit_id=%s", (unit_id,))
            self._exec(
                "UPDATE lessons SET is_unit_last=1 WHERE unit_id=%s AND name=%s",
                (unit_id, last_lesson_name),
            )

            # 重排 sort_order：防止新增/已有 lesson 的 sort_order 重复或错乱
            self._renumber_lessons(unit_id)

        self._conn.commit()
        return {"toc_path": toc_path, "chapters": chapters_count, "lessons": lessons_count}

    # --- reset（full-reload） ---
    def reset_cards(self):
        # DELETE textbook_versions 级联清空 semesters/units/lessons/cards，保证结构重建（名称等不残留）
        self._exec("DELETE FROM textbook_versions")
        self._tv.clear()
        self._sem.clear()
        self._unit.clear()
        self._lesson.clear()
        self._conn.commit()

    def reset_questions(self):
        self._exec("DELETE FROM questions")
        self._conn.commit()

    # --- 页码锚定（2026-09-02）---

    def _build_anchor_ctx(self, toc_path, cards: list[dict], sem_id: int | None):
        """构建锚定上下文：TOC 章区间 + 该书 skeleton 的 unit/lesson 视图。

        返回 (anchor, unit_by_chapter, lessons_by_unit, overview_by_unit,
        ambiguous_names)；不可用（无 TOC/偏移推不出/查不到骨架）返回 None，
        调用方退化为既有匹配行为。
        """
        if not toc_path or sem_id is None:
            return None
        try:
            toc = json.loads(Path(toc_path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        anchor = LessonAnchor.build(toc, cards)
        if anchor is None:
            return None
        unit_rows = self._query(
            "SELECT id, sort_order FROM units WHERE semester_id=%s", (sem_id,))
        if not unit_rows:
            return None
        unit_by_chapter = {row[1]: row[0] for row in unit_rows}
        lesson_rows = self._query(
            "SELECT l.id, l.name, l.unit_id, l.sort_order FROM lessons l "
            "JOIN units u ON l.unit_id=u.id WHERE u.semester_id=%s", (sem_id,))
        if not lesson_rows:
            return None
        lessons_by_unit: dict[int, list[tuple[int, str, int]]] = {}
        name_units: dict[str, set[int]] = {}
        for lid_db, name, uid, sort_order in lesson_rows:
            lessons_by_unit.setdefault(uid, []).append((lid_db, name, sort_order))
            name_units.setdefault(name, set()).add(uid)
        # 每章章综述 lesson（sort_order 最小者）作错章兜底
        overview_by_unit = {uid: min(ls, key=lambda t: t[2])[0]
                            for uid, ls in lessons_by_unit.items()}
        # 同名歧义（小结/数学活动等在 >=2 个 unit 出现的名字）
        ambiguous_names = {n for n, uids in name_units.items() if len(uids) >= 2}
        return (anchor, unit_by_chapter, lessons_by_unit,
                overview_by_unit, ambiguous_names)

    def _anchor_lesson_id(self, c: dict, anchor_ctx) -> tuple[int | None, str | None]:
        """页码锚定修正单卡：返回 (lesson_db_id, action)。

        action: corrected（错章重写）/ disambiguated（同名消歧）/
        normalized（复习题归一）；(None, None) 表示锚定无意见，走既有匹配。
        """
        (anchor, unit_by_chapter, lessons_by_unit,
         overview_by_unit, ambiguous_names) = anchor_ctx
        page = md_page_of(c.get("textbook_page"))
        if page is None:
            return None, None
        page_ch = anchor.chapter_of(page)
        if page_ch is None:
            return None, None
        lid = c.get("lesson_id")
        content_ch = parse_chapter_from_content(c.get("content"))
        label_ch = parse_chapter_from_label(lid) if lid else None
        target_ch = content_ch or page_ch

        def lesson_in(ch, name):
            uid = unit_by_chapter.get(ch)
            if uid is None:
                return None
            for lid_db, lname, _ in lessons_by_unit.get(uid, []):
                if lname == name:
                    return lid_db
            return None

        # 规则 A：标签章号与锚定章不符（LLM 错章）
        if label_ch is not None and label_ch != target_ch:
            if content_ch is not None:
                ldb = lesson_in(content_ch, "小结")
                if ldb:
                    return ldb, "corrected"
            else:
                # 时间线活跃节优先（如错章卡落在小结/复习题区段 -> 该章小结）
                label_t = anchor.active_label_at(page)
                if label_t:
                    ldb = lesson_in(target_ch, label_t)
                    if ldb:
                        return ldb, "corrected"
                uid = unit_by_chapter.get(target_ch)
                if uid is not None:
                    # 标签标题部分在目标章内找（如错章节号同题），miss 落章综述
                    p = parse_lesson_id(lid) if lid else None
                    title = p["title"] if p else None
                    if title:
                        for lid_db, lname, _ in lessons_by_unit.get(uid, []):
                            if lname == title or lname.endswith(f" {title}"):
                                return lid_db, "corrected"
                    ldb = overview_by_unit.get(uid)
                    if ldb:
                        return ldb, "corrected"
            return None, None

        # 规则 B：同名歧义标签（每章同名的小结/数学活动等）按页所在章消歧
        if lid and label_ch is None and lid.strip() in ambiguous_names:
            ldb = lesson_in(page_ch, lid.strip())
            if ldb:
                return ldb, "disambiguated"

        # 规则 C：复习题标签归一到该章「小结」（不建「复习题 N」lesson）
        if lid and is_review_label(lid):
            ldb = lesson_in(target_ch, "小结")
            if ldb:
                return ldb, "normalized"

        return None, None

    # --- 入库 ---
    def load_book_cards(self, book_rel: str, cards: list[dict], toc_path: str | None = None) -> int:
        info = parse_book_rel_path(book_rel)
        if not info:
            raise ValueError(f"无法解析教材 rel_path: {book_rel!r}")

        if toc_path:
            # TOC 模式：不动态建结构，card 直接匹配已有 lesson
            # sort_order 按 DB lesson 内从 1 开始（与 full-reload 一致）；
            # 子节（如 21.2.2）归并到父节（21.2）后，同一 DB lesson 下连续编号。
            # 注意：pipeline 应传 toc_merge 的 merged TOC（骨架已含补充小节，
            # exact 匹配几乎全命中，坍缩只兜底漏网标签）。
            # 作用域：按书的 rel_path 定位 semester，避免跨书同名 lesson 误匹配。
            sem_id = self._lookup_semester(info)
            if sem_id is None:
                print(f"[WARN] {book_rel}: 未找到对应 semester（骨架未建？），"
                      f"lesson 匹配退化为全局按名查", flush=True)
            else:
                # 按书替换：先删该书已入库的卡再重插，保证重复运行幂等
                # （否则撞 uniq_cards_lesson_sort 唯一键）。
                cards_n, practice_n = self._semester_card_stats(sem_id)
                if practice_n > 0:
                    raise RuntimeError(
                        f"{book_rel}: 该书已有 {practice_n} 条学生练习记录引用旧卡片，"
                        f"重插会级联删除这些数据。请改用全量重载"
                        f"（pipeline --purge-business-data）或先人工处理业务数据")
                if cards_n > 0:
                    deleted = self._replace_semester_cards(sem_id)
                    print(f"[replace] {book_rel}: 清除该书已入库的 {deleted} 张卡，重新插入",
                          flush=True)
            lesson_sort: dict[int, int] = {}
            count = 0
            unmatched = 0
            # 页码锚定：确定性章归属（重处理任意页不影响结构；无锚退化）
            anchor_ctx = self._build_anchor_ctx(toc_path, cards, sem_id)
            anchor_stats = {"corrected": 0, "disambiguated": 0, "normalized": 0}
            for c in cards:
                lid = c.get("lesson_id")
                lesson_id_db = None
                if anchor_ctx is not None:
                    lesson_id_db, action = self._anchor_lesson_id(c, anchor_ctx)
                    if action:
                        anchor_stats[action] += 1
                if lesson_id_db is None:
                    if not lid:
                        unmatched += 1
                        continue
                    lesson_id_db = self._match_lesson_scoped(lid, sem_id)
                if lesson_id_db is None:
                    # 尝试去掉首尾空格
                    lid_stripped = lid.strip()
                    if lid_stripped != lid:
                        lesson_id_db = self._match_lesson_scoped(lid_stripped, sem_id)
                if lesson_id_db is None:
                    # 子节归并：N.M.K 子节（如 21.2.2 公式法）归并到父节 N.M（21.2 解一元二次方程），
                    # 因为 DB 骨架按 TOC 只建到 N.M 一级
                    lesson_id_db = self._match_parent_lesson(lid, sem_id)
                if lesson_id_db is None:
                    print(f"[WARN] card lesson_id={lid!r} not found in DB, skipped", flush=True)
                    unmatched += 1
                    continue
                lesson_sort[lesson_id_db] = lesson_sort.get(lesson_id_db, 0) + 1
                self._insert_card(lesson_id_db, lesson_sort[lesson_id_db], c)
                count += 1
            if unmatched:
                print(f"[WARN] {unmatched} card(s) could not be matched to any lesson", flush=True)
            if anchor_ctx is not None:
                print(f"[anchor] {book_rel}: offset={anchor_ctx[0].offset}, "
                      f"corrected={anchor_stats['corrected']}, "
                      f"disambiguated={anchor_stats['disambiguated']}, "
                      f"normalized={anchor_stats['normalized']}", flush=True)
            self._conn.commit()
            return count

        subject_code = self._subject_code_by_name(info["subject"])
        gb = GRADE_BAND_MAP[info["grade_band"]]
        grade_code = grade_to_code(info["grade"])
        term_code = TERM_MAP[info["term"]]
        edition = edition_from_book_name(info["book"])
        tv = self._find_or_create_textbook_version(subject_code, info["publisher"], gb, edition)
        sem = self._find_or_create_semester(tv, grade_code, term_code, f"{info['grade']}{info['term']}")

        # 预扫章综述标签（章标题），用于 unit.name
        overview_label: dict[int, str] = {}
        for c in cards:
            p = parse_lesson_id(c.get("lesson_id"))
            if p and p["is_overview"]:
                overview_label.setdefault(p["chapter"], c["lesson_id"])

        # 按 lesson 出现序分组
        order: list[str] = []
        grouped: dict[str, list[dict]] = {}
        for c in cards:
            lid = c.get("lesson_id")
            if lid not in grouped:
                grouped[lid] = []
                order.append(lid)
            grouped[lid].append(c)

        unit_ord: dict[int, int] = {}  # chapter -> 已分配的节序（不含综述 0）
        touched_units: set[int] = set()
        count = 0
        updated = 0
        unchanged = 0
        max_sort: dict[int, int] = {}  # lesson_id -> 本次导入的最大 sort_order（陈旧行检测用）
        for lid in order:
            p = parse_lesson_id(lid)
            if p is None:
                # 防御：未解析的 label（理论上 extract 已继承非 null），跳过
                continue
            chapter = p["chapter"]
            unit_name = overview_label.get(chapter, f"第{chapter}章")
            unit_id = self._find_or_create_unit(sem, chapter, unit_name)
            touched_units.add(unit_id)
            if p["is_overview"]:
                lesson_sort = 0
            else:
                lesson_sort = unit_ord.get(chapter, 0) + 1
                unit_ord[chapter] = lesson_sort
            lesson_id_db = self._find_or_create_lesson(unit_id, lid, lesson_sort)
            for i, c in enumerate(grouped[lid], 1):
                # 增量幂等：原地 upsert（唯一键 lesson_id+sort_order），不删旧卡、id 不变
                status = self._upsert_card(lesson_id_db, i, c)
                if status == "inserted":
                    count += 1
                elif status == "updated":
                    updated += 1
                else:
                    unchanged += 1
                max_sort[lesson_id_db] = max(max_sort.get(lesson_id_db, 0), i)
        self._conn.commit()
        # 陈旧行只告警不删除：published 可能只发布了部分页（--pages），
        # 直接删会毁掉未参与本次导入的完整数据（用户原则：不重写已完成数据）
        stale = 0
        for lesson_id, limit in max_sort.items():
            row = self._query("SELECT COUNT(*) FROM cards WHERE lesson_id=%s AND sort_order>%s",
                              (lesson_id, limit))
            stale += int(row[0][0]) if row else 0
        if stale:
            print(f"[WARN] 本次导入后仍有 {stale} 张卡的 sort_order 超出本次范围"
                  f"（published 可能未含全部页）；未删除，如需清理请显式重建",
                  flush=True)
        if updated or unchanged:
            print(f"[upsert] 新增 {count} / 更新 {updated} / 未变 {unchanged} 张卡", flush=True)
        # 重排涉及 unit 的 sort_order，防止新旧 lesson 顺序错乱或重复
        for uid in touched_units:
            self._renumber_lessons(uid)
        return count

    @staticmethod
    def _card_payload(c: dict) -> tuple:
        """把 card dict 规整成入库值（content_metadata 校验/重组 + JSON 序列化）。

        返回 (card_type, title, content, content_metadata_json, knowledge_point_ids_json,
        textbook_page)，供 insert / upsert 共用，保证两条路径写入一致。
        """
        cm = c.get("content_metadata")
        card_content = c.get("content") or ""
        card_type = c.get("card_type")

        # practice 卡：从 content_metadata 提取 groups 做子串校验
        # （extract_cli 写入 groups，publish_cli 追加 images 等）
        if cm and cm.get("groups") is not None:
            groups = cm.get("groups")
            existing = {k: v for k, v in cm.items() if k != "groups"}
            # 子串校验在重组前对原文做（§5.2）
            cm = build_content_metadata(groups, card_content, existing)
            # practice 卡 content 重组：用已验证的 groups 重建 content
            # 每题独立成段，LLM 兜底正则拆不开的边缘案
            validated_groups = cm.get("groups") if cm else None
            if card_type == "practice" and validated_groups:
                card_content = rebuild_practice_content(validated_groups)

        kp = c.get("knowledge_point_ids") or []
        return (
            card_type,
            c.get("title"),
            card_content,
            json.dumps(cm, ensure_ascii=False) if cm else None,
            json.dumps(kp, ensure_ascii=False),
            c.get("textbook_page"),
        )

    def _insert_card(self, lesson_id: int, sort_order: int, c: dict):
        card_type, title, card_content, cm_json, kp_json, page = self._card_payload(c)
        self._exec(
            "INSERT INTO cards (lesson_id, sort_order, card_type, title, content, "
            "content_metadata, knowledge_point_ids, textbook_page) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (lesson_id, sort_order, card_type, title, card_content, cm_json, kp_json, page),
        )

    def _upsert_card(self, lesson_id: int, sort_order: int, c: dict) -> str:
        """原地 upsert 一张卡（唯一键 lesson_id + sort_order），**不删旧行、id 不变**。

        用于增量入库（无 TOC 动态建结构分支）：重复导入同一本书时，
        只有内容变化的卡被 UPDATE，其余跳过——不动已完成的数据，
        也不会破坏 practice_results / ai_dialogues 对 card_id 的引用。

        Returns:
            'inserted' | 'updated' | 'unchanged'
        """
        payload = self._card_payload(c)
        row = self._query(
            "SELECT id, card_type, title, content, content_metadata, knowledge_point_ids, textbook_page "
            "FROM cards WHERE lesson_id=%s AND sort_order=%s",
            (lesson_id, sort_order),
        )
        if not row:
            self._insert_card(lesson_id, sort_order, c)
            return "inserted"
        old = tuple(row[0][1:])
        if old == payload:
            return "unchanged"
        self._exec(
            "UPDATE cards SET card_type=%s, title=%s, content=%s, content_metadata=%s, "
            "knowledge_point_ids=%s, textbook_page=%s WHERE id=%s",
            (*payload, row[0][0]),
        )
        return "updated"

    def _find_or_create_paper(self, meta: PaperMeta, subject_id: int, source_key: str) -> int:
        """按 source_key 唯一键 find-or-create exam_papers，返回 paper_id。

        source_key = published JSONL 相对路径（去 .jsonl），幂等键（同 4 元组 edition 思路）。
        卷面元数据补全后重导同一卷会带来新的 title/district/grade —— 已存在时按新值
        UPDATE（不删重建，保留 paper_id 与 paper_questions 关联）。
        """
        row = self._query(
            "SELECT id, title, grade, district, subject_id, grade_band, semester, year, exam_type "
            "FROM exam_papers WHERE source_key=%s LIMIT 1",
            (source_key,))
        if not row:
            self._exec(
                "INSERT INTO exam_papers (subject_id, title, grade, grade_band, semester, "
                "year, district, exam_type, source_key) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (subject_id, meta.title, meta.grade, meta.grade_band, meta.semester,
                 meta.year, meta.district, meta.exam_type, source_key),
            )
            return int(self._query("SELECT LAST_INSERT_ID()")[0][0])
        paper_id = int(row[0][0])
        old_meta = tuple(row[0][1:])
        new_meta = (
            meta.title, meta.grade, meta.district, subject_id,
            meta.grade_band, meta.semester, meta.year, meta.exam_type,
        )
        if old_meta != new_meta:
            self._exec(
                "UPDATE exam_papers SET title=%s, grade=%s, district=%s, subject_id=%s, "
                "grade_band=%s, semester=%s, year=%s, exam_type=%s WHERE id=%s",
                (*new_meta, paper_id),
            )
            print(f"[paper] 更新元数据 #{paper_id}: "
                  f"grade {row[0][2] or '空'}→{meta.grade} / "
                  f"district {row[0][3] or '空'}→{meta.district or '空'} / "
                  f"semester {row[0][6] or '空'}→{meta.semester} / "
                  f"exam_type {row[0][8] or '空'}→{meta.exam_type}",
                  flush=True)
        return paper_id

    def find_or_create_paper_from_meta(self, meta: PaperMeta, source_key: str) -> int:
        """CLI 便捷入口：meta.subject（路径首段，中文学科名）归一到 code 再 find-or-create。"""
        code = _subject_code_by_name_fallback(normalize_subject(meta.subject))
        return self._find_or_create_paper(meta, self._subject_id_by_code(code), source_key)

    def _reusable_question(self, chash: str, options, exclude_id: int | None = None) -> int | None:
        """按 content_hash 找可复用的题；题干同但选项不同视为不同题（见 options_signature）。"""
        rows = self._query("SELECT id, options FROM questions WHERE content_hash=%s", (chash,))
        sig = options_signature(options)
        for row in rows or []:
            qid = int(row[0])
            if exclude_id is not None and qid == exclude_id:
                continue
            stored = row[1] if len(row) > 1 else None
            if options_signature(stored) == sig:
                return qid
        return None

    def _fill_reused_question_fields(self, qid: int, q: dict) -> None:
        """跨卷复用已有题时，只补空白的 answer/approach/explanation。

        同题干可能先被别的卷导入且没有思路/解析（甚至答案只写了别的写法）；
        新卷自带的答案解析不能因为命中 content_hash 就整段丢掉；但也不能覆盖
        非空旧值（可能是人工核验过的），所以只填空、不覆盖。
        """
        rows = self._query(
            "SELECT answer, approach, explanation FROM questions WHERE id=%s",
            (qid,),
        )
        if not rows:
            return
        old_answer, old_approach, old_explanation = rows[0]
        sets: list[str] = []
        params: list = []
        if not (old_answer or "").strip() and (q.get("answer") or "").strip():
            sets.append("answer=%s")
            params.append(q.get("answer"))
        if not (old_approach or "").strip() and (q.get("approach") or "").strip():
            sets.append("approach=%s")
            params.append(q.get("approach"))
        if not (old_explanation or "").strip() and (q.get("explanation") or "").strip():
            sets.append("explanation=%s")
            params.append(q.get("explanation"))
        if not sets:
            return
        self._exec(
            f"UPDATE questions SET {', '.join(sets)} WHERE id=%s",
            (*params, qid),
        )

    def _update_question_row(self, qid: int, sid: int, q: dict,
                             content: str, opts, chash: str) -> None:
        """同卷同题号的旧行原址更新（重抽/补题回写时复用，避免卷内出现两份同号题）。

        `answer` 用 COALESCE(NULLIF(%s,''), answer)：新内容没给答案时不覆盖已有答案
        （人工核验过/答案回填过的题不会被空值清空）。`answer_verified` 不动。
        """
        self._exec(
            "UPDATE questions SET subject_id=%s, group_id=%s, group_order=%s, sub_no=%s, type=%s, "
            "difficulty=%s, full_score=%s, content=%s, options=%s, "
            "answer=COALESCE(NULLIF(%s,''), answer), explanation=%s, approach=%s, "
            "material_text=%s, material_url=%s, "
            "grade_band=%s, source=%s, source_year=%s, content_hash=%s, is_active=%s WHERE id=%s",
            (sid, q.get("group_id"), q.get("group_order"), q.get("sub_no") or 0,
             q.get("type"),
             q.get("difficulty"), q.get("full_score"), content,
             json.dumps(opts, ensure_ascii=False) if opts is not None else None,
             q.get("answer") or "", q.get("explanation"), q.get("approach"),
             q.get("material_text"), q.get("material_url"),
             q.get("grade_band"),
             q.get("source"), q.get("source_year"), chash,
             0 if q.get("needs_review") else 1, qid),
        )

    def _check_duplicate_numbers(self, paper_id: int) -> list[int]:
        """卷内重复题号；小问共号合法，按 (question_no, sub_no) 判重。"""
        dup = self._query(
            "SELECT pq.question_no FROM paper_questions pq "
            "JOIN questions q ON q.id = pq.question_id "
            "WHERE pq.paper_id=%s GROUP BY pq.question_no, q.sub_no "
            "HAVING COUNT(*) > 1", (paper_id,))
        return [int(r[0]) for r in dup]

    @staticmethod
    def _in_exam_for(sid: int, content: str) -> int:
        """每次入库都按统一规则维护 in_exam，保证首次导入与 --redo 结果一致。

        语文作文（题干含「写一篇文章」）不进考试；其余题（含现代文阅读）进考试。
        """
        if sid == 2 and "写一篇文章" in (content or ""):
            return 0
        return 1

    def append_questions_to_paper(
        self, questions: list[dict], *, paper_id: int, source: str,
        paper_year: int | None = None, paper_grade_band: str | None = None,
        dry_run: bool = False,
    ) -> dict:
        """把新自建题追加到已有试卷（不删/不改原卷已有题与关联）。

        - 题号：`group_order` 与 `question_no` 用同一偏移（原 `group_order`；
          缺失时用避开本批所有原题号的兜底偏移），小问共享题号、靠 `sub_no` 区分；
        - 同 `content_hash` 已挂在本卷的题跳过（同批重复也跳过）；
        - 复用题库已有题时只新增关联，不改该 `questions` 行；
        - 新插入行 `source` 改写为目标卷尾段、`group_id` 非空加 `追加:` 前缀；
        - 不执行任何删除/重排，不建/不改 exam_papers 元数据（只回写 question_count）。
        """
        existing_hashes = {
            str(r[0]) for r in self._query(
                "SELECT q.content_hash FROM paper_questions pq "
                "JOIN questions q ON q.id = pq.question_id WHERE pq.paper_id=%s",
                (paper_id,),
            ) if r and r[0] is not None
        }
        base_row = self._query(
            "SELECT COALESCE(MAX(COALESCE(pq.group_order, q.group_order, pq.question_no)), 0), "
            "COALESCE(MAX(pq.question_no), 0), COUNT(*) "
            "FROM paper_questions pq JOIN questions q ON q.id = pq.question_id "
            "WHERE pq.paper_id=%s",
            (paper_id,),
        )
        if base_row:
            base_go = int(base_row[0][0] or 0)
            base_no = int(base_row[0][1] or 0)
            current_total = int(base_row[0][2] or 0)
        else:
            base_go = base_no = current_total = 0

        kp_map: dict[tuple[int, str], int] = {}
        if not dry_run:
            kp_map = {
                (int(r[1]), str(r[2]).strip()): int(r[0])
                for r in self._query("SELECT id, subject_id, code FROM knowledge_points")
            }

        used_offsets = {
            int(q.get("group_order")) for q in questions
            if isinstance(q.get("group_order"), int) and q.get("group_order") > 0
        }
        next_fallback = 1
        new_questions = 0
        reused = 0
        skipped = 0
        plan: list[dict] = []

        for i, q in enumerate(questions, 1):
            opts = q.get("options")
            content = q.get("content") or ""
            assert_materialized_images(
                content=content,
                answer=q.get("answer"),
                approach=q.get("approach"),
                explanation=q.get("explanation"),
                material_text=q.get("material_text"),
                options=opts,
                context=f"paper={paper_id} 追加题{i}",
            )
            chash = content_hash(content, opts, q.get("material_text"),
                                 q.get("material_url"))
            go_raw = q.get("group_order")
            raw_go = go_raw if isinstance(go_raw, int) and go_raw > 0 else None
            if chash in existing_hashes:
                skipped += 1
                print(f"[skip] 题{raw_go if raw_go is not None else i} "
                      f"内容已在试卷 #{paper_id} 中，跳过", flush=True)
                continue
            if raw_go is not None:
                offset = raw_go
            else:
                while next_fallback in used_offsets:
                    next_fallback += 1
                offset = next_fallback
                used_offsets.add(offset)
                next_fallback += 1
            new_go = base_go + offset
            new_no = base_no + offset
            raw_gid = q.get("group_id")
            new_gid = f"追加:{raw_gid}" if raw_gid else None
            if dry_run:
                plan.append({
                    "offset": offset, "group_order": new_go,
                    "question_no": new_no, "group_id": new_gid,
                    "preview": content[:40],
                })
                existing_hashes.add(chash)
                continue

            sid = self._subject_id_by_code(normalize_subject(q.get("subject_id")))
            source_year = paper_year if paper_year is not None else q.get("source_year")
            grade_band = paper_grade_band or q.get("grade_band")
            qid = self._reusable_question(chash, opts)
            if qid is None:
                self._exec(
                    "INSERT INTO questions (subject_id, group_id, group_order, sub_no, type, "
                    "difficulty, full_score, content, options, answer, explanation, approach, "
                    "material_text, material_url, grade_band, source, source_year, "
                    "content_hash, is_active) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                    (sid, new_gid, new_go, q.get("sub_no") or 0,
                     q.get("type"), q.get("difficulty"), q.get("full_score"),
                     content,
                     json.dumps(opts, ensure_ascii=False) if opts is not None else None,
                     q.get("answer") or "", q.get("explanation"), q.get("approach"),
                     q.get("material_text"), q.get("material_url"),
                     grade_band, source, source_year, chash,
                     0 if q.get("needs_review") else 1),
                )
                qid = int(self._query("SELECT LAST_INSERT_ID()")[0][0])
                new_questions += 1
            else:
                reused += 1
                print(f"[reuse] 题{raw_go if raw_go is not None else i} "
                      f"复用题库已有题 #{qid}", flush=True)

            for code in q.get("knowledge_points") or []:
                kp_id = kp_map.get((sid, str(code).strip()))
                if kp_id is None:
                    print(f"[WARN] 未知知识点 code={code!r}（subject_id={sid}），跳过",
                          flush=True)
                    continue
                self._exec(
                    "INSERT IGNORE INTO question_knowledge_points "
                    "(question_id, knowledge_point_id, role) VALUES (%s,%s,'primary')",
                    (qid, kp_id),
                )
            self._exec(
                "INSERT IGNORE INTO paper_questions "
                "(paper_id, question_id, question_no, group_id, group_order) "
                "VALUES (%s,%s,%s,%s,%s)",
                (paper_id, qid, new_no, new_gid, new_go),
            )
            self._exec(
                "UPDATE paper_questions SET in_exam=%s "
                "WHERE paper_id=%s AND question_id=%s",
                (self._in_exam_for(sid, content), paper_id, qid),
            )
            existing_hashes.add(chash)

        appended = new_questions + reused
        if dry_run:
            total = current_total
        else:
            total_rows = self._query(
                "SELECT COUNT(*) FROM paper_questions WHERE paper_id=%s", (paper_id,))
            total = int(total_rows[0][0]) if total_rows else current_total
            self._exec(
                "UPDATE exam_papers SET question_count=%s WHERE id=%s",
                (total, paper_id),
            )
            dup = self._check_duplicate_numbers(paper_id)
            if dup:
                print(f"[WARN] paper={paper_id} 卷内题号重复：{dup}"
                      f"（组卷会出现同号题，请检查）", flush=True)
            self._conn.commit()
        return {
            "paper_id": paper_id,
            "appended": appended,
            "new_questions": new_questions,
            "reused": reused,
            "skipped": skipped,
            "total": total,
            "planned": len(plan),
            "plan": plan,
        }

    def load_questions(self, questions: list[dict],
                       paper: tuple[PaperMeta, int] | None = None) -> int:
        """入库题目；paper 非 None 时同步按行序归组（写 paper_questions）。

        - 去重：content_hash 命中已有题则复用（不覆盖已有内容，只在不覆盖的前提下
          补空白的 answer/approach/explanation）；跨卷重复题两卷共享同一 question
          行（INSERT IGNORE paper_questions，主键 (paper_id, question_id) 保证重跑幂等）。
        - 同卷重导（paper 非 None）：按 (paper_id, question_no) 定位旧题原址更新——
          重抽会让 content_hash 变化，只按 hash 去重会插出重复题；
          已 answer_verified=1 的题不覆盖（人工核验内容优先）。
        - question_no = JSONL 行序 1..n（原卷全局题号，非 group_order）。
        - paper=None：无试卷上下文的调用方，行为与旧版完全一致。
        返回新插入题数（不含复用）。
        """
        count = 0
        linked = 0
        updated = 0
        kp_added = 0
        linked_ids: list[int] = []
        # 知识点字典一次预取（百行级），避免逐题查库；key=(subject_id, code)
        kp_map: dict[tuple[int, str], int] = {
            (int(r[1]), str(r[2]).strip()): int(r[0])
            for r in self._query("SELECT id, subject_id, code FROM knowledge_points")
        }
        for i, q in enumerate(questions, 1):
            sid = self._subject_id_by_code(normalize_subject(q.get("subject_id")))
            opts = q.get("options")
            content = q.get("content") or ""
            assert_materialized_images(
                content=content,
                answer=q.get("answer"),
                approach=q.get("approach"),
                explanation=q.get("explanation"),
                material_text=q.get("material_text"),
                options=opts,
                context=f"paper={paper[1] if paper else '-'} 题{q.get('group_order', i)}",
            )
            chash = content_hash(content, opts, q.get("material_text"), q.get("material_url"))
            qid: int | None = None

            # 1) 同卷同题：优先按 group_order（卷面题号）匹配 —— 重抽后题目行数可能变
            #    （丢了噪声题、补了缺题），按下标 question_no 匹配会串行（2026-10-31
            #    北师大实验实测：卷首「命题人」被删后整卷错位）。group_order 缺失时退回下标。
            if paper is not None:
                go = q.get("group_order")
                if go is not None:
                    exist = self._query(
                        "SELECT q.id, q.content_hash, q.answer_verified, q.type, "
                        "q.difficulty, q.is_active, q.material_text, q.answer, q.source, "
                        "q.approach, q.explanation FROM paper_questions pq "
                        "JOIN questions q ON q.id = pq.question_id "
                        "WHERE pq.paper_id=%s AND pq.group_order=%s AND q.sub_no=%s",
                        (paper[1], go, q.get("sub_no") or 0),
                    )
                else:
                    exist = self._query(
                        "SELECT q.id, q.content_hash, q.answer_verified, q.type, "
                        "q.difficulty, q.is_active, q.material_text, q.answer, q.source, "
                        "q.approach, q.explanation FROM paper_questions pq "
                        "JOIN questions q ON q.id = pq.question_id "
                        "WHERE pq.paper_id=%s AND pq.question_no=%s AND q.sub_no=%s",
                        (paper[1], i, q.get("sub_no") or 0),
                    )
                # 跨卷共用行：同题号的旧行属于**别的卷**（题干通用、材料不同被旧哈希
                # 合并）→ 不能原址更新，否则 9 份卷共用一行、材料/答案互相覆盖。
                # 走 else 另建独立行；末尾按 linked_ids 清掉本卷对旧行的关联。
                # 列序：0=id 1=hash 2=verified 3=type 4=difficulty 5=is_active
                # 6=material_text 7=answer 8=source 9=approach 10=explanation
                same_paper = (not exist or len(exist[0]) <= 8 or not exist[0][8]
                              or not q.get("source") or exist[0][8] == q.get("source"))
                if exist and same_paper:
                    qid = int(exist[0][0])
                    old_hash = exist[0][1]
                    verified = int(exist[0][2] or 0)
                    old_type = exist[0][3]
                    old_difficulty = exist[0][4]
                    old_active = int(exist[0][5] or 0)
                    old_material = exist[0][6]
                    old_answer = exist[0][7] or ""
                    old_approach = (exist[0][9] or "") if len(exist[0]) > 9 else ""
                    old_explanation = (exist[0][10] or "") if len(exist[0]) > 10 else ""
                    new_active = 0 if q.get("needs_review") else 1
                    # material_text 不在 content_hash 里：切题逻辑只改材料归属时
                    # hash 不变，旧逻辑会静默保留旧材料（2026-11-07 海淀语文
                    # 题2/题3：JSONL 已挂「发言稿一」，库里仍是小节导语）。
                    material_changed = (old_material or "") != (q.get("material_text") or "")
                    # content_hash 不含 answer：题干/材料没变、只有答案从空变有时，
                    # 旧逻辑不会走下面的部分 UPDATE，答案永远写不进库（paper 899
                    # 实测：published 28 行都有 answer，库里只有 5 题有答案）。
                    answer_changed = (q.get("answer") or "") != old_answer
                    # 同理不含 approach/explanation：汇编卷 17 道解答题第一次抽出
                    # 完整解答时，题干 hash 与库内一致、answer 仍为空，纯「新抽到
                    # 思路」也会被整行跳过（2026-12-02 paper 1629 实测）。
                    # 只在 hash 未变时由本路径补；hash 变了会走下面的整行更新。
                    approach_changed = (q.get("approach") or "") != old_approach
                    explanation_changed = (q.get("explanation") or "") != old_explanation
                    # answer_verified=1 保护的是**人工核验过的题干/答案**，不是
                    # is_active / 材料字段。published 的 needs_review=False 才是
                    # 放行信号；即使内容 hash 变了（如补材料导致），这些非内容字段
                    # 也必须同步，否则题会永远停在 is_active=0（2026-11-21 题15）。
                    if (old_hash == chash or verified) and (
                        old_type != q.get("type")
                        or old_difficulty != q.get("difficulty")
                        or old_active != new_active
                        or material_changed
                        or (answer_changed and not verified)
                        or (old_hash == chash and approach_changed
                            and (q.get("approach") or "").strip())
                        or (old_hash == chash and explanation_changed
                            and (q.get("explanation") or "").strip())
                    ):
                        # 内容没变、但 type/difficulty/is_active/material_text/answer
                        # 变了（重抽纠正 metadata、needs_review 状态变化如缺图题从兜底
                        # needs_review=False 改为只报告 needs_review=True；或切题
                        # 只调整材料归属；或只补了答案）。旧逻辑只在 type 变时更 type，
                        # difficulty/is_active/material/answer 变了不更新（2026-11-03
                        # 汇文题21：difficulty 2→3、is_active 1→0 都没写进库）。
                        # answer_verified=1 的行即使因其它字段进入本 UPDATE，也写回
                        # 库中旧答案，绝不被 published 的答案覆盖（人工核验保护）。
                        self._exec(
                            "UPDATE questions SET type=%s, difficulty=%s, is_active=%s, "
                            "sub_no=%s, material_text=%s, material_url=%s, answer=%s, "
                            "approach=COALESCE(NULLIF(%s,''), approach), "
                            "explanation=COALESCE(NULLIF(%s,''), explanation) WHERE id=%s",
                            (q.get("type"), q.get("difficulty"), new_active,
                             q.get("sub_no") or 0,
                             q.get("material_text"), q.get("material_url"),
                             old_answer if verified else (q.get("answer") or ""),
                             (q.get("approach") or "") if old_hash == chash else "",
                             (q.get("explanation") or "") if old_hash == chash else "",
                             qid))
                        updated += 1
                    if old_hash != chash:
                        other = self._reusable_question(chash, opts, exclude_id=qid)
                        if verified:
                            # 报卷面题号（group_order），不是文件里的第几行
                            no = go if go is not None else i
                            print(f"[WARN] paper={paper[1]} 题{no} 内容有变但 answer_verified=1，"
                                  f"保留人工核验内容不覆盖", flush=True)
                        elif other:
                            # 新内容在库里已有同一题：把本行改指向它，而不是保留旧内容。
                            # 旧逻辑保留下会留下"该题号还是上一轮的残题"（北师大实验
                            # 题4 因此一直挂着「命题人」那行，2026-10-31 实测）。
                            #
                            # 但如果该题**已经挂在本卷别的位置**，说明 published 与库的
                            # 题号已经错位（人工补题只写了库、没回写 extracted）。这时删本行
                            # 只会在卷内留下题号空洞，并把人工补的题从卷里摘掉（2026-10-31
                            # 脐橙题事故）——保留原行，交给补题回写后重新对齐。
                            already_linked = self._query(
                                "SELECT 1 FROM paper_questions WHERE paper_id=%s AND question_id=%s",
                                (paper[1], other),
                            )
                            if already_linked:
                                print(f"[WARN] paper={paper[1]} 题{go if go is not None else i} "
                                      f"目标题 #{other} 已挂在本卷别的位置（题号错位），"
                                      f"保留原行 #{qid} 不删除", flush=True)
                            else:
                                self._exec(
                                    "DELETE FROM paper_questions WHERE paper_id=%s AND question_id=%s",
                                    (paper[1], qid))
                                print(f"[WARN] paper={paper[1]} 题{go if go is not None else i} "
                                      f"新内容与已有题 #{other} 相同，改为复用该题"
                                      f"（原行 #{qid} 解除关联）", flush=True)
                            qid = other
                            self._fill_reused_question_fields(qid, q)
                        else:
                            self._update_question_row(qid, sid, q, content, opts, chash)
                            updated += 1
                elif exist:
                    print(f"[split] paper={paper[1]} 题{go if go is not None else i} "
                          f"旧行 #{exist[0][0]} 属于「{exist[0][8]}」，本卷「{q.get('source')}」"
                          f"另建独立题（材料/答案不再共用）", flush=True)

            # 2) 同卷同题号、只是关联被摘掉的旧行：**更新它**，绝不新建同号题
            #    （2026-11-01 人大附：题 7/18/23 都因此在卷内出现两份）
            if qid is None and paper is not None:
                orphan = self._query(
                    "SELECT q.id FROM questions q WHERE q.source=%s AND q.group_order=%s "
                    "AND NOT EXISTS (SELECT 1 FROM paper_questions pq WHERE pq.question_id=q.id) "
                    "ORDER BY q.id LIMIT 1",
                    (q.get("source"), q.get("group_order")),
                )
                if orphan:
                    qid = int(orphan[0][0])
                    self._update_question_row(qid, sid, q, content, opts, chash)
                    updated += 1
                    print(f"[INFO] paper={paper[1]} 题{q.get('group_order')} 复用同号旧行 #{qid}"
                          f"（更新内容，不新建）", flush=True)

            # 3) 其它情况：按（题干哈希 + 选项签名）复用 / 插入
            if qid is None:
                qid = self._reusable_question(chash, opts)
                if qid is None:
                    self._exec(
                        "INSERT INTO questions (subject_id, group_id, group_order, sub_no, type, difficulty, full_score, "
                        "content, options, answer, explanation, approach, material_text, material_url, "
                        "grade_band, source, source_year, content_hash, is_active) "
                        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                        (sid, q.get("group_id"), q.get("group_order"), q.get("sub_no") or 0,
                         q.get("type"), q.get("difficulty"),
                         q.get("full_score"),
                         content,
                         json.dumps(opts, ensure_ascii=False) if opts is not None else None,
                         q.get("answer") or "", q.get("explanation"), q.get("approach"),
                         q.get("material_text"),
                         q.get("material_url"),
                         q.get("grade_band"), q.get("source"), q.get("source_year"),
                         chash,
                         # LLM 补全/修复过的内容默认不进抽题池，人工复核后再置 1
                         0 if q.get("needs_review") else 1),
                    )
                    qid = int(self._query("SELECT LAST_INSERT_ID()")[0][0])
                    count += 1
                else:
                    self._fill_reused_question_fields(qid, q)
            # 知识点：extract 阶段已标（publish 透传 knowledge_points），这里落库。
            # INSERT IGNORE + uniq_qkp_q_kp 保证重跑幂等；未知 code 只告警不阻断。
            for code in q.get("knowledge_points") or []:
                kp_id = kp_map.get((sid, str(code).strip()))
                if kp_id is None:
                    print(f"[WARN] 未知知识点 code={code!r}（subject_id={sid}），跳过", flush=True)
                    continue
                kp_added += self._exec(
                    "INSERT IGNORE INTO question_knowledge_points "
                    "(question_id, knowledge_point_id, role) VALUES (%s,%s,'primary')",
                    (qid, kp_id),
                ) or 0
            if paper is not None:
                self._exec(
                    "INSERT IGNORE INTO paper_questions "
                    "(paper_id, question_id, question_no, group_id, group_order) "
                    "VALUES (%s,%s,%s,%s,%s)",
                    (paper[1], qid, i, q.get("group_id"), q.get("group_order")),
                )
                linked += 1
                if qid is not None:
                    # 首次导入与 --redo 都按同一规则纠正 in_exam；不读旧值，
                    # 否则老卷的现代文阅读会一直停在迁移写入的 0。
                    self._exec(
                        "UPDATE paper_questions SET in_exam=%s "
                        "WHERE paper_id=%s AND question_id=%s",
                        (self._in_exam_for(sid, content), paper[1], qid))
                    if qid not in linked_ids:
                        linked_ids.append(qid)
        if paper is not None:
            # 清掉本次没有关联到的历史行（重抽后丢掉的噪声题/缺题留下的僵尸行），
            # 再按卷面题号重排 question_no —— 用「本次挂了哪些题」判定，不看行数，
            # 避免题目整体位移时误删。
            if linked_ids:
                ph = ",".join(["%s"] * len(linked_ids))
                self._exec(
                    f"DELETE FROM paper_questions WHERE paper_id=%s "
                    f"AND question_id NOT IN ({ph})",
                    (paper[1], *linked_ids))
                # question_no 以卷面题号为准（缺题时才用行序兜底），删掉历史行后会重排，
                # 否则会出现「第一题编号是 2」这种错位。小问共用一个卷面题号，
                # 排序时用 sub_no 保证 26(1) 在 26(2) 前。
                self._exec(PAPER_QUESTION_RENUMBER_SQL, (paper[1], paper[1]))
                # 只摘关联不删题会留下 source 相同的孤儿行：题库/识别扫描按 source
                # 仍能扫到它们（燕山 2026 重抽 54→28 题后残留 24 行答案碎片）。
                # 删掉同 source 且未挂任何卷的孤儿题（跨卷共享的仍挂着别的卷，保留）。
                source = questions[0].get("source") if questions else None
                if source:
                    self._cleanup_orphan_questions(source, paper[1])
            self._exec(
                "UPDATE exam_papers SET question_count=%s WHERE id=%s", (linked, paper[1]))
            # 组卷守卫：同一份卷不允许出现两个同号题（会出现「两道 18 题」）。
            # 小问共用卷面题号是合法的，按 (question_no, sub_no) 判重。
            dup = self._check_duplicate_numbers(paper[1])
            if dup:
                print(f"[WARN] paper={paper[1]} 卷内题号重复：{dup}"
                      f"（组卷会出现同号题，请检查）", flush=True)
        self._conn.commit()
        if updated:
            print(f"[upsert] 同卷原址更新 {updated} 题", flush=True)
        if kp_added:
            print(f"[kps] 新增知识点关联 {kp_added} 条", flush=True)
        return count

    def _cleanup_orphan_questions(self, source: str, paper_id: int) -> int:
        """删除同 source、且不再挂任何试卷的孤儿题（重抽后消失的题）。

        被业务表（answers/错题本/变式题/exam_answers）引用时不删，只告警：
        增量入库不能静默清学生数据。
        """
        rows = self._query(
            "SELECT q.id FROM questions q WHERE q.source=%s "
            "AND NOT EXISTS (SELECT 1 FROM paper_questions pq "
            "WHERE pq.question_id=q.id)",
            (source,),
        )
        qids = [int(r[0]) for r in rows]
        if not qids:
            return 0
        ph = ",".join(["%s"] * len(qids))
        blocking: dict[str, int] = {}
        for t in self.QUESTIONS_BLOCKERS:
            if not self._table_exists(t):
                continue
            n = int(self._query(
                f"SELECT COUNT(*) FROM {t} WHERE question_id IN ({ph})", qids)[0][0])
            if n:
                blocking[t] = n
        if blocking:
            print(f"[WARN] paper={paper_id} 有 {len(qids)} 道重抽后不再关联的旧题"
                  f"被业务表引用，保留不删：{blocking}", flush=True)
            return 0
        deleted = self._delete(
            f"DELETE FROM questions WHERE id IN ({ph})", qids)
        if deleted:
            print(f"[cleanup] paper={paper_id} 清除重抽后残留的旧题 {deleted} 道",
                  flush=True)
        return deleted

    def delete_questions_by_source(self, source: str, purge_paper_data: bool = False) -> dict:
        """删除某 source（试卷文件名去扩展名）的题，供该卷幂等重载。

        - question_knowledge_points / paper_questions / question_hints 对 questions
          ON DELETE CASCADE，删题自动连带清。
        - blockers（answers/aux_error_books/main_error_books/variation_questions/
          exam_answers）对 questions ON DELETE RESTRICT——引用该卷题时：
            purge_paper_data=True → 显式删这些业务记录后继续（学生数据不可恢复）
            否则 → 返回 {"blocked": {...}}，不删除任何东西。

        Returns:
            {"question_ids": [...], "blocked": {...}, "purged": {...}, "deleted": n}
        """
        rows = self._query("SELECT id FROM questions WHERE source=%s", (source,))
        qids = [int(r[0]) for r in rows]
        out: dict = {"question_ids": qids, "blocked": {}, "purged": {}, "deleted": 0}
        if not qids:
            return out

        ph = ",".join(["%s"] * len(qids))
        inq = f"question_id IN ({ph})"

        # 1. 预检 blockers（该卷题被业务表引用？）
        blocking: dict[str, int] = {}
        error_book_ids: set[int] = set()
        for t in self.QUESTIONS_BLOCKERS:
            if not self._table_exists(t):
                continue
            n = int(self._query(f"SELECT COUNT(*) FROM {t} WHERE {inq}", qids)[0][0])
            if n > 0:
                blocking[t] = n
                if t in ("main_error_books", "aux_error_books"):
                    eb_rows = self._query(f"SELECT id FROM {t} WHERE {inq}", qids)
                    error_book_ids.update(int(r[0]) for r in eb_rows)
        if blocking and not purge_paper_data:
            out["blocked"] = blocking
            return out

        # 2. purge（显式 flag 时）：先子表后父表
        if blocking:
            # error_redo_logs 多态挂错题本（error_item_id=错题本行 id），先清避免孤儿
            if error_book_ids and self._table_exists("error_redo_logs"):
                eb_ph = ",".join(["%s"] * len(error_book_ids))
                for ebt in ("main", "aux"):
                    n = self._delete(
                        f"DELETE FROM error_redo_logs WHERE error_book_type=%s "
                        f"AND error_item_id IN ({eb_ph})",
                        (ebt, *sorted(error_book_ids)),
                    )
                    out["purged"]["error_redo_logs"] = (
                        out["purged"].get("error_redo_logs", 0) + n)
            # exam_answers 先于 answers（若两者都引用）；其余按表删引用行
            # remediation_set_items 对 questions 是 RESTRICT，必须在删 questions 前清
            for t in ("exam_answers", "answers", "variation_questions",
                      "aux_error_books", "main_error_books", "remediation_set_items"):
                if t in blocking and self._table_exists(t):
                    out["purged"][t] = self._delete(
                        f"DELETE FROM {t} WHERE {inq}", qids)

        # 3. 删除该卷题（CASCADE 清 QKP/paper_questions/question_hints）
        out["deleted"] = self._delete(
            "DELETE FROM questions WHERE source=%s", (source,))
        self._conn.commit()
        return out

    def delete_paper(self, paper_id: int, purge_paper_data: bool = False) -> dict:
        """删该试卷的关联（paper_questions）+ 孤立 questions，供重载。

        比 delete_questions_by_source 更准：按 paper_id 删 paper_questions 关联
        （覆盖新旧 source 格式——旧题 source 是试卷标题、新题 source 是文件名，
        按 source 删会漏旧题导致 paper_questions 残留重复）。

        跨卷共享题（仍被别的 paper 关联）保留 question 行，只删该 paper 关联。
        blockers（answers/错题本/变式题/exam_answers RESTRICT）引用时需
        purge_paper_data=True 显式清。
        """
        out: dict = {"paper_id": paper_id, "qids": [], "shared_preserved": 0,
                     "deleted_pq": 0, "deleted_questions": 0, "blocked": {}, "purged": {}}
        rows = self._query(
            "SELECT question_id FROM paper_questions WHERE paper_id=%s", (paper_id,))
        qids = [int(r[0]) for r in rows]
        out["qids"] = qids
        if not qids:
            return out
        ph = ",".join(["%s"] * len(qids))

        # 跨卷共享：仍被别的 paper 关联的 question（保留行，只删该 paper 关联）
        shared = set(int(r[0]) for r in self._query(
            f"SELECT DISTINCT question_id FROM paper_questions "
            f"WHERE question_id IN ({ph}) AND paper_id != %s",
            (*qids, paper_id)))
        to_delete = [q for q in qids if q not in shared]
        out["shared_preserved"] = len(shared)

        # blockers 预检
        blocking: dict[str, int] = {}
        error_book_ids: set[int] = set()
        for t in self.QUESTIONS_BLOCKERS:
            if not self._table_exists(t):
                continue
            n = int(self._query(
                f"SELECT COUNT(*) FROM {t} WHERE question_id IN ({ph})", qids)[0][0])
            if n > 0:
                blocking[t] = n
                if t in ("main_error_books", "aux_error_books"):
                    error_book_ids.update(
                        int(r[0]) for r in self._query(
                            f"SELECT id FROM {t} WHERE question_id IN ({ph})", qids))
        if blocking and not purge_paper_data:
            # 仍清 paper_questions 关联（不碰业务数据），只是保留被引用的旧 question 行
            out["deleted_pq"] = self._delete(
                "DELETE FROM paper_questions WHERE paper_id=%s", (paper_id,))
            self._conn.commit()
            out["blocked"] = blocking
            return out

        # purge（显式 flag）
        if blocking:
            if error_book_ids and self._table_exists("error_redo_logs"):
                eb_ph = ",".join(["%s"] * len(error_book_ids))
                for ebt in ("main", "aux"):
                    n = self._delete(
                        f"DELETE FROM error_redo_logs WHERE error_book_type=%s "
                        f"AND error_item_id IN ({eb_ph})",
                        (ebt, *sorted(error_book_ids)))
                    out["purged"]["error_redo_logs"] = (
                        out["purged"].get("error_redo_logs", 0) + n)
            # remediation_set_items 对 questions 是 RESTRICT，必须在删 questions 前清
            for t in ("exam_answers", "answers", "variation_questions",
                      "aux_error_books", "main_error_books", "remediation_set_items"):
                if t in blocking and self._table_exists(t):
                    out["purged"][t] = self._delete(
                        f"DELETE FROM {t} WHERE question_id IN ({ph})", qids)

        # 删该 paper 关联（CASCADE 不会自动清 paper_questions，手动删）
        out["deleted_pq"] = self._delete(
            "DELETE FROM paper_questions WHERE paper_id=%s", (paper_id,))
        # 删孤立 questions（跨卷共享的保留；CASCADE 清 QKP/question_hints）
        if to_delete:
            dph = ",".join(["%s"] * len(to_delete))
            out["deleted_questions"] = self._delete(
                f"DELETE FROM questions WHERE id IN ({dph})", to_delete)
        # 重导后只剩空壳的考试会话（answers 已清）一并删，避免历史里出现 0 题记录
        if purge_paper_data:
            out["purged"]["exam_sessions"] = self._delete(
                "DELETE FROM exam_sessions WHERE paper_id=%s AND id NOT IN "
                "(SELECT DISTINCT session_id FROM exam_answers)", (paper_id,))
        self._conn.commit()
        return out
