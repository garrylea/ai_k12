"""答案缺口裁决：规则抽取仍有题没拿到答案时，让本地 LLM 做最后一次抽取。

触发条件很窄：**答案区存在，且该题答案为空**。已经抽到答案的题一律不碰
（不覆盖、不“纠正”），避免 LLM 把人工核过的结果改坏。

安全口径（每条都硬校验，不满足就丢弃、保留原缺口）：
- 只能填待补题号，不能新增题号、不能重复；
- 每个答案必须带 evidence；
- evidence 必须是答案区原文（去标签、压空白后）的连续片段；
- evidence 必须含本题号（防止随便抄一个 ``C`` 当证据）；
- answer 必须是 evidence 的子串；
- 选择题答案只能是 A–D（多选连写），其它题型原样抄写、长度受限。

LLM 不可用、超时、输出不合法时只告警，不阻塞主流程；缺口留给人工。
"""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from extract import _parse_json_object
from llm import create_llm_client
from question_splitter import is_answer_keyword

_REGION_MAX_CHARS = 16000
_STEM_MAX_CHARS = 120
_ANSWER_MAX_CHARS = 800
_MAX_TARGETS = 80

# 这些 issue 是“没抽到答案”的证据。LLM 补齐后要把对应条的详细记录摘掉，
# 否则 CLI 仍会打印缺失、answer_issues.jsonl 也会继续记录已解决的题。
_GAP_ISSUE_CODES = {
    "answer_missing",
    "table_incomplete",
    "answer_region_no_assignments",
}


@dataclass
class GapArbitrationResult:
    """一次缺口裁决的结果（resolved 只含通过全部校验的题）。"""

    resolved: dict[int, str] = field(default_factory=dict)
    issues: list[dict] = field(default_factory=list)
    targets: int = 0
    target_numbers: set[int] = field(default_factory=set)
    error: str | None = None


@dataclass
class GapRefineStats:
    """调用方的统计（打印 + 可选进度汇总）。"""

    targets: int = 0
    resolved: int = 0
    error: str | None = None
    skipped: str | None = None


def answer_region_text(text: str) -> str:
    """取答案区原文（与切题同一套入口判定）；没有答案区返回空串。"""
    lines = text.split("\n")
    for index, line in enumerate(lines):
        if is_answer_keyword(line):
            return "\n".join(lines[index:])
    return ""


def gap_targets(answers) -> list:
    """待补题：题号 > 0 且答案为空。"""
    return [
        item for item in answers
        if item.no > 0 and not (item.answer or "").strip()
    ]


def _plain(text: str) -> str:
    """去 HTML 标签、还原实体、压空白：用于证据/答案的字面校验。"""
    text = html.unescape(text or "")
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _has_number(text: str, number: int) -> bool:
    return re.search(rf"(?<!\d){number}(?!\d)", text) is not None


def build_request(answers, region_text: str, paper_title: str) -> dict:
    region = region_text[:_REGION_MAX_CHARS]
    questions = []
    for item in answers[:_MAX_TARGETS]:
        stem = _plain(getattr(item, "content", "") or "")
        questions.append({
            "question_no": item.no,
            "stem": stem[:_STEM_MAX_CHARS],
        })
    return {
        "paper_title": paper_title,
        "missing_questions": questions,
        "answer_region": region,
        "answer_region_truncated": len(region_text) > _REGION_MAX_CHARS,
    }


def _invalid(number: int | None, message: str, excerpt: str = "") -> dict:
    return {
        "code": "answer_llm_invalid",
        "severity": "warning",
        "message": message,
        "question_no": number,
        "excerpt": excerpt[:200],
    }


def validate_gap_payload(
    payload: dict, targets: list, region_text: str
) -> GapArbitrationResult:
    """逐条硬校验 LLM 输出；合格的单条接受，不合格的单条丢弃。"""
    target_numbers = {item.no for item in targets}
    plain_region = _plain(region_text)
    result = GapArbitrationResult(
        targets=len(target_numbers), target_numbers=target_numbers,
    )
    rows = payload.get("answers", []) if isinstance(payload, dict) else []
    seen: set[int] = set()

    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict):
            result.issues.append(_invalid(None, "LLM 返回了非对象条目"))
            continue
        try:
            number = int(row.get("question_no"))
        except (TypeError, ValueError):
            result.issues.append(_invalid(None, "LLM 返回的题号不是整数"))
            continue
        answer = str(row.get("answer") or "").strip()
        evidence = str(row.get("evidence") or "").strip()
        plain_evidence = _plain(evidence)
        plain_answer = _plain(answer)

        if number not in target_numbers:
            result.issues.append(_invalid(number, f"第 {number} 题不在待补题号内"))
            continue
        if number in seen:
            result.issues.append(_invalid(number, f"第 {number} 题重复返回"))
            continue
        if not plain_answer or not plain_evidence:
            result.issues.append(_invalid(number, f"第 {number} 题答案或证据为空"))
            continue
        if len(answer) > _ANSWER_MAX_CHARS:
            result.issues.append(_invalid(
                number, f"第 {number} 题答案过长（{len(answer)} 字）", evidence))
            continue
        if not _has_number(plain_evidence, number):
            result.issues.append(_invalid(
                number, f"第 {number} 题证据未包含本题号", evidence))
            continue
        if plain_evidence not in plain_region:
            result.issues.append(_invalid(
                number, f"第 {number} 题证据不是答案区原文", evidence))
            continue
        if plain_answer not in plain_evidence:
            result.issues.append(_invalid(
                number, f"第 {number} 题答案不是证据的子串", evidence))
            continue

        # 纯字母组合按选择题处理：压掉空格/逗号、转大写，只允许 A–D。
        if re.fullmatch(r"[A-Da-d\s,，、;；]{1,15}", answer):
            answer = re.sub(r"[\s,，、;；]+", "", answer).upper()
            if not re.fullmatch(r"[A-D]{1,4}", answer):
                result.issues.append(_invalid(
                    number, f"第 {number} 题选择答案不合法：{answer!r}", evidence))
                continue

        seen.add(number)
        result.resolved[number] = answer
        result.issues.append({
            "code": "answer_llm_resolved",
            "severity": "info",
            "message": f"第 {number} 题由本地 LLM 从答案区补齐（原文证据已校验）",
            "question_no": number,
            "excerpt": evidence[:200],
        })
    return result


def arbitrate_answer_gaps(
    llm, targets: list, region_text: str, paper_title: str = "",
) -> GapArbitrationResult:
    """调一次本地 LLM；任何异常都降级为“未解决”，绝不抛出。"""
    if not targets:
        return GapArbitrationResult()
    try:
        prompt = (
            Path(__file__).parent / "prompts" / "answer_gap_arbiter.txt"
        ).read_text(encoding="utf-8")
        request = build_request(targets, region_text, paper_title)
        response = llm.complete(prompt, json.dumps(request, ensure_ascii=False))
        payload = _parse_json_object(response.content or "")
        return validate_gap_payload(payload, targets, region_text)
    except Exception as exc:  # 网络/超时/JSON 解析：都只告警
        return GapArbitrationResult(
            targets=len(targets),
            error=f"本地 LLM 裁决不可用：{type(exc).__name__}: {exc}",
        )


def _drop_gap_details(item) -> None:
    """去掉已被 LLM 解决的“缺答案”记录，保留其它 issue。"""
    item.issue_details = [
        detail for detail in item.issue_details
        if detail.get("code") not in _GAP_ISSUE_CODES
    ]
    gap_messages = {
        f"第 {item.no} 题没有解析出答案",
        f"答案表声明第 {item.no} 题但未解析出答案",
    }
    item.issues = [
        message for message in item.issues
        if message not in gap_messages
    ]


def _drop_global_gap_issues(answers: list) -> None:
    """所有待补题都补齐后，整表/整区级的“没解析出答案”告警已失效。"""
    stale_messages = {
        "答案表没有解析出可写入答案",
        "答案区存在但未解析出任何答案",
    }
    for item in answers:
        item.issue_details = [
            detail for detail in item.issue_details
            if not (
                detail.get("code") in _GAP_ISSUE_CODES
                and detail.get("question_no") is None
            )
        ]
        item.issues = [
            message for message in item.issues
            if message not in stale_messages
        ]


def apply_gap_arbitration(answers: list, result: GapArbitrationResult) -> list:
    """把校验通过的答案填进空位；已有答案一个字都不动。"""
    if not result.resolved:
        return answers
    by_no = {item.no: item for item in answers}
    for number, answer in result.resolved.items():
        item = by_no.get(number)
        if item is None or (item.answer or "").strip():
            continue
        _drop_gap_details(item)
        item.answer = answer

    # 整块/整区级告警只有在“待补题全部补齐”时才摘；还有缺口就留着提示人工。
    if result.target_numbers and result.target_numbers <= set(result.resolved):
        _drop_global_gap_issues(answers)

    # 证明记录挂在谁身上都行：优先挂到该题，题目行不存在时挂到全局 no=0。
    for issue in result.issues:
        if issue.get("code") != "answer_llm_resolved":
            continue
        number = issue.get("question_no")
        item = by_no.get(number) or by_no.get(0)
        if item is None:
            continue
        # 只进 issue_details（写 answer_issues.jsonl 留痕），不进 issues：
        # issues 是给人看的“还有问题”清单，补齐成功不该继续以 issue 形式打印。
        item.issue_details.append(issue)

    # 零命中哨兵一旦有题被补齐就失效，必须摘掉，否则 answer_backfill 会
    # 继续把整卷判成“答案区零命中”而不回填。
    cleaned: list = []
    for item in answers:
        if item.no == 0:
            item.issue_details = [
                detail for detail in item.issue_details
                if detail.get("code") != "answer_region_no_assignments"
            ]
            item.issues = [
                message for message in item.issues
                if message != "答案区存在但未解析出任何答案"
            ]
            if not item.issue_details and not item.issues:
                continue
        cleaned.append(item)
    return cleaned


def refine_answers_with_local_llm(
    answers: list,
    text: str,
    *,
    paper_title: str,
    cfg,
    allow_llm: bool = True,
    label: str = "",
) -> tuple[list, GapRefineStats]:
    """对外入口：只在本地 provider 下运行；无缺口/无答案区时零开销。"""
    targets = gap_targets(answers)
    if not targets:
        return answers, GapRefineStats()
    region = answer_region_text(text)
    if not region:
        return answers, GapRefineStats(targets=len(targets), skipped="无答案区")
    if not allow_llm:
        return answers, GapRefineStats(targets=len(targets), skipped="已关闭")
    if (getattr(cfg, "llm_provider", "") or "").lower() != "local":
        return answers, GapRefineStats(targets=len(targets), skipped="非本地模型")

    try:
        llm = create_llm_client(
            provider="local",
            api_key=getattr(cfg, "llm_api_key", None) or "",
            model=getattr(cfg, "llm_model", ""),
            base_url=getattr(cfg, "llm_base_url", None),
            timeout=min(int(getattr(cfg, "llm_timeout", 120) or 120), 120),
            max_tokens=min(int(getattr(cfg, "llm_max_tokens", 4096) or 4096), 4096),
            max_retries=0,
            thinking=False,
        )
    except Exception as exc:  # SDK 初始化失败也不能拖垮答案回填
        stats = GapRefineStats(
            targets=len(targets),
            error=f"本地 LLM 客户端初始化失败：{type(exc).__name__}: {exc}",
        )
        print(f"[WARN] [answer-arbiter] {label}: {stats.error}", flush=True)
        return answers, stats
    result = arbitrate_answer_gaps(llm, targets, region, paper_title)
    stats = GapRefineStats(
        targets=len(targets),
        resolved=len(result.resolved),
        error=result.error,
    )
    if result.error:
        print(f"[WARN] [answer-arbiter] {label}: {result.error}", flush=True)
        return answers, stats
    refined = apply_gap_arbitration(answers, result)
    print(
        f"[answer-arbiter] {label}: 待补 {len(targets)} 题，"
        f"本地 LLM 补齐 {len(result.resolved)} 题",
        flush=True,
    )
    return refined, stats
