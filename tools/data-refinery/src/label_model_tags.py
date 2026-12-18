"""数学题中考模型标签：一条命令完成读库 → LLM 打标 → 写库 → 抽检 CSV。

用法：
    cd tools/data-refinery && python3 src/label_model_tags.py            # 增量：只补未处理/上次失败的题
    cd tools/data-refinery && python3 src/label_model_tags.py --redo     # 重标已有标签的题（忽略已处理标记）
    python3 src/label_model_tags.py --question-id 123 --question-id 456  # 指定题（仍默认增量，配 --redo 强制重标）
    python3 src/label_model_tags.py --file "2026 海淀 模拟一"           # 按卷名/来源关键词模糊找卷（同 import_cli --file），命中多份时交互选择
    python3 src/label_model_tags.py --paper-id 42                       # 直接指定试卷 id（整卷待打标题）
    python3 src/label_model_tags.py --list-models         # 看可选模型、默认模型、最近测试是否可用
    python3 src/label_model_tags.py --model qwen4-max      # 指定模型（llm_plans 模型名/别名）
    python3 src/label_model_tags.py --year 2026 --grade 初三 --question-no 27   # 按试卷条件选目标题
    python3 src/label_model_tags.py --year 2026 --grade 初三 --question-no 27 --dry-run   # 只列出将标注的题

`--question-id` 是题目主键（`questions.id`），`--question-no` 是卷面印刷题号
（`paper_questions.question_no`，多卷可同号）；整卷打标用 `--file`（关键词）或 `--paper-id`。

增量依据 `questions.model_tagged_at`：成功写库（含判定「无标签」的空结果）后置时间戳；
LLM/写库失败保持 NULL，下次运行自动重试。新导入/重灌删题重建后时间戳为 NULL，会被自动捡起。

试卷条件过滤（--year/--grade/--semester/--question-no/--exam-type/--district）走
`paper_questions` + `exam_papers` 同一行的 EXISTS 子查询：多个条件须落在同一份卷子上，
多个值用逗号分隔（OR）。筛出的**全部**题（可能几十/上百道、跨多卷）在一次运行内逐题标注。
学科默认数学（--subject 不填即数学，只支持数学/math）。

设计：docs/superpowers/specs/2026-11-14-math-model-tags-design.md
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import sys
import unicodedata
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import pymysql
from PIL import Image

from config import RefineryConfig
from llm import create_llm_client
from model_tags import (
    LOW_CONFIDENCE, TAG_JSON_SCHEMA, build_review_rows, build_system_prompt,
    build_user_prompt, collect_image_data_urls, compute_flags,
    extract_image_refs, normalize_base_url, pick_review_sample, validate_tags,
)
from extract import _parse_json_object
from api_key_crypto import decrypt_api_key
from llm_plans import (
    list_available_model_names, print_available_models,
    resolve_label_default_model, resolve_model_plan,
)
from scope_filter import TERM_ALIASES, split_keyword

SUBJECT_ID = 1
MATH_SUBJECT_NAMES = {"数学", "math"}
SUPPORTED_PROVIDERS = {"qwen", "local", "kimi", "deepseek", "openai", "anthropic"}
PROMPT_FILE = Path(__file__).parent / "prompts" / "model_tagger" / "math.txt"
REVIEW_DIR = Path(__file__).parent.parent / "output" / "model_tags"
REVIEW_FIELDS = [
    "question_id", "paper_refs", "type", "difficulty",
    "category", "category_name", "model", "model_name",
    "confidence", "reason", "flags",
]


@dataclass(frozen=True)
class ModelConfig:
    provider: str
    model: str
    base_url: str
    api_key: str = field(repr=False)
    protocol: str = "openai"
    source: str = "llm_plans"


@dataclass
class Outcome:
    question: dict
    tags: list
    flags: list[str]
    dropped: int
    image_missing: bool
    error: str = ""
    raw: str = ""


def parse_tags_response(raw: str) -> list[dict] | None:
    # _parse_json_object 在完全无法解析时抛 JSONDecodeError（ValueError 子类），
    # 这里统一降级为 None，交给调用方决定是否重试。
    try:
        data = _parse_json_object(raw)
    except (TypeError, ValueError):
        return None
    # 合法 JSON 未必是对象（"5" -> int、'"tags"' -> str、'[]' -> list），
    # 非 dict 直接判失败，避免 `in` / 下标访问抛 TypeError。
    if not isinstance(data, dict) or not data:
        return None
    if "tags" not in data:
        return None
    tags = data["tags"]
    if not isinstance(tags, list):
        return None
    filtered = [t for t in tags if isinstance(t, dict)]
    # 非空但全是非法条目（如 [1,2]）= 模型没按格式输出，不是「这题没有标签」。
    # 若当 [] 返回，下游会删掉旧标签且不报错 —— 宁可判解析失败去重试。
    if tags and not filtered:
        return None
    return filtered


def _config_from_plan(resolved: dict, requested: str) -> ModelConfig:
    provider = resolved["provider_type"]
    protocol = resolved["protocol"]
    if protocol == "anthropic" or provider == "anthropic":
        provider = "anthropic"
    if provider not in SUPPORTED_PROVIDERS:
        raise SystemExit(
            f"[error] 模型 {requested!r} 的渠道客户端类型 {provider!r} 不受支持，"
            f"可用：{sorted(SUPPORTED_PROVIDERS)}"
        )
    base_url = resolved["base_url"]
    if protocol != "anthropic":
        base_url = normalize_base_url(base_url)
    else:
        base_url = base_url.rstrip("/")
    return ModelConfig(
        provider, resolved["model_id"], base_url, resolved["api_key"],
        protocol=protocol, source=resolved["plan_key"],
    )


def load_model_config(conn, model_key: str | None) -> ModelConfig:
    """解析要用的模型：显式 --model > 后台「打标默认」模型 > 兜底 qwen3.8-max。

    优先 llm_plans/llm_plan_models，未命中回落旧 llm_models（均需解密 key）。
    """
    if model_key:
        resolved = resolve_model_plan(conn, model_key)
        if resolved:
            return _config_from_plan(resolved, model_key)
    else:
        resolved = resolve_label_default_model(conn)
        if resolved:
            return _config_from_plan(resolved, resolved["model_id"])
        model_key = "qwen3.8-max"
        resolved = resolve_model_plan(conn, model_key)
        if resolved:
            return _config_from_plan(resolved, model_key)

    assert model_key is not None
    # 兼容旧表：llm_models（历史 key 与 llm_plans 同款密文，必须解密后再用）
    with conn.cursor() as cur:
        cur.execute(
            "SELECT provider_type, model_id, base_url, api_key "
            "FROM llm_models WHERE model_key=%s AND is_enabled=1",
            (model_key,),
        )
        row = cur.fetchone()
    if not row:
        names = list_available_model_names(conn)
        hint = (f"；llm_plans 可用模型：{', '.join(names[:20])}"
                f"{'...' if len(names) > 20 else ''}；"
                f"可运行 python3 src/label_model_tags.py --list-models 查看") if names else ""
        raise SystemExit(
            f"[error] 没有启用的模型 {model_key!r}（llm_plans / llm_models 均未找到）{hint}"
        )
    provider, model, base_url, encrypted = row
    if provider not in SUPPORTED_PROVIDERS:
        raise SystemExit(
            f"[error] 打标暂只支持 provider {sorted(SUPPORTED_PROVIDERS)}，"
            f"当前模型 {model_key!r} 的 provider 为 {provider!r}"
        )
    try:
        api_key = decrypt_api_key(encrypted)
    except ValueError as e:
        raise SystemExit(f"[error] 模型 {model_key!r} 的 API Key 解密失败：{e}") from e
    return ModelConfig(provider, model, normalize_base_url(base_url), api_key,
                       protocol="openai", source=f"llm_models:{model_key}")


@dataclass(frozen=True)
class PaperFilter:
    """按试卷维度筛题（各条件在同一份卷子上取交集，值列表内部取 OR）。"""
    years: tuple[int, ...] = ()
    grades: tuple[str, ...] = ()
    semesters: tuple[str, ...] = ()
    question_nos: tuple[int, ...] = ()
    exam_types: tuple[str, ...] = ()
    districts: tuple[str, ...] = ()

    @property
    def active(self) -> bool:
        return bool(self.years or self.grades or self.semesters
                    or self.question_nos or self.exam_types or self.districts)

    def describe(self) -> str:
        parts = []
        if self.years:
            parts.append("year=" + ",".join(map(str, self.years)))
        if self.grades:
            parts.append("grade=" + ",".join(self.grades))
        if self.semesters:
            parts.append("semester=" + ",".join(self.semesters))
        if self.question_nos:
            parts.append("question_no=" + ",".join(map(str, self.question_nos)))
        if self.exam_types:
            parts.append("exam_type=" + ",".join(self.exam_types))
        if self.districts:
            parts.append("district=" + ",".join(self.districts))
        return " ".join(parts)


def _split_values(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [v.strip() for v in raw.split(",") if v.strip()]


def _parse_int_values(raw: str | None, name: str, *,
                      min_value: int, max_value: int | None = None) -> tuple[int, ...]:
    values: list[int] = []
    for item in _split_values(raw):
        try:
            n = int(item)
        except ValueError:
            raise ValueError(f"{name} 必须是整数，收到 {item!r}") from None
        if n < min_value or (max_value is not None and n > max_value):
            rng = f"{min_value}..{max_value}" if max_value is not None else f">={min_value}"
            raise ValueError(f"{name} 超出范围（{rng}），收到 {item!r}")
        if n not in values:
            values.append(n)
    return tuple(values)


def parse_paper_filter(*, subject: str | None = None, years: str | None = None,
                       grades: str | None = None, semesters: str | None = None,
                       question_nos: str | None = None,
                       exam_types: str | None = None,
                       districts: str | None = None) -> PaperFilter:
    """CLI 字符串参数 -> PaperFilter；非法值抛 ValueError（由 main 转成 parser.error）。"""
    if subject is not None and subject.strip().casefold() not in MATH_SUBJECT_NAMES:
        raise ValueError(f"中考模型打标只支持数学学科，收到 --subject {subject!r}")
    normalized_semesters: list[str] = []
    for item in _split_values(semesters):
        key = TERM_ALIASES.get(item)
        if key is None:
            raise ValueError(
                f"--semester 不认识 {item!r}，可用值：first/上/上册/上学期、second/下/下册/下学期")
        if key not in normalized_semesters:
            normalized_semesters.append(key)
    return PaperFilter(
        years=_parse_int_values(years, "--year", min_value=1000, max_value=9999),
        grades=tuple(dict.fromkeys(_split_values(grades))),
        semesters=tuple(normalized_semesters),
        question_nos=_parse_int_values(question_nos, "--question-no", min_value=1),
        exam_types=tuple(dict.fromkeys(_split_values(exam_types))),
        districts=tuple(dict.fromkeys(_split_values(districts))),
    )


def _nfkc(text: str) -> str:
    return unicodedata.normalize("NFKC", str(text)).casefold()


def paper_label(title: str, source_key: str) -> str:
    """候选卷的可读标签：同名卷带上素材原名才能区分。"""
    leaf = (source_key or "").rstrip("/").rsplit("/", 1)[-1]
    return title if leaf in ("", title) else f"{title}（来源：{leaf}）"


def filter_papers_by_keyword(rows: list[tuple[int, str, str]],
                             keyword: str) -> list[tuple[int, str, str]]:
    """试卷关键词筛选：空格等分词后所有词都出现在 title 或 source_key（NFKC + casefold）。"""
    tokens = split_keyword(_nfkc(keyword))
    if not tokens:
        return []
    return [
        row for row in rows
        if all(t in _nfkc(f"{row[1]}\n{row[2]}") for t in tokens)
    ]


def load_all_papers(conn) -> list[tuple[int, str, str]]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, title, source_key FROM exam_papers "
            "WHERE subject_id=%s ORDER BY id",
            (SUBJECT_ID,),
        )
        return [(int(r[0]), r[1] or "", r[2] or "") for r in cur.fetchall()]


def _fetch_paper_row(conn, paper_id: int) -> tuple[int, str, str] | None:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, title, source_key FROM exam_papers "
            "WHERE id=%s AND subject_id=%s",
            (paper_id, SUBJECT_ID),
        )
        row = cur.fetchone()
    return (int(row[0]), row[1] or "", row[2] or "") if row else None


def resolve_paper(conn, *, paper_id: int | None = None, keyword: str | None = None,
                  interactive: bool | None = None,
                  read_input: Callable[[str], str] | None = None,
                  out: Callable[..., Any] = print) -> tuple[int, str, str] | None:
    """定位要打标的试卷：--paper-id 直接取；--file 按关键词模糊匹配，多份时交互选择。

    返回 (paper_id, title, source_key)；未定位/用户取消返回 None（不猜测）。
    """
    if paper_id is not None:
        row = _fetch_paper_row(conn, paper_id)
        if row is None:
            out(f"[error] --paper-id {paper_id} 在 exam_papers 中不存在或不是数学试卷",
                flush=True)
            return None
        out(f"[匹配] --paper-id {paper_id} → 试卷 #{row[0]} "
            f"{paper_label(row[1], row[2])}", flush=True)
        return row

    if not split_keyword(_nfkc(keyword or "")):
        out("[error] 试卷关键词不能为空（空格分词，所有词需出现在卷名或 source_key）",
            flush=True)
        return None
    rows = filter_papers_by_keyword(load_all_papers(conn), keyword or "")
    if not rows:
        out(f"[error] 关键词「{keyword}」没有匹配到试卷。"
            "换个关键词（空格分词、所有词都要出现在卷名/素材路径里），"
            "或直接给 --paper-id。", flush=True)
        return None
    if len(rows) == 1:
        row = rows[0]
        out(f"[匹配] 关键词「{keyword}」→ 试卷 #{row[0]} "
            f"{paper_label(row[1], row[2])}", flush=True)
        return row

    out(f"[匹配] 关键词「{keyword}」命中 {len(rows)} 份试卷：", flush=True)
    for i, (pid, title, source_key) in enumerate(rows, 1):
        out(f"  {i}. #{pid} {paper_label(title, source_key)}", flush=True)
    if interactive is None:
        try:
            interactive = sys.stdin.isatty()
        except Exception:
            interactive = False
    if not interactive:
        out("[error] 非交互终端无法选择，请用 --paper-id 指定；或在终端交互运行。",
            flush=True)
        return None
    read = read_input or input
    ans = read("输入序号选择（直接回车取消）› ").strip()
    if not ans.isdigit() or not (1 <= int(ans) <= len(rows)):
        out("[取消] 未选择试卷，未做任何改动", flush=True)
        return None
    return rows[int(ans) - 1]


def build_question_where(question_ids: list[int] | None,
                         only_untagged: bool,
                         paper_filter: PaperFilter | None = None,
                         paper_id: int | None = None
                         ) -> tuple[list[str], list[Any]]:
    """load_questions 的 WHERE 片段与参数（纯函数，便于测增量口径）。"""
    where = [
        "q.subject_id=%s",
        "q.is_active=1",
        "(q.grade_band='junior' OR q.grade_band IS NULL)",
        # 教研人工改过模型标签（含人工清空）的题不碰：增量与 --redo 都不得覆盖
        "COALESCE(q.model_tag_source, '') <> 'manual'",
        "NOT EXISTS (SELECT 1 FROM question_model_tags qmt_manual "
        "            WHERE qmt_manual.question_id = q.id AND qmt_manual.source = 'manual')",
    ]
    params: list[Any] = [SUBJECT_ID]
    if only_untagged:
        where.append("q.model_tagged_at IS NULL")
    if question_ids:
        where.append(f"q.id IN ({','.join(['%s'] * len(question_ids))})")
        params.extend(question_ids)
    if (paper_filter and paper_filter.active) or paper_id is not None:
        # 试卷维度条件必须落在同一份卷子上：用 EXISTS 避免同题多卷时行重复。
        conds = ["fpq.question_id = q.id", "fep.subject_id=%s"]
        filter_params: list[Any] = [SUBJECT_ID]
        if paper_id is not None:
            conds.append("fpq.paper_id=%s")
            filter_params.append(paper_id)
        if paper_filter and paper_filter.active:
            for column, values in (
                ("fep.year", paper_filter.years),
                ("fep.grade", paper_filter.grades),
                ("fep.semester", paper_filter.semesters),
                ("fpq.question_no", paper_filter.question_nos),
                ("fep.exam_type", paper_filter.exam_types),
                ("fep.district", paper_filter.districts),
            ):
                if values:
                    conds.append(f"{column} IN ({','.join(['%s'] * len(values))})")
                    filter_params.extend(values)
        where.append(
            "EXISTS (SELECT 1 FROM paper_questions fpq "
            "JOIN exam_papers fep ON fep.id = fpq.paper_id "
            f"WHERE {' AND '.join(conds)})"
        )
        params.extend(filter_params)
    return where, params


def format_question_line(question: dict) -> str:
    """dry-run 预览的一行：题号 + 卷面出处 + 题型/难度 + 题干摘要。"""
    content = " ".join((question.get("content") or "").split())
    if len(content) > 60:
        content = content[:60] + "…"
    refs = question.get("paper_refs") or "-"
    return (f"  id={question['id']}  {refs}  "
            f"[{question.get('type') or '-'} | 难度{question.get('difficulty') or '-'}]  "
            f"{content}")


def load_questions(conn, limit: int | None, question_ids: list[int] | None,
                   only_untagged: bool = True,
                   paper_filter: PaperFilter | None = None,
                   paper_id: int | None = None) -> list[dict]:
    where, params = build_question_where(
        question_ids, only_untagged, paper_filter, paper_id)
    sql = f"""
        SELECT q.id, q.type, q.difficulty, q.grade_band,
               q.content, q.options, q.material_text, q.explanation, q.approach,
               GROUP_CONCAT(DISTINCT CONCAT(ep.title, ' 第', pq.question_no, '题')
                            ORDER BY ep.title SEPARATOR ' | ') AS paper_refs
        FROM questions q
        LEFT JOIN paper_questions pq ON pq.question_id = q.id
        LEFT JOIN exam_papers ep ON ep.id = pq.paper_id
        WHERE {' AND '.join(where)}
        GROUP BY q.id
        ORDER BY q.id
    """
    with conn.cursor() as cur:
        cur.execute(sql, params)
        cols = [d[0] for d in cur.description]
        rows = [dict(zip(cols, r)) for r in cur.fetchall()]
    bad = [r["id"] for r in rows if r["grade_band"] not in (None, "junior")]
    if bad:
        # 用 SystemExit 而非 assert：python -O 会摘掉 assert，年级守卫必须永远生效。
        raise SystemExit(f"[error] 年级守卫失败: 非初中题被卷入 {bad[:10]}")
    if limit is not None:
        rows = rows[:limit]
    return rows


def _has_evidence(question: dict) -> bool:
    """只有图、解析或思路算证据；纯文字题干不算（对应 spec 的 55 道无证据题）。"""
    return bool(
        extract_image_refs(question.get("content"), question.get("options"))
        or (question.get("explanation") or "").strip()
        or (question.get("approach") or "").strip()
    )


def _red_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), (255, 0, 0)).save(buf, format="PNG")
    return "data:image/png;base64," + b64encode(buf.getvalue()).decode("ascii")


def preflight(llm: Any, with_images: bool) -> None:
    try:
        # 提示词必须含 JSON 字样：OpenAI 兼容端点的 json_object 模式会强校验
        resp = llm.complete("你是助手。", '请只输出 JSON：{"status":"ok"}')
    except Exception as e:
        raise SystemExit(f"[error] LLM 预检失败：{e}（检查网络 / VPN / Key）") from e
    # 只要求模型应答了「ok」；"OK" / "好的" 同样算通过。
    if not any(k in (resp.content or "").lower() for k in ("ok", "okay", "好的", "好")):
        raise SystemExit(f"[error] LLM 预检返回异常：{resp.content!r}")
    if not with_images:
        return
    try:
        resp = llm.complete_with_images(
            "你是图片识别助手。", '这张图是什么颜色？只输出 JSON：{"color":"..."}',
            [_red_png_data_url()],
        )
    except Exception as e:
        raise SystemExit(f"[error] 多模态预检失败：{e}（模型不支持图片？）") from e
    text = (resp.content or "").lower()
    if not any(k in text for k in ("红", "red", "255")):
        raise SystemExit(f"[error] 多模态预检失败：模型没识别出红色（{resp.content!r}）")


def label_one(question: dict, llm: Any, system_prompt: str,
              assets_root: Path, with_images: bool) -> Outcome:
    image_urls: list[str] = []
    image_missing = False
    raw = ""
    try:
        if with_images:
            image_urls, image_missing = collect_image_data_urls(question, assets_root)
        user_prompt = build_user_prompt(question)

        def call(text: str) -> str:
            if image_urls:
                return llm.complete_with_images(system_prompt, text, image_urls).content
            return llm.complete(system_prompt, text).content

        raw = call(user_prompt)
        parsed = parse_tags_response(raw)
        if parsed is None:
            raw = call(
                user_prompt + "\n\n上次输出无法解析：最终回答必须是一个 JSON 对象，"
                "最外层是 {\"tags\":[...]}，不能是裸数组 [...]。"
                "只输出该 JSON，不要解释、不要 Markdown 围栏。"
            )
            parsed = parse_tags_response(raw)
        if parsed is None:
            return Outcome(question, [], [], 0, image_missing,
                           error="parse_failed", raw=(raw or "")[:1000])
    except Exception as e:
        return Outcome(question, [], [], 0, image_missing, error=str(e),
                       raw=raw[:1000])

    result = validate_tags(parsed)
    if not result.tags and result.dropped > 0:
        # 全部条目都没过校验（未知大类 / 模型驱动类缺模型）属于格式性失败，
        # 不能当成「这题无标签」去删旧标签。
        return Outcome(question, [], [], result.dropped, image_missing,
                       error="validate_failed", raw=(raw or "")[:1000])
    flags = compute_flags(
        result.tags,
        difficulty=int(question.get("difficulty") or 0),
        has_evidence=_has_evidence(question),
        image_missing=image_missing,
        extra_flags=result.flags,
    )
    return Outcome(question, result.tags, flags, result.dropped, image_missing,
                   raw=(raw or "")[:1000])


def write_tags(conn, question_id: int, tags: list) -> None:
    from model_tags import CATEGORY_NAMES, MODEL_NAMES
    conn.begin()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "DELETE FROM question_model_tags "
                "WHERE question_id=%s AND source='llm'",
                (question_id,),
            )
            if tags:
                cur.executemany(
                    "INSERT IGNORE INTO question_model_tags "
                    "(question_id, category, category_name, model, model_name, "
                    " confidence, reason, source) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,'llm')",
                    [
                        (question_id, t.category, CATEGORY_NAMES[t.category],
                         t.model, MODEL_NAMES[t.category].get(t.model, ""),
                         t.confidence, t.reason)
                        for t in tags
                    ],
                )
            # 已处理标记（空结果同样算处理完成）；显式 updated_at=updated_at
            # 避免仅因打标刷新题目的 updated_at。
            cur.execute(
                "UPDATE questions SET model_tagged_at=CURRENT_TIMESTAMP(3), "
                "model_tag_source='llm', updated_at=updated_at WHERE id=%s",
                (question_id,),
            )
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def write_csv(path: Path, rows: list[dict], fields: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="数学题中考模型标签")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--question-id", type=int, action="append", default=None,
                        help="题目 id（questions.id，不是试卷 id；可重复传多个；"
                             "整卷打标请用 --file / --paper-id）")
    parser.add_argument("--subject", default="数学",
                        help="学科过滤（默认数学；只支持数学/math）")
    paper_group = parser.add_mutually_exclusive_group()
    paper_group.add_argument("--paper-id", type=int, default=None,
                             help="试卷 id（exam_papers.id）；整卷所有待打标题")
    paper_group.add_argument("--file", default=None,
                             help="试卷关键词（同 import_cli --file：空格分词，"
                                  "所有词须命中 title 或 source_key，不是文件路径；"
                                  "命中多份时列编号选择）")
    parser.add_argument("--year", help="试卷年份过滤（4 位，如 2026），逗号分隔多个")
    parser.add_argument("--grade", help="试卷年级过滤（如 初三），逗号分隔多个")
    parser.add_argument("--semester",
                        help="试卷学期过滤（first/second/上/下/上册/下册），逗号分隔多个")
    parser.add_argument("--question-no",
                        help="卷面印刷题号（paper_questions.question_no，如 27；"
                             "须配合卷子条件，不是题 id），逗号分隔多个")
    parser.add_argument("--exam-type", help="试卷类型过滤（如 期末/期中/模拟一），逗号分隔多个")
    parser.add_argument("--district", help="试卷区县过滤（如 海淀），逗号分隔多个")
    parser.add_argument("--redo", action="store_true",
                        help="重标：忽略 model_tagged_at，覆盖已有 llm 标签"
                             "（默认跳过已处理过的题）")
    parser.add_argument("--model", "--model-key", dest="model_key",
                        default=None,
                        help="模型名（llm_plans 的 model_id 或别名，如 qwen4-max / "
                             "qwen3.8-max / deepseek-flash / local；不传则用后台「打标默认」模型，"
                             "未设置时回退 qwen3.8-max；--model-key 为旧写法）")
    parser.add_argument("--list-models", action="store_true",
                        help="列出可选模型（含打标默认/默认渠道/最近可用性测试结果）后退出")
    parser.add_argument("--dry-run", action="store_true",
                        help="只查询并列出将标注的题，不调 LLM、不写库")
    parser.add_argument("--concurrency", type=int, default=4)
    parser.add_argument("--no-images", action="store_true")
    args = parser.parse_args(argv)
    if args.limit is not None and args.limit < 1:
        parser.error("--limit 必须 >= 1")
    if args.concurrency < 1:
        parser.error("--concurrency 必须 >= 1")
    if args.paper_id is not None and args.paper_id <= 0:
        parser.error("--paper-id 必须是正整数")
    try:
        paper_filter = parse_paper_filter(
            subject=args.subject, years=args.year, grades=args.grade,
            semesters=args.semester, question_nos=args.question_no,
            exam_types=args.exam_type, districts=args.district,
        )
    except ValueError as e:
        parser.error(str(e))

    cfg = RefineryConfig.from_env()
    conn = pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
    )
    try:
        if args.list_models:
            print_available_models(conn)
            return 0
        paper_id = None
        paper_note = ""
        if args.paper_id is not None or args.file:
            chosen = resolve_paper(conn, paper_id=args.paper_id, keyword=args.file)
            if chosen is None:
                return 2
            paper_id = chosen[0]
            paper_note = (f"，试卷 #{chosen[0]} "
                          f"{paper_label(chosen[1], chosen[2])}")
        # 先查题再预检：空集合或 --dry-run 直接返回，不建客户端、不发任何网络请求。
        questions = load_questions(conn, args.limit, args.question_id,
                                   only_untagged=not args.redo,
                                   paper_filter=paper_filter,
                                   paper_id=paper_id)
        if not questions:
            print("[done] 没有需要标注的题（已全部处理过；重标已有标签的题加 --redo）",
                  flush=True)
            if args.question_id:
                requested = ",".join(str(qid) for qid in args.question_id)
                print(f"[warn] --question-id {requested} 没有匹配到可标注的题"
                      f"（不存在 / 非数学 / 已停用 / 非初中 / 已处理过且未加 --redo），"
                      f"请核对题号", flush=True)
            if paper_id is not None:
                print(f"[warn] 试卷 #{paper_id} 没有匹配到可标注的题"
                      f"（无在架初中数学待标题 / 已处理过且未加 --redo / 其他条件不符），"
                      f"请核对试卷或条件", flush=True)
            if paper_filter.active:
                print(f"[warn] 试卷条件 {paper_filter.describe()} 没有匹配到可标注的题"
                      f"（无此卷/此卷无此题号 / 非数学 / 已停用 / 非初中 / "
                      f"已处理过且未加 --redo），请核对条件", flush=True)
            return 0
        if args.dry_run:
            filter_note = paper_note + (
                f"，筛选 {paper_filter.describe()}" if paper_filter.active else "")
            print(f"[dry-run] 命中 {len(questions)} 题{filter_note}；未调 LLM、未写库，"
                  f"去掉 --dry-run 执行才会打标", flush=True)
            for q in questions:
                print(format_question_line(q), flush=True)
            return 0

        model_cfg = load_model_config(conn, args.model_key)

        llm_kwargs: dict[str, Any] = {
            "provider": model_cfg.provider,
            "model": model_cfg.model, "base_url": model_cfg.base_url,
            "max_tokens": 512, "max_retries": 2,
            "thinking": False, "enable_cache": False,
        }
        if model_cfg.protocol == "anthropic":
            # 各家 coding plan 的 anthropic 端点走 Authorization: Bearer（同 Claude Code 的 AUTH_TOKEN）
            llm_kwargs["auth_token"] = model_cfg.api_key
        else:
            llm_kwargs["api_key"] = model_cfg.api_key
        if model_cfg.provider != "local":
            # 本地 27B 的 TTFT 高，LocalLlmClient 默认 300s；别用 120s 把它覆盖掉。
            llm_kwargs["timeout"] = 120
        llm = create_llm_client(**llm_kwargs)
        with_images = not args.no_images
        if with_images and model_cfg.protocol == "anthropic":
            raise SystemExit(
                "[error] 所选模型只命中 Anthropic 协议渠道（该客户端不支持图片输入）；"
                "请加 --no-images 或换带 OpenAI 协议端点的渠道"
            )
        preflight(llm, with_images)
        if model_cfg.protocol != "anthropic":
            # 预检不能带打标 schema（会把 {"status":"ok"} 也约束成 {"tags":[]}）；
            # 正式打标用 json_schema 强制 {"tags":[...]}，端点不支持时 _request 自动降级
            llm = create_llm_client(**{**llm_kwargs, "response_format": TAG_JSON_SCHEMA})

        try:
            prompt_rules = PROMPT_FILE.read_text(encoding="utf-8")
        except OSError as e:
            raise SystemExit(f"[error] 找不到 prompt 文件 {PROMPT_FILE}：{e}") from e
        system_prompt = build_system_prompt(prompt_rules)
        assets_root = cfg.output_dir / "assets"
        filter_note = paper_note + (
            f"，筛选 {paper_filter.describe()}" if paper_filter.active else "")
        model_note = "" if args.model_key else "，后台打标默认"
        print(f"[start] 待标注 {len(questions)} 题，模型 {model_cfg.model}"
              f"（{model_cfg.source}{model_note}），"
              f"图片 {'on' if with_images else 'off'}，并发 {args.concurrency}"
              f"{filter_note}", flush=True)

        outcomes: list[Outcome] = []
        failed: list[Outcome] = []
        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            futures = {
                pool.submit(label_one, q, llm, system_prompt, assets_root, with_images): q
                for q in questions
            }
            for i, fut in enumerate(as_completed(futures), 1):
                question = futures[fut]
                try:
                    outcome = fut.result()
                except Exception as e:
                    outcome = Outcome(question, [], [], 0, False, error=str(e))
                outcomes.append(outcome)
                if outcome.error:
                    failed.append(outcome)
                else:
                    try:
                        write_tags(conn, outcome.question["id"], outcome.tags)
                    except Exception as e:
                        outcome.error = f"db_write_failed: {e}"
                        # 事务已回滚，标签没进库；抽检 CSV 不能显示一份未落库的结果。
                        outcome.tags = []
                        failed.append(outcome)
                if i % 20 == 0 or i == len(futures):
                    print(f"[progress] {i}/{len(futures)} "
                          f"failed={len(failed)}", flush=True)

        for outcome in outcomes:
            if outcome.error and "failed" not in outcome.flags:
                outcome.flags = sorted([*outcome.flags, "failed"])

        rows: list[dict] = []
        for outcome in outcomes:
            rows.extend(build_review_rows(
                outcome.question, outcome.tags, outcome.flags))
        # 稳定排序：只按题号，保留 build_review_rows 的「置信度降序」标签顺序（spec §6.8）。
        rows.sort(key=lambda r: r["question_id"])
        REVIEW_DIR.mkdir(parents=True, exist_ok=True)
        write_csv(REVIEW_DIR / "review.csv", rows, REVIEW_FIELDS)
        sample = pick_review_sample(rows)
        write_csv(REVIEW_DIR / "review_sample.csv", sample,
                  REVIEW_FIELDS + ["pick_reason"])

        failures_path = REVIEW_DIR / "failures.jsonl"
        if failed:
            with failures_path.open("w", encoding="utf-8") as f:
                for outcome in failed:
                    f.write(json.dumps({
                        "question_id": outcome.question["id"],
                        "error": outcome.error,
                        "raw": outcome.raw,
                    }, ensure_ascii=False) + "\n")
        elif failures_path.exists():
            # 全绿重跑要清掉上一轮的失败清单，否则会被误读成本轮仍有失败。
            failures_path.unlink()

        tagged = sum(1 for o in outcomes if o.tags)
        tag_rows = sum(len(o.tags) for o in outcomes)
        low_conf = sum(1 for o in outcomes
                       if any(t.confidence < LOW_CONFIDENCE for t in o.tags))
        dropped = sum(o.dropped for o in outcomes)
        cat_counts: dict[str, int] = {}
        for outcome in outcomes:
            for tag in outcome.tags:
                cat_counts[tag.category] = cat_counts.get(tag.category, 0) + 1
        by_category = " ".join(
            f"{cat}={cat_counts[cat]}" for cat in sorted(cat_counts)) or "-"
        print(f"[done] total={len(outcomes)} tagged_questions={tagged} "
              f"tag_rows={tag_rows} empty={len(outcomes) - tagged} "
              f"low_confidence={low_conf} dropped={dropped} "
              f"failed={len(failed)}", flush=True)
        print(f"[by_category] {by_category}", flush=True)
        print(f"[csv] {REVIEW_DIR / 'review.csv'}", flush=True)
        print(f"[csv] {REVIEW_DIR / 'review_sample.csv'}", flush=True)
        if failed:
            failed_ids = ",".join(
                str(o.question["id"]) for o in sorted(
                    failed, key=lambda o: o.question["id"]))
            print(f"[failed_ids] {failed_ids}", flush=True)
            print(f"[fail] {len(failed)} 题失败，详情见 "
                  f"{failures_path}；重跑同一命令即可补齐",
                  flush=True)
            return 1
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
