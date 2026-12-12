# 语文「按板块」专项训练 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 语文专项页新增「按板块」模式（与「按题型」并存），按试卷大题板块（基础知识/古诗文/名著阅读/非连续文本/记叙文/议论文）跨多卷选题训练。

**Architecture:** 三张专属映射表（卷级板块映射 / 文章体裁 / 题目级例外）承载分类，不动共享 `questions` 表；data-refinery 新增构建程序（存量全量回填 + `import_cli` 自动挂步）；后端三端点与「按题型」同构，counts/start 共用「按题取规范板块」派生表保证计数一致；前端复用 `PaperTypePanel`（加 `noun` prop）+ 新 hook，复用 `TargetedRunPage` 作答。

**Tech Stack:** MySQL 8（窗口函数）、Python 3（data-refinery，pytest）、NestJS + TypeScript（vitest）、React 19 + Zustand + Vite（vitest + @testing-library/react）。

**Spec:** `docs/superpowers/specs/2026-12-12-chinese-section-targeted-practice-design.md`

**DRY 说明（对 spec §8.2 的实现细化）：** spec 写「新增 SectionPanel 镜像 PaperTypePanel」。本计划用 **给 `PaperTypePanel` 加可选 `noun` prop（默认 `'题型'`）** 实现复用——语文按板块直接渲染 `PaperTypePanel noun="板块"`，不复制 343 行面板代码。默认值保证「按题型」行为零变化。这满足 spec「一个镜像面板」的意图且更 DRY。

---

## File Structure

**数据层（data-refinery）**
- Create `tools/db/migrations/2026-12-12_chinese_section_map.sql` — 三张表 DDL（幂等）。
- Modify `tools/db/schema.sql` — 追加三张表定义。
- Create `tools/data-refinery/src/chinese_sections.py` — 纯函数：标题→类别、体裁规则、规范板块排序键。无 DB/LLM 依赖，可单测。
- Create `tools/data-refinery/src/build_section_map.py` — DB 读写 + NULL 兜底 + 冲突检测 + 幂等 + 验收计数 + CLI（单卷/全量，dry-run/--apply）。
- Modify `tools/data-refinery/src/import_cli.py` — 新增「板块映射构建」stage（语文卷，入库+答案后）。
- Create `tools/data-refinery/tests/test_chinese_sections.py`
- Create `tools/data-refinery/tests/test_build_section_map.py`

**后端（apps/server）**
- Create `apps/server/src/common/chinese-sections.ts` — 6 板块码 + 白名单 + 标签 + `isSectionBlock`。
- Modify `apps/server/src/database/repositories/questions.repo.ts` — 新增 `countPaperSectionQuestions` / `findPaperSectionQuestions`（共用规范派生表 CTE）。
- Modify `apps/server/src/modules/training/training.service.ts` — 新增 `countPaperSectionQuestions` / `startPaperSectionPractice`。
- Modify `apps/server/src/modules/training/training.controller.ts` — 新增 3 端点 + `parseBlockList`。
- Create `apps/server/src/common/chinese-sections.test.ts`
- Modify `apps/server/src/database/repositories/questions.repo.test.ts`（或新建 `questions.section.repo.test.ts`）
- Modify `apps/server/src/modules/training/training.service.test.ts`（追加 section 用例）

**前端（apps/web）**
- Modify `apps/web/src/services/api.ts` — `getPaperSectionCounts` / `startPaperSectionPractice`（options 复用 `getPaperTypePapers`）。
- Modify `apps/web/src/subjectConfig.ts` — `TargetedMode` 加 `'section'`、`CN_SECTION_OPTIONS`、语文 `targetedModes`。
- Modify `apps/web/src/pages/student/training/PaperTypePanel.tsx` — 加 `noun` prop。
- Create `apps/web/src/pages/student/training/usePaperSectionMode.ts`
- Modify `apps/web/src/pages/student/training/TargetedConfigPage.tsx` — `MODE_LABELS.section`、hook、mode 渲染、start handoff。
- Create `apps/web/src/pages/student/training/usePaperSectionMode.test.ts`
- Modify `apps/web/src/pages/student/training/PaperTypePanel.test.tsx` — noun prop 渲染用例。

**文档**
- Modify `docs/K12智学系统-产品需求文档.md` §7.2、`docs/API接口与数据流设计文档.md`、`docs/api/openapi.yaml`、`docs/constraints/专项子系统.md`、`docs/ai-core-changelog.md`。

---

## Phase A — 数据层

### Task 1: 三张映射表（迁移 + schema）

**Files:**
- Create: `tools/db/migrations/2026-12-12_chinese_section_map.sql`
- Modify: `tools/db/schema.sql`（追加到 `paper_questions` 定义之后）

- [ ] **Step 1: 写迁移文件**

```sql
-- 语文「按板块」专项：三张专属映射表（不动 questions 共享表）
-- 幂等：CREATE TABLE IF NOT EXISTS，可重跑。
CREATE TABLE IF NOT EXISTS paper_section_map (
  paper_id BIGINT NOT NULL,
  group_id VARCHAR(50) NOT NULL COMMENT '大题序号（一/二/三/四/五），来自 paper_questions.group_id',
  category VARCHAR(20) NOT NULL COMMENT 'basic/classical/famous_works/reading/writing',
  title VARCHAR(200) DEFAULT NULL COMMENT '大题原标题（证据留存）',
  PRIMARY KEY (paper_id, group_id),
  CONSTRAINT fk_psm_paper FOREIGN KEY (paper_id) REFERENCES exam_papers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS passage_genre (
  material_url VARCHAR(300) NOT NULL COMMENT '文章身份 = questions.material_url',
  genre VARCHAR(20) NOT NULL COMMENT 'non_continuous/narrative/argumentative',
  PRIMARY KEY (material_url)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS question_section_override (
  question_id BIGINT NOT NULL,
  category VARCHAR(20) NOT NULL COMMENT '与 map 同词表：basic/classical/famous_works/reading/writing',
  PRIMARY KEY (question_id),
  CONSTRAINT fk_qso_question FOREIGN KEY (question_id) REFERENCES questions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

- [ ] **Step 2: 把同样三张表定义追加进 `tools/db/schema.sql`**（紧跟 `paper_questions` 表定义之后，保持与迁移一致）。

- [ ] **Step 3: 应用迁移并核对**

Run:
```bash
mysql -h localhost -u ai_k12 -pai_k12 ai_k12 < tools/db/migrations/2026-12-12_chinese_section_map.sql
python3 tools/db/schema_reconcile.py
```
Expected: 迁移无报错；reconcile 输出 schema.sql ↔ 线上库一致（含三张新表）。

- [ ] **Step 4: Commit**

```bash
git add tools/db/migrations/2026-12-12_chinese_section_map.sql tools/db/schema.sql
git commit -m "feat(db): 语文按板块三张映射表（paper_section_map/passage_genre/question_section_override）"
```

---

### Task 2: 标题→类别 + 体裁规则（纯函数，TDD）

**Files:**
- Create: `tools/data-refinery/src/chinese_sections.py`
- Test: `tools/data-refinery/tests/test_chinese_sections.py`

- [ ] **Step 1: 写失败测试**

```python
# tests/test_chinese_sections.py
from chinese_sections import title_to_category, rule_genre, SECTION_CATEGORIES, BLOCK_LABELS

def test_title_basic_variants():
    assert title_to_category("一、基础·运用（共 13 分）") == "basic"
    assert title_to_category("一、基础 · 运用") == "basic"

def test_title_classical_synonyms():
    assert title_to_category("二、古诗文阅读（共17分）") == "classical"
    assert title_to_category("二、文言文阅读") == "classical"
    assert title_to_category("二、古诗鉴赏") == "classical"

def test_title_famous_works():
    assert title_to_category("三、名著阅读（5分）") == "famous_works"
    assert title_to_category("三、整本书阅读") == "famous_works"

def test_title_reading_and_writing():
    assert title_to_category("四、现代文阅读（共25分）") == "reading"
    assert title_to_category("五、写作（40分）") == "writing"
    assert title_to_category("五、作文（40分）") == "writing"

def test_title_unknown_returns_none():
    assert title_to_category("六、综合性学习") is None
    assert title_to_category("22.评分标准") is None

def test_accumulation_not_a_trigger():
    # 「积累与运用」只是知识点树名，实测 0 份卷用作大题标题；不作 basic 触发词
    assert title_to_category("一、积累与运用") is None

def test_rule_genre_multi_material():
    assert rule_genre("材料一\n……\n材料二\n……\n材料三\n……") == "non_continuous"

def test_rule_genre_argumentative():
    assert rule_genre("本文的中心论点是……首先论证……其次……综上所述") == "argumentative"

def test_rule_genre_narrative():
    assert rule_genre("那年冬天，父亲背着我走过那条泥泞的小路……") == "narrative"

def test_rule_genre_uncertain_returns_none():
    assert rule_genre("短文本") is None

def test_block_labels_cover_six():
    assert set(BLOCK_LABELS) == set(SECTION_CATEGORIES)
    assert BLOCK_LABELS["non_continuous"] == "非连续文本"
```

- [ ] **Step 2: 运行确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_sections.py -v`
Expected: FAIL（`ModuleNotFoundError: chinese_sections`）。

- [ ] **Step 3: 实现纯函数**

```python
# src/chinese_sections.py
"""语文「按板块」分类纯函数：标题→类别、文章体裁规则。无 DB/LLM 依赖。

板块码（6 个最终 chip）：basic/classical/famous_works/non_continuous/narrative/argumentative。
中间类别（仅 map/override 用）：reading（现代文阅读，须叠体裁）、writing（作文，排除）。
说明文并入 non_continuous（2026-12-12 用户裁决）。
"""
from __future__ import annotations
import re

SECTION_CATEGORIES = (
    "basic", "classical", "famous_works",
    "non_continuous", "narrative", "argumentative",
)
BLOCK_LABELS = {
    "basic": "基础知识", "classical": "古诗文", "famous_works": "名著阅读",
    "non_continuous": "非连续文本", "narrative": "记叙文", "argumentative": "议论文",
}
# map/override 词表（含中间类别）
MAP_CATEGORIES = SECTION_CATEGORIES + ("reading", "writing")

# 标题关键词→类别，按顺序先命中先定。
# 注意：「积累与运用」是知识点树名，实测 0 份卷用作大题标题，不作触发词。
_TITLE_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"基础"), "basic"),
    (re.compile(r"古诗文|文言文|古诗|诗词|词"), "classical"),
    (re.compile(r"名著|整本书"), "famous_works"),
    (re.compile(r"现代文"), "reading"),
    (re.compile(r"作文|写作"), "writing"),
]

_MULTI_MATERIAL_RE = re.compile(r"材料[一二三四五六七八九十1-9]")
_ARG_RE = re.compile(r"论点|论证|论据|综上所述|中心论点")
_NARR_RE = re.compile(r"那年|小时候|记得|父亲|母亲|往事|回忆")


def title_to_category(title: str) -> str | None:
    """大题标题→类别；不属 6 类（含综合性学习/噪声）返回 None，交复核。"""
    for pat, cat in _TITLE_RULES:
        if pat.search(title or ""):
            return cat
    return None


def rule_genre(article: str) -> str | None:
    """文章正文→体裁（规则优先）；判不定返回 None，交本地模型。
    判据是文章正文，不是题干。说明文/多材料信息类→non_continuous。
    """
    text = article or ""
    if len(_MULTI_MATERIAL_RE.findall(text)) >= 2:
        return "non_continuous"
    if _ARG_RE.search(text):
        return "argumentative"
    if _NARR_RE.search(text):
        return "narrative"
    return None
```

- [ ] **Step 4: 运行确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_chinese_sections.py -v`
Expected: PASS（全部用例）。

- [ ] **Step 5: Commit**

```bash
git add tools/data-refinery/src/chinese_sections.py tools/data-refinery/tests/test_chinese_sections.py
git commit -m "feat(refinery): 语文板块标题→类别与体裁规则纯函数"
```

---

### Task 3: 构建程序核心（DB 读写 + 兜底 + 冲突 + 幂等 + 验收）

**Files:**
- Create: `tools/data-refinery/src/build_section_map.py`
- Test: `tools/data-refinery/tests/test_build_section_map.py`

依赖：`section_analyzer.analyze_sections`、`chinese_sections`、`llm.create_llm_client`、`config.RefineryConfig`。体裁规则判不定才调本地模型（`llm.complete(prompt, system)`），模型不可达只告警不阻塞。

- [ ] **Step 1: 写失败测试（用内存 sqlite 不行——MySQL 专用；改用 mock conn 验证 SQL 调用与纯逻辑）**

```python
# tests/test_build_section_map.py
from unittest.mock import MagicMock
import build_section_map as bsm

def test_resolve_block_reading_uses_genre():
    # final_section=reading → 取 genre
    assert bsm.resolve_block("reading", "narrative") == "narrative"
    assert bsm.resolve_block("classical", None) == "classical"
    assert bsm.resolve_block("writing", None) is None  # 排除
    assert bsm.resolve_block(None, None) is None

def test_canonical_order_key():
    # 规范排序键：year desc, exam_type field, paper_id, question_no, sub_no, qid
    rows = [
        {"qid": 1, "year": 2025, "exam_type": "期中", "paper_id": 9, "question_no": 1, "sub_no": 0},
        {"qid": 1, "year": 2026, "exam_type": "模拟二", "paper_id": 2, "question_no": 1, "sub_no": 0},
    ]
    canon = bsm.canonical_rows(rows)
    assert len(canon) == 1
    assert canon[0]["year"] == 2026  # 取最新卷那一行

def test_idempotent_genre_upsert_not_delete():
    conn = MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    bsm.upsert_genre(conn, "materials/chinese/abc/content.md", "narrative")
    sql = cur.execute.call_args[0][0]
    assert "ON DUPLICATE KEY UPDATE" in sql
    assert "DELETE" not in sql.upper()
```

- [ ] **Step 2: 运行确认失败**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_build_section_map.py -v`
Expected: FAIL（`ModuleNotFoundError: build_section_map`）。

- [ ] **Step 3: 实现构建程序**

```python
# src/build_section_map.py
"""语文板块映射构建：存量全量回填 + 新导入单卷构建。

三表幂等口径（spec §5.2 第 7 步）：
- paper_section_map：按卷 delete+rebuild。
- passage_genre：upsert，不按卷删（文章跨卷共享）。
- question_section_override：按题目全局规范计算，与单卷链接解耦。
规范板块（spec §5.3）：每 q.id 按 year/exam/paper/question_no/sub_no/qid 取第一行。
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path

import pymysql

from config import RefineryConfig
from section_analyzer import analyze_sections
from chinese_sections import title_to_category, rule_genre, MAP_CATEGORIES
from subject_codes import subject_code_for_parts

ROOT = Path(__file__).resolve().parents[1]
MD_ROOT = ROOT / "output" / "md"
REVIEW_PATH = ROOT / "output" / "section_map_review.jsonl"
EXAM_FIELD = ("模拟二", "模拟一", "零模", "期末", "期中")


def resolve_block(final_section: str | None, genre: str | None) -> str | None:
    if final_section is None or final_section == "writing":
        return None
    if final_section == "reading":
        return genre  # 可能 None → 排除待复核
    return final_section


def _order_key(r: dict):
    exam_rank = EXAM_FIELD.index(r["exam_type"]) if r["exam_type"] in EXAM_FIELD else len(EXAM_FIELD)
    return (-int(r["year"]), exam_rank, int(r["paper_id"]), int(r["question_no"]), int(r["sub_no"]), int(r["qid"]))


def canonical_rows(rows: list[dict]) -> list[dict]:
    """每 qid 取排序第一行（规范板块）。rows 含 qid/year/exam_type/paper_id/question_no/sub_no/block。"""
    best: dict[int, dict] = {}
    for r in rows:
        qid = int(r["qid"])
        if qid not in best or _order_key(r) < _order_key(best[qid]):
            best[qid] = r
    return list(best.values())


def upsert_genre(conn, material_url: str, genre: str) -> None:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO passage_genre (material_url, genre) VALUES (%s, %s) "
            "ON DUPLICATE KEY UPDATE genre=VALUES(genre)",
            (material_url, genre),
        )


def _classify_genre_llm(cfg, article: str) -> str | None:
    """规则判不定才调本地模型；不可达/非法只告警返回 None。"""
    try:
        from llm import create_llm_client
        llm = create_llm_client(cfg)
        prompt = (
            "判断下面这篇现代文阅读文章的体裁，只输出一个词："
            "non_continuous（非连续文本/说明文/多材料信息类）、narrative（记叙文）、argumentative（议论文）。\n\n"
            + article[:4000]
        )
        out = (llm.complete(prompt, "你是语文教研助手，只输出体裁英文码。") or "").strip().lower()
        for g in ("non_continuous", "narrative", "argumentative"):
            if g in out:
                return g
    except Exception as e:  # noqa: BLE001
        print(f"[WARN] 体裁判定模型不可达：{e}", flush=True)
    return None


def build_paper(conn, cfg, paper_id: int, source_key: str, apply: bool) -> dict:
    """构建单卷映射。返回验收计数 {classified, review, unclassified}。"""
    md = MD_ROOT / f"{source_key}.md"
    stats = {"classified": 0, "review": 0, "unclassified": 0}
    if not md.exists():
        print(f"[skip] paper={paper_id} 无 md：{md}", flush=True)
        return stats
    subject = subject_code_for_parts(Path(source_key).parts, default="chinese")
    _mapping, sections = analyze_sections(md.read_text(encoding="utf-8", errors="ignore"), subject)

    # 1) 卷级 map：delete+rebuild
    gid_cat: dict[str, str] = {}
    with conn.cursor() as cur:
        if apply:
            cur.execute("DELETE FROM paper_section_map WHERE paper_id=%s", (paper_id,))
        for s in sections:
            cat = title_to_category(s.title)
            if cat is None:
                continue  # 非 6 类大题（综合性学习等）→ 该区间题走复核
            gid_cat[s.gid] = cat
            if apply:
                cur.execute(
                    "INSERT INTO paper_section_map (paper_id, group_id, category, title) "
                    "VALUES (%s,%s,%s,%s) ON DUPLICATE KEY UPDATE category=VALUES(category), title=VALUES(title)",
                    (paper_id, s.gid, cat, s.title),
                )

    # 2) 取本卷题（含原卷题号 group_order、material_url、KP）
    with conn.cursor() as cur:
        cur.execute(
            "SELECT q.id, pq.question_no, pq.group_id, q.group_order, q.material_url, q.content "
            "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
            "WHERE pq.paper_id=%s ORDER BY pq.question_no", (paper_id,))
        rows = cur.fetchall()

    # 3) reading 文章体裁（按 material_url 归组，规则优先+模型兜底）
    reading_urls: dict[str, str] = {}
    for r in rows:
        gid = r[2]
        if gid_cat.get(gid) == "reading" and r[4]:
            reading_urls.setdefault(r[4], "")
    for url in reading_urls:
        article = _read_article(url)
        genre = rule_genre(article) or _classify_genre_llm(cfg, article)
        if genre and apply:
            upsert_genre(conn, url, genre)
        reading_urls[url] = genre or ""

    # 4) 逐题定板块；NULL group 用原卷题号套区间 + KP 兜底
    review = []
    overrides: dict[int, str] = {}
    for r in rows:
        qid, qno, gid, group_order, url, content = r
        cat = gid_cat.get(gid)
        if cat is None and gid is None:
            cat = _infer_by_position(sections, group_order, qno) or _infer_by_kp(conn, qid)
            if cat:
                overrides[qid] = cat
        block = resolve_block(cat, reading_urls.get(url) if cat == "reading" else None)
        if block is None:
            review.append({"paper_id": paper_id, "question_no": qno, "qid": qid, "reason": "no_block"})
            stats["review"] += 1
        else:
            stats["classified"] += 1

    # 5) override 按题目全局规范写（先清本题旧行再写，跨卷一致由 canonical 保证）
    if apply:
        with conn.cursor() as cur:
            for qid, cat in overrides.items():
                cur.execute(
                    "INSERT INTO question_section_override (question_id, category) VALUES (%s,%s) "
                    "ON DUPLICATE KEY UPDATE category=VALUES(category)", (qid, cat))

    if apply and review:
        with REVIEW_PATH.open("a", encoding="utf-8") as f:
            for item in review:
                f.write(json.dumps(item, ensure_ascii=False) + "\n")
    return stats


def _read_article(material_url: str) -> str:
    p = ROOT / "output" / "assets" / material_url
    try:
        return p.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return ""


def _infer_by_position(sections, group_order, qno) -> str | None:
    no = group_order or qno
    for s in sections:
        if s.start_no <= no <= s.end_no:
            return title_to_category(s.title)
    return None


def _infer_by_kp(conn, qid: int) -> str | None:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT kp.code FROM question_knowledge_points qkp "
            "JOIN knowledge_points kp ON kp.id=qkp.knowledge_point_id "
            "WHERE qkp.question_id=%s", (qid,))
        codes = [r[0] for r in cur.fetchall()]
    if any(c == "C0110" for c in codes):
        return "famous_works"
    if any(c.startswith("C02") for c in codes):
        return "classical"
    if any(c.startswith("C03") for c in codes):
        return "reading"
    if any(c.startswith("C01") for c in codes):
        return "basic"
    return None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paper-id", type=int)
    ap.add_argument("--subject", default="语文")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args(argv)
    cfg = RefineryConfig.from_env()
    conn = pymysql.connect(host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
                           password=cfg.db_pass, database=cfg.db_name,
                           charset="utf8mb4", autocommit=False)
    total = {"classified": 0, "review": 0, "unclassified": 0}
    try:
        with conn.cursor() as cur:
            if args.paper_id:
                cur.execute("SELECT id, source_key FROM exam_papers WHERE id=%s", (args.paper_id,))
            else:
                cur.execute("SELECT id, source_key FROM exam_papers ORDER BY id")
            papers = cur.fetchall()
        for pid, key in papers:
            if key.split("/")[0] != args.subject:
                continue
            st = build_paper(conn, cfg, pid, key, args.apply)
            for k in total:
                total[k] += st[k]
        if args.apply:
            conn.commit()
            print(f"[ok] 归类 {total['classified']} / 复核 {total['review']}", flush=True)
        else:
            conn.rollback()
            print(f"[dry-run] 将归类 {total['classified']} / 复核 {total['review']}；确认后加 --apply", flush=True)
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```

> 注：跨卷冲突检测（同一 qid 在不同卷 block 不同）在全量回填末尾追加：查 `paper_section_map`+`passage_genre`+`override` 拼各卷 block，按 qid 聚合 `COUNT(DISTINCT block)>1` 写复核清单。实现为 `main()` 全量分支末尾一段 SQL（见 Step 3b）。

- [ ] **Step 3b: 全量回填末尾追加冲突检测**（在 `main()` 的 `for pid` 循环后、commit 前）

```python
        if not args.paper_id and args.apply:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT q.id, COUNT(DISTINCT CASE WHEN COALESCE(o.category,m.category)='reading' "
                    "THEN g.genre ELSE COALESCE(o.category,m.category) END) AS nb "
                    "FROM paper_questions pq JOIN questions q ON q.id=pq.question_id "
                    "JOIN exam_papers p ON p.id=pq.paper_id "
                    "LEFT JOIN paper_section_map m ON m.paper_id=pq.paper_id AND m.group_id=pq.group_id "
                    "LEFT JOIN passage_genre g ON g.material_url=q.material_url "
                    "LEFT JOIN question_section_override o ON o.question_id=q.id "
                    "WHERE p.subject_id=2 GROUP BY q.id HAVING nb>1")
                conflicts = cur.fetchall()
            with REVIEW_PATH.open("a", encoding="utf-8") as f:
                for qid, nb in conflicts:
                    f.write(json.dumps({"qid": qid, "reason": "cross_paper_conflict", "blocks": nb}, ensure_ascii=False) + "\n")
            print(f"[conflict] {len(conflicts)} 道跨卷板块冲突题已记入复核清单", flush=True)
```

- [ ] **Step 4: 运行确认通过**

Run: `cd tools/data-refinery && python3 -m pytest tests/test_build_section_map.py -v`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add tools/data-refinery/src/build_section_map.py tools/data-refinery/tests/test_build_section_map.py
git commit -m "feat(refinery): 语文板块映射构建程序（三表幂等+兜底+冲突检测+验收计数）"
```

---

### Task 4: import_cli 挂「板块映射构建」步

**Files:**
- Modify: `tools/data-refinery/src/import_cli.py`（stages 组装处，约 911 行答案回填之后）

- [ ] **Step 1: 加 stage 入口函数**（在 `_answers_entry` 附近）

```python
def _section_map_entry(args):
    def run(_argv=None):
        from build_section_map import main as build_main
        sub = ["--subject", "语文", "--apply"]
        pid = getattr(args, "_resolved_paper_id", None)
        if pid:
            sub = ["--paper-id", str(pid), "--apply"]
        return build_main(sub)
    return run
```

> 注：`_resolved_paper_id` 若现有 args 无此属性，则在 `_resolve_file` 成功后把命中 paper_id 挂到 `args._resolved_paper_id`（与 `_resolved_rel` 同处）。单卷导入用 `--paper-id`，批量用 `--subject 语文`。

- [ ] **Step 2: 加辅助函数与参数**

```python
def _resolved_subject_is_chinese(args) -> bool:
    rel = getattr(args, "_resolved_rel", None)
    return bool(rel) and Path(rel).parts[0] == "语文"
```

`parse_args` 里加：`parser.add_argument("--skip-sections", action="store_true", help="跳过板块映射构建")`。
`_resolve_file` 成功命中单卷后，把 paper_id 挂到 `args._resolved_paper_id`（与设置 `args._resolved_rel` 同处；批量导入无单卷 id 时保持 None，构建程序走 `--subject 语文` 全量）。

- [ ] **Step 3: 在 stages 里追加**（答案回填 stage 之后、识别问题扫描之前；仅语文、非 cards_only/answers_only）

```python
    if (not args.cards_only and not answers_only and not getattr(args, "_preview", False)
            and not args.skip_sections and _resolved_subject_is_chinese(args)):
        stages.append(("6.5/9 板块映射构建（语文卷 → 三张映射表）", _section_map_entry(args), []))
```

- [ ] **Step 4: 验证不破坏现有流程**

Run: `cd tools/data-refinery && python3 -m pytest tests/ -k import -q`（若无 import 测试则 `python3 src/import_cli.py --help` 确认参数注册无报错）
Expected: 无报错；`--skip-sections` 出现在 help。

- [ ] **Step 5: Commit**

```bash
git add tools/data-refinery/src/import_cli.py
git commit -m "feat(refinery): import_cli 语文卷自动构建板块映射（可 --skip-sections）"
```

---

## Phase B — 后端

### Task 5: 板块常量与白名单

**Files:**
- Create: `apps/server/src/common/chinese-sections.ts`
- Test: `apps/server/src/common/chinese-sections.test.ts`

- [ ] **Step 1: 写失败测试**

```typescript
// chinese-sections.test.ts
import { describe, expect, it } from 'vitest';
import { SECTION_BLOCKS, isSectionBlock, SECTION_BLOCK_LABELS } from './chinese-sections.js';

describe('chinese-sections', () => {
  it('6 个板块码', () => {
    expect(SECTION_BLOCKS).toEqual([
      'basic', 'classical', 'famous_works', 'non_continuous', 'narrative', 'argumentative',
    ]);
  });
  it('白名单判定', () => {
    expect(isSectionBlock('basic')).toBe(true);
    expect(isSectionBlock('reading')).toBe(false);
    expect(isSectionBlock('writing')).toBe(false);
    expect(isSectionBlock('choice')).toBe(false);
  });
  it('标签齐全', () => {
    expect(SECTION_BLOCK_LABELS.non_continuous).toBe('非连续文本');
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/server && npx vitest run src/common/chinese-sections.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现**

```typescript
// common/chinese-sections.ts
/** 语文「按板块」6 个最终板块码（chip 顺序即此顺序）。reading/writing 是中间类别，不入白名单。 */
export const SECTION_BLOCKS = [
  'basic', 'classical', 'famous_works', 'non_continuous', 'narrative', 'argumentative',
] as const;
export type SectionBlock = (typeof SECTION_BLOCKS)[number];
export const SECTION_BLOCK_LABELS: Record<SectionBlock, string> = {
  basic: '基础知识', classical: '古诗文', famous_works: '名著阅读',
  non_continuous: '非连续文本', narrative: '记叙文', argumentative: '议论文',
};
export function isSectionBlock(value: unknown): value is SectionBlock {
  return typeof value === 'string' && (SECTION_BLOCKS as readonly string[]).includes(value);
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/server && npx vitest run src/common/chinese-sections.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/common/chinese-sections.ts apps/server/src/common/chinese-sections.test.ts
git commit -m "feat(server): 语文板块码白名单与标签"
```

---

### Task 6: 仓储——规范派生表 counts + start

**Files:**
- Modify: `apps/server/src/database/repositories/questions.repo.ts`（在 `findPaperTypeQuestions` 之后追加）
- Test: `apps/server/src/database/repositories/questions.section.repo.test.ts`

共用 CTE（spec §5.3）：每 qid 按 year/exam/paper/question_no/sub_no/qid 取 rn=1，block=COALESCE(override,map)，reading 叠 genre。

- [ ] **Step 1: 写失败测试**（mock pool，断言 SQL 含 ROW_NUMBER 与规范过滤；参考现有 repo 测试的 mock 方式）

```typescript
// questions.section.repo.test.ts
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { QuestionsRepository } from './questions.repo.js';

function makeRepo(rows: any[]) {
  const query = vi.fn().mockResolvedValue([rows]);
  const pool = { query } as any;
  return { repo: new QuestionsRepository(pool), query };
}

describe('countPaperSectionQuestions', () => {
  it('SQL 用 ROW_NUMBER 规范去重且排除 writing/NULL', async () => {
    const { repo, query } = makeRepo([{ block: 'basic', count: 3 }]);
    const res = await repo.countPaperSectionQuestions(7, 2, [1722, 669]);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain("block <> 'writing'");
    expect(sql).toContain('rn = 1');
    expect(res).toEqual([{ block: 'basic', count: 3 }]);
  });
});

describe('findPaperSectionQuestions', () => {
  it('SQL 用同一规范 CTE 且按 block IN 过滤', async () => {
    const { repo, query } = makeRepo([]);
    await repo.findPaperSectionQuestions(7, 2, [1722], ['basic', 'classical']);
    const sql = query.mock.calls[0][0] as string;
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY q.id');
    expect(sql).toContain('block IN');
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.section.repo.test.ts`
Expected: FAIL（方法不存在）。

- [ ] **Step 3: 实现仓储方法**（追加到 `questions.repo.ts`，并加 row 类型）

```typescript
export interface PaperSectionCountRow extends RowDataPacket {
  block: string;
  count: number;
}

// 规范派生表 CTE（counts 与 start 共用）。占位符顺序：subjectId, ...paperIds, studentId, subjectId
const SECTION_CANONICAL_CTE = `
  WITH canon AS (
    SELECT q.id AS qid, q.content, q.type, q.options, q.material_text, q.material_url,
      q.sub_no, q.source, q.subject_id, pq.question_no,
      p.year, p.exam_type, p.id AS paper_id,
      CASE WHEN COALESCE(o.category, m.category) = 'reading' THEN g.genre
           ELSE COALESCE(o.category, m.category) END AS block,
      ROW_NUMBER() OVER (
        PARTITION BY q.id
        ORDER BY p.year DESC, FIELD(p.exam_type,'模拟二','模拟一','零模','期末','期中'),
          p.id ASC, pq.question_no ASC, q.sub_no ASC, q.id ASC
      ) AS rn
    FROM paper_questions pq
    JOIN exam_papers p ON p.id = pq.paper_id
    JOIN questions q ON q.id = pq.question_id
    LEFT JOIN paper_section_map m ON m.paper_id = pq.paper_id AND m.group_id = pq.group_id
    LEFT JOIN passage_genre g ON g.material_url = q.material_url
    LEFT JOIN question_section_override o ON o.question_id = q.id
    WHERE p.subject_id = ? AND pq.paper_id IN (PLACEHOLDERS)
      AND q.is_active = 1 AND q.answer <> ''
      AND NOT EXISTS (
        SELECT 1 FROM student_hidden_questions shq
        WHERE shq.student_id = ? AND shq.subject_id = ? AND shq.question_id = q.id
      )
  )`;

async countPaperSectionQuestions(
  studentId: number, subjectId: number, paperIds: number[],
): Promise<PaperSectionCountRow[]> {
  const ph = paperIds.map(() => '?').join(',');
  const sql = SECTION_CANONICAL_CTE.replace('PLACEHOLDERS', ph) + `
    SELECT block, COUNT(*) AS count FROM canon
    WHERE rn = 1 AND block IS NOT NULL AND block <> 'writing'
    GROUP BY block`;
  const [rows] = await this.pool.query<RowDataPacket[]>(
    sql, [subjectId, ...paperIds, studentId, subjectId]);
  return rows as PaperSectionCountRow[];
}

async findPaperSectionQuestions(
  studentId: number, subjectId: number, paperIds: number[], blocks: string[],
): Promise<QuestionRow[]> {
  const ph = paperIds.map(() => '?').join(',');
  const bph = blocks.map(() => '?').join(',');
  const sql = SECTION_CANONICAL_CTE.replace('PLACEHOLDERS', ph) + `
    SELECT qid AS id, content, type, options, material_text, material_url,
      sub_no, source, subject_id, question_no
    FROM canon
    LEFT JOIN (${ANSWERED_TIMES_SQL}) ans ON ans.question_id = canon.qid
    WHERE rn = 1 AND block IN (${bph})
    ORDER BY
      CASE WHEN ans.question_id IS NULL THEN 0
           WHEN EXISTS (
             SELECT 1 FROM main_error_books meb
             WHERE meb.question_id = canon.qid
               AND meb.student_id = ? AND meb.subject_id = ? AND meb.is_cleared = 0
           ) THEN 1
           ELSE 2 END,
      FIELD(block, ${bph}), year DESC,
      FIELD(exam_type,'模拟二','模拟一','零模','期末','期中'),
      paper_id ASC, question_no ASC, sub_no ASC, qid ASC`;
  const [rows] = await this.pool.query<RowDataPacket[]>(
    sql, [
      subjectId, ...paperIds, studentId, subjectId,
      studentId, studentId, studentId, studentId,
      ...blocks,
      studentId, subjectId,
      ...blocks,
    ]);
  return rows as QuestionRow[];
}
```

> 注：`QuestionRow` 现有字段须含 `content/type/options/material_text/material_url/sub_no/source/subject_id/question_no`；`findPaperSectionQuestions` 返回行用 `qid AS id` 对齐 `QuestionRow.id`。service 层 `parseOptions`/`materialPositionFor` 照旧。

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/server && npx vitest run src/database/repositories/questions.section.repo.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/database/repositories/questions.repo.ts apps/server/src/database/repositories/questions.section.repo.test.ts
git commit -m "feat(server): 语文板块仓储（规范派生表 counts/start 同口径）"
```

---

### Task 7: 服务层 count/start

**Files:**
- Modify: `apps/server/src/modules/training/training.service.ts`（在 `startPaperTypePractice` 之后追加）
- Test: `apps/server/src/modules/training/training.service.test.ts`（追加 section describe）

- [ ] **Step 1: 写失败测试**（用现有 `mk`/`mkSvc` 装配；先给 `defaultQuestionsRepo` 补两个桩：`countPaperSectionQuestions: vi.fn().mockResolvedValue([])`、`findPaperSectionQuestions: vi.fn().mockResolvedValue([])`）

```typescript
// 追加到 training.service.test.ts
describe('TrainingService.countPaperSectionQuestions', () => {
  it('聚合 counts 与 total', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      countPaperSectionQuestions: vi.fn().mockResolvedValue([{ block: 'basic', count: 3 }]),
    }});
    const svc = mkSvc(deps);
    const res = await svc.countPaperSectionQuestions(7, 2, [1722]);
    expect(res).toEqual({ counts: { basic: 3 }, total: 3 });
  });
  it('paperIds 含无效卷 → 400', async () => {
    const deps = mk({ questionsRepo: { findExistingPaperIds: vi.fn().mockResolvedValue([]) }});
    const svc = mkSvc(deps);
    await expect(svc.countPaperSectionQuestions(7, 2, [999])).rejects.toThrow('paperIds 含无效试卷');
  });
});

describe('TrainingService.startPaperSectionPractice', () => {
  const q = (id: number) => ({ id, content: 't', type: 'choice', options: null,
    material_text: null, material_url: null, sub_no: 0, source: null, subject_id: 2, question_no: id });
  it('空题池 → 400', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      findPaperSectionQuestions: vi.fn().mockResolvedValue([]),
    }});
    await expect(mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['3'],
    })).rejects.toThrow('所选试卷与板块暂无可用题目');
  });
  it('>300 → 400', async () => {
    const deps = mk({ questionsRepo: {
      findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
      findPaperSectionQuestions: vi.fn().mockResolvedValue(Array.from({ length: 301 }, (_, i) => q(i + 1))),
    }});
    await expect(mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['10'],
    })).rejects.toThrow('本次题单超过 300 题');
  });
  it('建会话失败不阻断，sessionId=null', async () => {
    const deps = mk({
      questionsRepo: {
        findExistingPaperIds: vi.fn().mockResolvedValue([1722]),
        findPaperSectionQuestions: vi.fn().mockResolvedValue([q(1), q(2), q(3)]),
      },
      trainingSessionsRepo: { create: vi.fn().mockRejectedValue(new Error('db down')) },
    });
    const res = await mkSvc(deps).startPaperSectionPractice({
      studentId: 7, subjectId: 2, paperIds: [1722], blocks: ['basic'], enabledTiers: ['3'],
    });
    expect(res.questions).toHaveLength(3);
    expect(res.sessionId).toBeNull();
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/server && npx vitest run src/modules/training/training.service.test.ts -t Section`
Expected: FAIL（方法不存在）。

- [ ] **Step 3: 实现服务方法**（镜像 `countPaperTypeQuestions`/`startPaperTypePractice`，轴换板块）

```typescript
async countPaperSectionQuestions(studentId: number, subjectId: number, paperIds: number[]) {
  const unique = [...new Set(paperIds)];
  const existing = await this.questionsRepo.findExistingPaperIds(subjectId, unique);
  if (existing.length !== unique.length) {
    throw new BadRequestException('paperIds 含无效试卷');
  }
  const rows = await this.questionsRepo.countPaperSectionQuestions(studentId, subjectId, unique);
  const counts: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    const n = Number(row.count);
    counts[row.block] = n;
    total += n;
  }
  return { counts, total };
}

async startPaperSectionPractice(input: {
  studentId: number; subjectId: number; paperIds: number[];
  blocks: string[]; enabledTiers: string[];
}): Promise<{ questions: Array<{
  questionId: number; text: string; type: string;
  options: unknown[] | null; materialText: string | null; materialUrl: string | null;
  subNo: number; materialPosition: string | null;
  source: string | null; questionNo: number | null;
}>; sessionId: number | null }> {
  const existing = await this.questionsRepo.findExistingPaperIds(input.subjectId, input.paperIds);
  if (existing.length !== input.paperIds.length) {
    throw new BadRequestException('paperIds 含无效试卷');
  }
  const rows = await this.questionsRepo.findPaperSectionQuestions(
    input.studentId, input.subjectId, input.paperIds, input.blocks);
  // 规范派生表已每题一行，无需再去重
  if (rows.length === 0) {
    throw new BadRequestException('所选试卷与板块暂无可用题目');
  }
  if (rows.length > 300) {
    throw new BadRequestException('本次题单超过 300 题，请缩小板块或试卷范围');
  }
  const tierKey = pickAwardTierKey(rows.length, input.enabledTiers);
  if (tierKey == null) {
    throw new BadRequestException('可练题数不足以匹配任何已开启档位');
  }
  let sessionId: number | null = null;
  try {
    sessionId = await this.trainingSessionsRepo.create({
      student_id: input.studentId, task_code: targetedTaskCode(input.subjectId),
      subject_id: input.subjectId, tier_key: tierKey,
      expected_count: rows.length, ref_type: 'paper_section', ref_id: null,
    });
  } catch (err) {
    this.logger.warn(
      `paper section session create failed (student=${input.studentId}): ${err instanceof Error ? err.message : String(err)}`);
  }
  const questions = rows.map((q) => ({
    questionId: q.id, text: q.content, type: q.type,
    options: parseOptions(q.options),
    materialText: q.material_text ?? null, materialUrl: q.material_url ?? null,
    subNo: Number(q.sub_no ?? 0),
    materialPosition: materialPositionFor(q.subject_id ?? input.subjectId),
    source: q.source ?? null, questionNo: q.question_no ?? null,
  }));
  return { questions, sessionId };
}
```

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/server && npx vitest run src/modules/training/training.service.test.ts -t Section`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/modules/training/training.service.ts apps/server/src/modules/training/training.service.test.ts
git commit -m "feat(server): 语文板块服务层 count/start（ref_type=paper_section）"
```

---

### Task 8: 控制器三端点

**Files:**
- Modify: `apps/server/src/modules/training/training.controller.ts`（在 paper-types 端点后追加；import `isSectionBlock`）

- [ ] **Step 1: 加 `parseBlockList` 辅助**（镜像 `parseTypeList`，白名单换 `isSectionBlock`）

```typescript
function parseBlockList(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new BadRequestException('blocks 不能为空');
  }
  const blocks: string[] = [];
  for (const value of raw) {
    if (!isSectionBlock(value)) {
      throw new BadRequestException('blocks 含非法板块');
    }
    if (!blocks.includes(value)) blocks.push(value);
  }
  return blocks;
}
```

- [ ] **Step 2: 加三端点**（学科守卫仅语文 `subjectId===2`）

```typescript
@Get('paper-sections/options')
async getPaperSectionOptions(
  @Query('subjectId', ParseIntPipe) subjectId: number,
  @CurrentUser() user: JwtUser,
) {
  if (subjectId !== SUBJECT_CHINESE) {
    throw new BadRequestException('按板块仅支持语文 subjectId=2');
  }
  return this.trainingService.listPaperTypePapers(user.sub, subjectId);
}

@Get('paper-sections/counts')
async getPaperSectionCounts(
  @Query('subjectId', ParseIntPipe) subjectId: number,
  @Query('paperIds') paperIds: string | undefined,
  @CurrentUser() user: JwtUser,
) {
  if (subjectId !== SUBJECT_CHINESE) {
    throw new BadRequestException('按板块仅支持语文 subjectId=2');
  }
  return this.trainingService.countPaperSectionQuestions(
    user.sub, subjectId, parsePaperIdsQuery(paperIds));
}

@Post('paper-sections/start')
async startPaperSectionPractice(
  @Body() dto: { subjectId?: unknown; paperIds?: unknown; blocks?: unknown },
  @CurrentUser() user: JwtUser,
) {
  const subjectId = Number(dto?.subjectId);
  if (subjectId !== SUBJECT_CHINESE) {
    throw new BadRequestException('按板块仅支持语文 subjectId=2');
  }
  const paperIds = parsePaperIdList(dto?.paperIds);
  const blocks = parseBlockList(dto?.blocks);
  const taskCode = targetedTaskCode(subjectId);
  const enabledTiers = await this.pointRulesService.listTierKeys(user.sub, taskCode);
  if (enabledTiers.length === 0) {
    throw new BadRequestException('家长未开启本学科专项档位');
  }
  return this.trainingService.startPaperSectionPractice({
    studentId: user.sub, subjectId, paperIds, blocks, enabledTiers,
  });
}
```

import 处加 `SUBJECT_CHINESE`（来自 `common/subject-config.js`）与 `isSectionBlock`（来自 `common/chinese-sections.js`）。

- [ ] **Step 3: 构建 + 现有测试不回归**

Run: `cd apps/server && npm run build && npx vitest run src/modules/training/`
Expected: tsc 通过；training 测试全绿。

- [ ] **Step 4: Commit**

```bash
git add apps/server/src/modules/training/training.controller.ts
git commit -m "feat(server): 语文按板块三端点（options/counts/start，仅 subjectId=2）"
```

---

## Phase C — 前端

### Task 9: api.ts 板块函数

**Files:**
- Modify: `apps/web/src/services/api.ts`（在 `startPaperTypePractice` 之后追加）

- [ ] **Step 1: 追加函数**（options 复用 `getPaperTypePapers`，不新增）

```typescript
/** 语文按板块：指定卷集合下各板块可练数；counts 缺失板块按 0。 */
export function getPaperSectionCounts(
  subjectId: number, paperIds: number[],
): Promise<{ counts: Record<string, number>; total: number }> {
  const qs = new URLSearchParams({ subjectId: String(subjectId), paperIds: paperIds.join(',') });
  return fetchApi<{ counts: Record<string, number>; total: number }>(
    `/training/paper-sections/counts?${qs.toString()}`);
}

/** 语文按板块开练：服务端返回整条题单；sessionId 可为 null。 */
export function startPaperSectionPractice(payload: {
  subjectId: number; paperIds: number[]; blocks: string[];
}): Promise<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }> {
  return fetchApi<{ questions: TargetedPracticeQuestion[]; sessionId: number | null }>(
    '/training/paper-sections/start',
    { method: 'POST', body: JSON.stringify(payload) });
}
```

- [ ] **Step 2: 类型检查**

Run: `cd apps/web && npx tsc -b --noEmit`
Expected: 无错误。

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/services/api.ts
git commit -m "feat(web): 语文按板块 api 函数"
```

---

### Task 10: subjectConfig 新模式与板块选项

**Files:**
- Modify: `apps/web/src/subjectConfig.ts`

- [ ] **Step 1: `TargetedMode` 加 `'section'`**

```typescript
export type TargetedMode = 'kp' | 'model' | 'paper' | 'type' | 'section';
```

- [ ] **Step 2: 加 `CN_SECTION_OPTIONS`**（放在 `CN_TYPE_OPTIONS` 之后）

```typescript
export const CN_SECTION_OPTIONS: readonly SubjectTypeOption[] = [
  { value: 'basic', label: '基础知识' },
  { value: 'classical', label: '古诗文' },
  { value: 'famous_works', label: '名著阅读' },
  { value: 'non_continuous', label: '非连续文本' },
  { value: 'narrative', label: '记叙文' },
  { value: 'argumentative', label: '议论文' },
];
```

- [ ] **Step 3: 语文 `targetedModes` 加 `'section'`**

```typescript
targetedModes: ['kp', 'paper', 'type', 'section'],
```

- [ ] **Step 4: 类型检查**

Run: `cd apps/web && npx tsc -b --noEmit`
Expected: 无错误（`MODE_LABELS` 在 Task 12 补，此处若报 Record 缺 key 先一并补 `section: '按板块'`）。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/subjectConfig.ts
git commit -m "feat(web): 语文新增 section 模式与 CN_SECTION_OPTIONS"
```

---

### Task 11: PaperTypePanel 加 noun prop（DRY 复用）

**Files:**
- Modify: `apps/web/src/pages/student/training/PaperTypePanel.tsx`
- Test: `apps/web/src/pages/student/training/PaperTypePanel.test.tsx`

- [ ] **Step 1: 写失败渲染测试**

```typescript
// 追加到 PaperTypePanel.test.tsx（沿用现有 props fixture）
it('noun="板块" 时标题与文案用板块', () => {
  render(<PaperTypePanel {...baseProps} noun="板块" />);
  expect(screen.getByRole('heading', { name: '板块' })).toBeTruthy();
  expect(screen.getByText('未选板块')).toBeTruthy();
});
it('默认 noun 仍为题型（按题型零变化）', () => {
  render(<PaperTypePanel {...baseProps} />);
  expect(screen.getByRole('heading', { name: '题型' })).toBeTruthy();
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperTypePanel.test.tsx`
Expected: FAIL（noun prop 不存在 / 文案不符）。

- [ ] **Step 3: 加 prop 并替换硬编码文案**

`PaperTypePanelProps` 加 `noun?: string;`，解构默认 `noun = '题型'`。替换：
- `<h2 ...>题型</h2>` → `{noun}`
- `'未选题型'` → `` `未选${noun}` ``
- `'题型计数加载失败'` → `` `${noun}计数加载失败` ``
- `'请缩小题型或试卷范围'` → `` `请缩小${noun}或试卷范围` ``
- `'所选试卷与题型暂无可用题目'` → `` `所选试卷与${noun}暂无可用题目` ``
- `aria-label="题型选择"` → `` `${noun}选择` ``

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/PaperTypePanel.test.tsx`
Expected: PASS（含原有按题型用例不回归）。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/student/training/PaperTypePanel.tsx apps/web/src/pages/student/training/PaperTypePanel.test.tsx
git commit -m "feat(web): PaperTypePanel 加 noun prop 供按板块复用（默认题型零变化）"
```

---

### Task 12: usePaperSectionMode hook

**Files:**
- Create: `apps/web/src/pages/student/training/usePaperSectionMode.ts`
- Test: `apps/web/src/pages/student/training/usePaperSectionMode.test.ts`

镜像 `usePaperTypeMode`，差异：API 换 `getPaperTypePapers`（options 复用）/`getPaperSectionCounts`/`startPaperSectionPractice`；选项用 `CN_SECTION_OPTIONS`；标题前缀「按板块」；字段名 `selectedBlocks`/`toggleBlock`/`orderedSelectedBlocks`。

- [ ] **Step 1: 写失败测试**（镜像 `usePaperTypeMode.test.ts`，mock 换 section API）

```typescript
// usePaperSectionMode.test.ts
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePaperSectionMode } from './usePaperSectionMode';
import { getPaperTypePapers, getPaperSectionCounts, startPaperSectionPractice,
  type PointRuleTier, type TrainingPaperTypePaper } from '@/services/api';

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return { ...actual, getPaperTypePapers: vi.fn(), getPaperSectionCounts: vi.fn(), startPaperSectionPractice: vi.fn() };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const papers: TrainingPaperTypePaper[] = [
  { id: 1722, title: '2026 海淀 初三 模拟二', grade: '初三', semester: 'second', year: 2026, examType: '模拟二', district: '海淀', availableCount: 25 },
];
const tiers: PointRuleTier[] = [
  { tierKey: '3', tierLabel: '3 题', points: 8, dailyLimit: null, completedToday: null, remainingToday: null, isActive: true },
];

describe('usePaperSectionMode', () => {
  it('active=true 拉试卷；选卷触发板块计数', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperSectionCounts).mockResolvedValue({ counts: { basic: 7, classical: 8 }, total: 15 });
    const { result } = renderHook(() => usePaperSectionMode(2, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    act(() => result.current.togglePaper(1722));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    expect(result.current.counts.basic).toBe(7);
    expect(result.current.typeOptions.map(o => o.value)).toContain('non_continuous');
  });
  it('start 产出按板块标题', async () => {
    vi.mocked(getPaperTypePapers).mockResolvedValue({ papers });
    vi.mocked(getPaperSectionCounts).mockResolvedValue({ counts: { classical: 8 }, total: 8 });
    vi.mocked(startPaperSectionPractice).mockResolvedValue({ questions: [] as any, sessionId: 1 });
    const { result } = renderHook(() => usePaperSectionMode(2, true, tiers));
    await waitFor(() => expect(result.current.papersStatus).toBe('ok'));
    act(() => result.current.togglePaper(1722));
    await waitFor(() => expect(result.current.countsStatus).toBe('ok'));
    act(() => result.current.toggleType('classical'));
    // questions 为空 → emptyHint，不产出 handoff（镜像 usePaperTypeMode 行为）
    await act(async () => { await result.current.start(); });
    expect(result.current.emptyHint).toBe(true);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/web && npx vitest run src/pages/student/training/usePaperSectionMode.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 hook**（完整镜像 `usePaperTypeMode.ts`，逐处替换）

复制 `usePaperTypeMode.ts` 全文为 `usePaperSectionMode.ts`，做以下替换：
- import：`getPaperTypeCounts`→`getPaperSectionCounts`，`startPaperTypePractice`→`startPaperSectionPractice`；`getPaperTypePapers` 保留。
- `import { getTrainingSubject } ...` 改为 `import { CN_SECTION_OPTIONS } from '@/subjectConfig'`；`typeOptions` 直接用 `CN_SECTION_OPTIONS`（不再从 subject.typeOptions 取）。
- 函数名 `usePaperTypeMode`→`usePaperSectionMode`。
- **对外返回键名保持与 `PaperTypePanelProps` 一致**：`selectedTypes`/`toggleType`/`typeOptions`/`orderedSelectedTypes` 不改名（Task 13 注①，避免展开映射）。内部语义是板块，但键名沿用，减少与 panel 的摩擦。
- `getPaperTypeCounts`→`getPaperSectionCounts`；`startPaperTypePractice({... types: orderedSelectedTypes})`→`startPaperSectionPractice({... blocks: orderedSelectedTypes})`。
- 标题：`` `按题型：${labels...}` ``→`` `按板块：${labels...}` ``。
- 错误文案「题型计数加载失败」→「板块计数加载失败」。
- `typeOptions` 返回 `CN_SECTION_OPTIONS`。

- [ ] **Step 4: 运行确认通过**

Run: `cd apps/web && npx vitest run src/pages/student/training/usePaperSectionMode.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/student/training/usePaperSectionMode.ts apps/web/src/pages/student/training/usePaperSectionMode.test.ts
git commit -m "feat(web): usePaperSectionMode hook（镜像按题型，轴换板块）"
```

---

### Task 13: TargetedConfigPage 集成

**Files:**
- Modify: `apps/web/src/pages/student/training/TargetedConfigPage.tsx`

- [ ] **Step 1: import 与 MODE_LABELS**

```typescript
import { usePaperSectionMode } from './usePaperSectionMode';
// MODE_LABELS 加：
section: '按板块',
```

- [ ] **Step 2: hook 实例**（在 `const paperType = usePaperTypeMode(...)` 之后）

```typescript
const paperSection = usePaperSectionMode(subjectId, mode === 'section', tiers);
```

- [ ] **Step 3: start handoff**（镜像 `startPaperType`）

```typescript
const startPaperSection = async () => {
  const handoff = await paperSection.start();
  if (!handoff) return;
  sessionStorage.setItem('training:targeted', JSON.stringify(handoff));
  navigate(`/student/training/targeted/run${subjectQuery}`);
};
```

- [ ] **Step 4: mode 渲染**（在 `{mode === 'type' && (...)}` 之后）

```typescript
{mode === 'section' && (
  <PaperTypePanel
    {...paperSection}
    noun="板块"
    tiers={tiers}
    tiersError={tiersError}
    reloadTiers={() => void loadTiers()}
    onStart={() => void startPaperSection()}
  />
)}
```

> 注：`paperSection` 返回键名须与 `PaperTypePanelProps` 对齐——hook 里 `selectedBlocks/toggleBlock` 需在展开时映射为 panel 的 `selectedTypes/toggleType`。两种做法择一：① hook 返回沿用 `selectedTypes/toggleType` 键名（内部语义是板块）；② 展开时显式 `selectedTypes={paperSection.selectedBlocks} toggleType={paperSection.toggleBlock}`。**采用①**：hook 对外键名保持 `selectedTypes/toggleType/typeOptions`（与 panel 一致），内部状态名可叫 blocks，减少映射摩擦。Task 12 的返回对象据此用 `selectedTypes/toggleType` 键名。

- [ ] **Step 5: 切学科重置**（现有 `useEffect([subjectId])` 重置里，若 mode 可能停在 section，确认 `setMode('kp')` 已覆盖；hook 内部已按 subjectId 重置）。

- [ ] **Step 6: 类型检查 + 构建**

Run: `cd apps/web && npx tsc -b --noEmit && npm run build`
Expected: 无错误。

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/pages/student/training/TargetedConfigPage.tsx
git commit -m "feat(web): 语文专项页集成按板块模式（复用 PaperTypePanel noun=板块）"
```

---

## Phase D — 文档与回填执行

### Task 14: 文档同步

**Files:**
- Modify: `docs/K12智学系统-产品需求文档.md` §7.2、`docs/API接口与数据流设计文档.md`、`docs/api/openapi.yaml`、`docs/constraints/专项子系统.md`、`docs/ai-core-changelog.md`

- [ ] **Step 1: PRD §7.2** 增「按板块专项（2026-12-12）」说明：语文新增、与按题型并存、6 板块、说明文并入非连续、入口名「按板块」。

- [ ] **Step 2: API 文档 + openapi.yaml** 增三端点（`/api/training/paper-sections/options|counts|start`），两份同步；start 请求体 `blocks`、响应同 paper-types/start；状态码按实际（GET 200、POST 201）。

- [ ] **Step 3: constraints/专项子系统.md** 增「按板块专项（2026-12-12）」节：题池谓词同按题型、分类轴=三表规范派生表、counts/start 同口径、排序、上限 300/200、积分 ref_type=paper_section、仅 subjectId=2。

- [ ] **Step 4: ai-core-changelog.md** 记录本次设计 + 回填实测数字（Task 15 产出后补）。

- [ ] **Step 5: 核对两文档端点清单一致**（CLAUDE.md API 同步铁律）。

- [ ] **Step 6: Commit**

```bash
git add docs/K12智学系统-产品需求文档.md docs/API接口与数据流设计文档.md docs/api/openapi.yaml docs/constraints/专项子系统.md docs/ai-core-changelog.md
git commit -m "docs: 语文按板块专项（PRD/API/openapi/constraints/changelog 同步）"
```

---

### Task 15: 全量回填 + 验收

**Files:** 无代码改动（执行 + 验证）

- [ ] **Step 1: dry-run 预览**

Run: `cd tools/data-refinery && python3 src/build_section_map.py --subject 语文`
Expected: 打印「将归类 N / 复核 M」，无报错。

- [ ] **Step 2: 正式回填**

Run: `cd tools/data-refinery && python3 src/build_section_map.py --subject 语文 --apply`
Expected: 「归类 N / 复核 M」+「跨卷板块冲突题 K 道已记入复核清单」。

- [ ] **Step 3: 验收口径核对**（spec §9）

Run:
```bash
mysql -h localhost -u ai_k12 -pai_k12 ai_k12 -e "
SELECT
  (SELECT COUNT(*) FROM paper_section_map) AS map_rows,
  (SELECT COUNT(*) FROM passage_genre) AS genre_rows,
  (SELECT COUNT(*) FROM question_section_override) AS override_rows;
SELECT COUNT(*) AS review_items FROM section_map_review_jsonl_count;" 2>/dev/null
wc -l tools/data-refinery/output/section_map_review.jsonl
```
Expected: 三表有行；复核清单逐条可解释（标题缺失/非 6 类/跨卷冲突）。目标：可练语文题非复核项 100% 有规范板块。

- [ ] **Step 4: 端到端验证（curl，不用截图）**

Run: 起后端 `node dist/main.js`，用学生 JWT 打：
```bash
curl -s "http://localhost:3000/api/training/paper-sections/counts?subjectId=2&paperIds=1722,669" -H "Authorization: Bearer <token>"
```
Expected: 返回 6 板块计数，`sum(counts)==total`；海淀 1722 古诗文含 q7580 与否取决于答案（问题一不修，q7580 仍无答案被排除，属预期）。

- [ ] **Step 5: 把实测数字补进 changelog（Task 14 Step 4），Commit**

```bash
git add docs/ai-core-changelog.md
git commit -m "docs: 语文按板块全量回填实测数字"
```

---

## Self-Review 记录

- **Spec 覆盖**：§4 三表→Task1；§5.2 标题/体裁/兜底/冲突/幂等→Task2/3；§6 管线→Task4；§7 端点→Task5/6/7/8；§8 前端→Task9/10/11/12/13；§9 测试→各 Task 测试步 + Task15 验收；§10 文档→Task14。无遗漏。
- **占位符**：无 TBD/TODO；每步含完整代码或精确命令。
- **类型一致**：`SECTION_BLOCKS`/`isSectionBlock`（Task5）↔ controller `parseBlockList`（Task8）↔ api `blocks`（Task9）↔ hook `blocks`（Task12）一致；仓储 `PaperSectionCountRow.block`（Task6）↔ service `row.block`（Task7）一致；hook 对外键名 `selectedTypes/toggleType/typeOptions`（Task12/13 注①）↔ PaperTypePanelProps 一致。
- **DRY 细化**：SectionPanel 以 PaperTypePanel+noun 实现（Task11），已在 header 注明，满足 spec §8.2 意图。