"""extract 子命令入口。

处理流程：image_scan → card_splitter → LLM card_labeler
- Python 程序拆分卡片（内容不动）
- LLM 仅标注（page_type / card_type / lesson_id / title）
"""

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

from card_labeler import CardLabeler
from card_splitter import split_page
from checkpoint import RefineryCheckpoint
from config import RefineryConfig
from image_scan import scan_page
from llm import create_llm_client
from page_chrome import compute_book_chrome, strip_chrome
from markdown_scanner import MarkdownScanner, MarkdownSource
from material_kind import (ANSWER as KIND_ANSWER, KIND_LABELS, PAPER as KIND_PAPER,
                           KindCache, MaterialKindUnknown,
                           resolve as resolve_kind)
from models import TextbookCard
from scope_filter import build_scope, describe, match_keyword, match_scope

import re


def is_front_matter(text: str, page_num: int) -> bool:
    """确定性预过滤：识别目录页、版权页、空页等前置内容，以及书尾非课程内容。

    在 LLM 标注之前调用，避免 gemma4 26B 误判。
    调用前应已 strip_chrome 剥掉运行页眉/水印页脚（page_chrome.py），
    否则「出版社」页眉/水印会误杀正文页（2026-09-01）。
    """
    lines = [l.strip() for l in text.splitlines() if l.strip()]

    # 1. 版权页
    if any(k in text for k in ["出版社", "仅供个人学习", "未经授权", "版权所有"]):
        return True

    # 2. 目录页：大量 "标题 数字" 行，或显式包含 "## 目录"
    if "## 目录" in text:
        return True
    toc_line_count = sum(
        1 for l in lines
        if re.search(r'[一二三四五六七八九十\d].+\s+\d{1,3}$', l)
    )
    if len(lines) > 0 and toc_line_count / len(lines) >= 0.3:
        return True

    # 3. 教材引言/前言页
    intro_headings = ["本册导引", "致同学", "编者的话", "出版说明", "序言"]
    if any(h in text for h in intro_headings):
        return True

    # 4. 空页或前置空白页（前 10 页内极短内容）
    if len(text.strip()) < 30 and page_num <= 10:
        return True

    # 5. 书尾/封底确定性特征（后记、封底 ISBN、词汇索引等，2026-09-01）
    if re.search(r'ISBN[\s ]*97[89][-\s\dXx]', text):
        return True
    if "绿色印刷产品" in text:
        return True
    if any(re.search(r'^#{1,3}\s*.*(后记|附录|词汇索引)', l) for l in lines):
        return True
    if "电话" in text and "邮箱" in text:  # 联系方式块（后记页的电话+邮箱）
        return True

    # 6. 纯组织说明页：综合与实践等活动的过程/评价说明（组建团队、展示交流等，
    #    无数学任务）；标记命中 >=3 判 front matter，正常内容页最多顺带提到 1-2 个
    org_markers = ["活动评价", "展示交流", "演示文稿", "组建合作团队",
                   "研究小组", "研究报告", "方案构思", "自我反思"]
    if sum(m in text for m in org_markers) >= 3:
        return True

    # 7. 剥离页眉后为空 → 版权尾页/空白页（不限页码；规则 4 只兜前 10 页）
    if not text.strip():
        return True

    return False


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="从 Markdown 提取教材卡片")
    parser.add_argument("--input-dir", help="Markdown 输入目录（默认 output/md）")
    parser.add_argument("--output-dir", help="输出根目录（JSONL 落 {该目录}/extracted/ 下；默认 output/extracted 所在的 output 根）")
    parser.add_argument("--source", choices=["all", "zgkao", "smartedu"], default="all")
    parser.add_argument("--file", help="关键词（空格等分隔符分词，所有词都命中相对路径；单卷/单书）")
    parser.add_argument("--file-exact", help=argparse.SUPPRESS)
    parser.add_argument("--pages", help="只提取指定页码，如 '1-6' 或 '1,3,5-8'")
    parser.add_argument("--book", help="只提取指定教材（同上分词匹配，如 '九年级 上册'）")
    parser.add_argument("--subject", help="学科过滤（中文名或 code，如 语文 / chinese），逗号分隔多个")
    parser.add_argument("--stage", help="学段过滤（初中/小学/高中 或 junior/primary/senior），逗号分隔多个")
    parser.add_argument("--term", help="学期过滤（上/下 或 first/second；教材也可写 上册/下册），逗号分隔多个")
    parser.add_argument("--year", help="年份过滤（4 位，仅试卷素材，如 2025），逗号分隔多个")
    parser.add_argument("--force", action="store_true", help="强制重新提取（忽略 checkpoint，但不删除已有输出）")
    parser.add_argument("--reconvert", action="store_true", help="清除 checkpoint + 删除已有 JSONL，重新提取匹配页")
    parser.add_argument("--toc", help="TOC JSON 路径，用于校验 lesson_id + 自动修正（单文件模式）")
    parser.add_argument("--toc-dir", help="TOC JSON 目录（如 output/toc）：按书自动匹配注入 labeler prompt + 逐书后置校验；优先于 --toc")
    parser.add_argument("--interval", type=float, default=0.0,
                        help="每次 LLM 调用后 sleep 秒数（默认 0）")
    parser.add_argument("--batch-size", type=int, default=0,
                        help="每处理 N 页（发生 LLM 调用的页）后进入批次间歇（默认 0=不分批）")
    parser.add_argument("--batch-sleep", type=float, default=0.0,
                        help="批次之间 sleep 秒数（默认 0）")
    parser.add_argument("--label-batch-size", type=int, default=1,
                        help="仅 questions（试卷）：每 N 题一批调 LLM。0=全部一次，1=每题一次（默认）")
    parser.add_argument("--self-built", action="store_true",
                        help="自建专题卷格式：## 试卷 + ## 参考答案 + 每题 "
                             "### 答案/思路/解析（解析写入 explanation）；需配合 --file/--file-exact 指定单卷")
    parser.add_argument("--dry-run", action="store_true", help="只打印将要处理的 Markdown")
    args = parser.parse_args(argv)
    if args.self_built and not (args.file or args.file_exact):
        parser.error("--self-built 需要 --file/--file-exact 指定单份自建卷")
    return args


def _load_prompt(kind: str) -> str:
    prompt_path = Path(__file__).with_suffix("").parent / "prompts" / f"{kind}.txt"
    return prompt_path.read_text(encoding="utf-8")


def normalize_fullwidth_parens(text: str) -> str:
    """全角括号统一为半角（OCR 原文同一页混用 （1）/(1)，题号括号展示不一致）。

    只替换 （）→()：1:1 字符替换，长度不变，image_scan 产出的
    position_in_text 偏移量仍有效；content_hash 的 NFKC 归一对两者等价，
    不影响 questions 去重。
    其余全角标点（。，；！？）不动——。无 NFKC 映射会改变 content_hash；
    。！？；是 card_splitter 的句末切分点，归一半角会破坏长段落切分。
    """
    return text.replace("（", "(").replace("）", ")")


def _match_source(source: MarkdownSource, filter_value: str) -> bool:
    if filter_value == "all":
        return True
    name = source.md_path.name
    if filter_value == "zgkao":
        return "试卷" in name or "答案" in name
    if filter_value == "smartedu":
        return "试卷" not in name and "答案" not in name
    return False


def _parse_pages(pages_spec: str) -> set[int]:
    """Parse page spec like '1-6' or '1,3,5-8' into a set of page numbers."""
    result: set[int] = set()
    for part in pages_spec.split(","):
        part = part.strip()
        if "-" in part:
            lo, hi = part.split("-", 1)
            result.update(range(int(lo.strip()), int(hi.strip()) + 1))
        else:
            result.add(int(part))
    return result


def _match_pages(md_name: str, page_nums: set[int]) -> bool:
    """Check if page_XXX.md matches any of the given page numbers."""
    import re
    m = re.search(r"page_(\d+)", md_name)
    if m:
        return int(m.group(1)) in page_nums
    return False


_PREVIEW_IMG_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_PREVIEW_WS_RE = re.compile(r"\s+")


def _preview_text(text: str, *, head: int, tail: int = 0) -> str:
    """预览用短文本：图片换成 ``[图片]``，按替换后的长度截断（首 head + 尾 tail）。

    ``[图片]`` 本身算 4 个字符，不按真实路径长度算。
    """
    s = _PREVIEW_IMG_RE.sub("[图片]", text or "")
    s = _PREVIEW_WS_RE.sub(" ", s).strip()
    if not s:
        return ""
    if tail > 0 and len(s) > head + tail + 1:
        return s[:head] + "…" + s[-tail:]
    if tail <= 0 and len(s) > head:
        return s[:head] + "…"
    return s


def _print_split_preview(source: MarkdownSource, *, detailed: bool,
                         self_built: bool = False,
                         assets_root: Path | None = None) -> None:
    """--dry-run：打印 md 切出的题目，供人工比对是否切错（不调 LLM）。

    每题打印「题号 / 选项数 / 答案首 24 字 / 材料有无 / 题干首 40 字+尾 10 字」；
    图片统一显示为 ``[图片]``。完整内容看 md 本身。
    """
    from question_extract import preview_split_questions

    try:
        questions, strategy = preview_split_questions(
            source, self_built=self_built, assets_root=assets_root,
        )
    except Exception as e:  # 预览失败不能影响 dry-run 的其余输出
        print(f"  [WARN] 切题预览失败：{type(e).__name__}: {e}", flush=True)
        return

    if not questions:
        print("  [split] 0 题（切题为空）", flush=True)
        return

    nums = [q.group_order for q in questions if q.group_order is not None]
    span = f"，题号 {min(nums)}-{max(nums)}" if nums else ""
    print(f"  [split] 共 {len(questions)} 题{span}", flush=True)
    if not detailed:
        print("  （逐题明细需 --file 指定单卷；整批 dry-run 只打印题数）", flush=True)
        return

    if not any((q.answer or "").strip() for q in questions) and not any(
        (q.approach or q.explanation or "").strip() for q in questions
    ):
        print("  [提示] 切题阶段没有对齐到答案：该卷可能靠第 6 步答案回填"
              "（配对答案 md / --answers）补，预览里统一显示「答：—」", flush=True)

    for q in questions:
        try:
            _, opts = strategy.split_options(q.content)
        except Exception:
            opts = []
        opts = opts or []
        answer = _preview_text(q.answer or "", head=24)
        if (q.approach or q.explanation or "").strip():
            solution_mark = "解析✓"
        elif (q.answer or "").strip():
            solution_mark = "解析—"
        else:
            solution_mark = "解析✗"
        material_mark = "材料✓" if (q.material_text or "").strip() else "材料✗"
        body = _preview_text(q.content or "", head=40, tail=10)
        if q.sub_no:
            no = f"{q.group_order}({q.sub_no})"
        else:
            no = f"{q.group_order:>3}" if q.group_order is not None else "  ?"
        score = f"{q.score}分" if q.score else ""
        print(f"    {no}  {score:<4}选{len(opts)}  答：{answer or '—'}  "
              f"{solution_mark}  {material_mark}  │ {body}", flush=True)

    answer_count = sum(1 for q in questions if (q.answer or "").strip())
    solution_count = sum(
        1 for q in questions if (q.approach or q.explanation or "").strip()
    )
    empty_count = sum(
        1
        for q in questions
        if not (q.answer or "").strip()
        and not (q.approach or q.explanation or "").strip()
    )
    print(
        f"  [答案] 有答案 {answer_count} 题，有解析 {solution_count} 题，"
        f"两者都无 {empty_count} 题",
        flush=True,
    )


def _last_lesson_id(jsonl_path: Path) -> str | None:
    """读 jsonl 中最后一条非空 lesson_id，用于断点续传时回填 per-book 状态。

    续跑时已抽页会被 skip，若不回填状态，其后续页的续页 card 会丢上下文。
    """
    if not jsonl_path.exists():
        return None
    last = None
    for line in jsonl_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if obj.get("lesson_id"):
            last = obj["lesson_id"]
    return last


def _levenshtein(a: str, b: str) -> int:
    """计算两个字符串的编辑距离（Levenshtein distance）。"""
    if len(a) < len(b):
        return _levenshtein(b, a)
    if len(b) == 0:
        return len(a)
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(
                prev[j] + 1,
                cur[-1] + 1,
                prev[j - 1] + (0 if ca == cb else 1),
            ))
        prev = cur
    return prev[-1]


def _flatten_toc_labels(toc: dict) -> list[str]:
    """从 TOC JSON 提取所有合法的 lesson_id 标签（扁平列表）。"""
    labels: list[str] = []
    for ch in toc.get("chapters", []):
        if ch.get("label"):
            labels.append(ch["label"])
        for sec in ch.get("sections", []):
            if sec.get("label"):
                labels.append(sec["label"])
            for sub in sec.get("subsections", []):
                if sub.get("label"):
                    labels.append(sub["label"])
        for supp in ch.get("supplements", []):
            if supp.get("label"):
                labels.append(supp["label"])
    return labels


def validate_and_correct(cards_by_file: dict, toc: dict, output_dir: Path) -> dict:
    """校验 card 的 lesson_id 与 TOC 的一致性，自动修正编辑距离 ≤2 的不匹配。

    Args:
        cards_by_file: {file_key: [card_dict, ...]}
        toc: parsed TOC JSON
        output_dir: directory for diff_report.json

    Returns:
        dict: diff_report with matched/corrected/unmatched/missing_from_cards/summary
    """
    toc_labels = _flatten_toc_labels(toc)
    diff_report = {
        "book": toc.get("book", ""),
        "matched": 0,
        "corrected": [],
        "unmatched": [],
        "missing_from_cards": list(toc_labels),
        "summary": "",
    }
    all_card_labels: set[str] = set()

    for file_key, cards in cards_by_file.items():
        for card in cards:
            lid = card.get("lesson_id")
            if not lid:
                continue
            all_card_labels.add(lid)

            if lid in toc_labels:
                diff_report["matched"] += 1
                if lid in diff_report["missing_from_cards"]:
                    diff_report["missing_from_cards"].remove(lid)
                continue

            # Fuzzy match: Levenshtein distance ≤ 2
            if not toc_labels:
                diff_report["unmatched"].append(lid)
                continue
            best = min(toc_labels, key=lambda t: _levenshtein(lid, t))
            dist = _levenshtein(lid, best)
            if dist <= 2:
                card["lesson_id"] = best
                diff_report["corrected"].append({
                    "original": lid, "corrected": best, "distance": dist,
                })
                if best in diff_report["missing_from_cards"]:
                    diff_report["missing_from_cards"].remove(best)
            else:
                diff_report["unmatched"].append(lid)

    diff_report["summary"] = (
        f"{diff_report['matched']} matched, "
        f"{len(diff_report['corrected'])} auto-corrected, "
        f"{len(diff_report['unmatched'])} unmatched, "
        f"{len(diff_report['missing_from_cards'])} missing (TOC has but cards don't)"
    )
    return diff_report


def _load_toc_cache(toc_dir: Path) -> dict[str, dict]:
    """扫描 TOC 目录，构建 book_key -> toc dict 缓存。

    book_key 为 TOC 文件相对 toc_dir 的路径（去 .json 后缀，posix 分隔），
    与 md 目录的书目录相对路径一致（toc_parse_cli 的输出命名规则）。
    跳过 toc_merge 的 sidecar（.merged.json / .merge_report.json）。
    """
    cache: dict[str, dict] = {}
    if not toc_dir.exists():
        print(f"[WARN] TOC 目录不存在: {toc_dir}", flush=True)
        return cache
    for p in sorted(toc_dir.rglob("*.json")):
        if p.name.endswith(".merged.json") or p.name.endswith(".merge_report.json"):
            continue
        key = p.relative_to(toc_dir).with_suffix("").as_posix()
        try:
            cache[key] = json.loads(p.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError) as e:
            print(f"[WARN] 跳过无效 TOC 文件 {p}: {e}", flush=True)
    return cache


def _log_labeling_error(log_path: Path, file_key: str, attempt: str,
                        labeler, invalid: list | None = None,
                        error: str | None = None) -> None:
    """结构化记录标注失败（JSONL 追加），供事后分析原因。

    记录：时间 / 页 / 尝试阶段 / 模型 / 非法 card_type 原始值 / 异常 / LLM 原始输出。
    """
    rec = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "file": file_key,
        "attempt": attempt,
        "model": getattr(labeler, "model_name", str(labeler)),
        "invalid_card_types": [{"index": i, "value": v} for i, v in (invalid or [])],
        "error": error,
        "raw_response": getattr(labeler, "last_raw_content", None),
    }
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def _label_with_escalation(labeler, fallback_labeler,
                           cards_text: list[str], *, page_number: str,
                           prev_lesson_id: str | None, toc_labels: list[str] | None,
                           file_key: str, err_log_path: Path):
    """标注一页，card_type 非法时分级重试：主模型 → 主模型重试 → 兜底模型。

    每次失败（含网络/JSON 异常）都把详情记录到 err_log_path。

    Returns:
        (result, status)
        - status: "ok" | "retry_ok" | "fallback_ok" | "exhausted" | "error"
        - exhausted：所有尝试都返回非法 card_type；result 为最后一次结果
          （非法值已归一为 concept，可由调用方决定是否沿用）
        - error：所有尝试都抛异常；result=None，调用方走默认标注兜底
    """
    attempts = [("primary", labeler), ("primary-retry", labeler)]
    if fallback_labeler is not None:
        attempts.append(("fallback", fallback_labeler))

    status_map = {"primary": "ok", "primary-retry": "retry_ok", "fallback": "fallback_ok"}
    result = None
    for attempt, lab in attempts:
        try:
            res = lab.label(cards_text, page_number=page_number,
                            prev_lesson_id=prev_lesson_id, toc_labels=toc_labels)
        except Exception as e:
            _log_labeling_error(err_log_path, file_key, attempt, lab, error=str(e))
            continue
        if not res.invalid_card_types:
            return res, status_map[attempt]
        _log_labeling_error(err_log_path, file_key, attempt, lab, invalid=res.invalid_card_types)
        result = res
    return (result, "exhausted") if result is not None else (None, "error")


def _ask_continue_on_exhausted(file_key: str, invalid: list, log_path: Path,
                               input_fn=input) -> str:
    """分级重试全部失败后的处置：交互模式暂停询问，非交互模式页面计失败。

    Returns:
        "continue"（交互，用户选继续：本页用归一化标签）
        "stop"（交互，用户选停止：中断管线排查原因）
        "fail"（非交互无 TTY：页面计失败，下轮重试）
    """
    desc = ", ".join(f"卡#{i + 1}={v!r}" for i, v in invalid)
    print(f"[ERROR] {file_key}: card_type 超出允许范围（{desc}），"
          f"主模型重试 + 兜底模型均失败", flush=True)
    print(f"  详情与 LLM 原始输出已记录: {log_path}", flush=True)
    if not sys.stdin.isatty():
        return "fail"
    while True:
        raw = str(input_fn("继续吗? [c/回车=本页用归一化标签继续 / s=停止管线先排查原因]: ")).strip().lower()
        if raw in ("", "c"):
            return "continue"
        if raw == "s":
            return "stop"
        print("  请输入 c 或 s")


def main(argv=None):
    args = parse_args(argv)
    config = RefineryConfig.from_env(
        input_dir=None, output_dir=args.output_dir or None,
    )
    md_dir = Path(args.input_dir) if args.input_dir else config.output_dir / "md"
    extracted_dir = config.output_dir / "extracted"

    # --toc-dir：按书匹配的 TOC 缓存（注入 labeler + 逐书后置校验）
    toc_cache: dict[str, dict] = {}
    if args.toc_dir:
        toc_cache = _load_toc_cache(Path(args.toc_dir))

    scanner = MarkdownScanner(md_dir)
    checkpoint = RefineryCheckpoint(config.output_dir / ".checkpoint.json")
    checkpoint.load()
    # 素材类型判定结果缓存：同一份素材只判一次、只问一次用户
    kind_cache = KindCache(config.output_dir / ".material_kinds.json")

    llm = create_llm_client(
        provider=config.llm_provider,
        api_key=config.llm_api_key or "",
        auth_token=config.llm_auth_token,
        model=config.llm_model,
        base_url=config.llm_base_url,
        timeout=config.llm_timeout,
        max_tokens=config.llm_max_tokens,
        max_retries=config.llm_max_retries,
        thinking=config.llm_thinking,
        enable_cache=config.llm_enable_cache,
    )
    prompt = _load_prompt("textbook_cards")
    labeler = CardLabeler(llm=llm, prompt_template=prompt)

    # 兜底模型：card_type 非法且主模型重试仍失败时再升级一次（LLM_FALLBACK_* 配置）
    fallback_labeler = None
    # questions（试卷）路径的双模型确认也用它（raw LLMClient）
    fb_llm_client = None
    if config.llm_fallback_provider:
        try:
            fb_llm = create_llm_client(
                provider=config.llm_fallback_provider,
                api_key=config.llm_fallback_api_key or "",
                model=config.llm_fallback_model,
                base_url=config.llm_fallback_base_url,
                timeout=config.llm_timeout,
                max_tokens=config.llm_max_tokens,
                max_retries=config.llm_max_retries,
            )
            fb_llm_client = fb_llm
            fallback_labeler = CardLabeler(llm=fb_llm, prompt_template=prompt)
            print(f"[fallback] 标注兜底模型就绪: "
                  f"{config.llm_fallback_provider} / {config.llm_fallback_model}", flush=True)
        except Exception as e:
            print(f"[WARN] 兜底模型初始化失败（{e}），仅主模型重试", flush=True)

    # 标注失败记录（结构化 JSONL，供分析偶发幻觉的原因）
    err_log_path = config.output_dir / "labeling_errors.jsonl"

    sources = [s for s in scanner.scan() if _match_source(s, args.source)]
    if args.self_built:
        # 自建卷目录不在「学科/学段/学期/年份」下，维度过滤必然失配；只按文件定位。
        scope = build_scope(file=args.file, file_exact=args.file_exact)
    else:
        scope = build_scope(
            subject=args.subject, stage=args.stage, term=args.term, year=args.year,
            file=args.file, file_exact=args.file_exact,
        )
    if scope.active:
        sources = [s for s in sources if match_scope(s.rel_path / s.md_path.name, scope)]
        print(f"[scope] {describe(scope)} -> {len(sources)} 个文件", flush=True)
    if args.pages:
        page_nums = _parse_pages(args.pages)
        sources = [s for s in sources if _match_pages(s.md_path.name, page_nums)]
    if args.book:
        sources = [s for s in sources if match_keyword(s.rel_path, args.book)]
    if not sources:
        print("[提示] 没有匹配到 md：若素材只有 PDF，需先转换出 md —— "
              "`python3 src/import_cli.py --file <卷名> --preview` "
              "会一步完成转换并打印切题结果（不调 LLM、不入库）", flush=True)
        return
    if args.self_built and len(sources) != 1:
        print(f"[ERROR] --self-built 只支持单份自建卷，当前命中 {len(sources)} 份；"
              f"请用更精确的 --file", flush=True)
        return 2
    if args.dry_run:
        detailed = len(sources) == 1  # 只对单卷打印逐题明细，避免整学科刷屏
        # 切题预览要跑一次 split（不调 LLM，但整学科上百卷会明显变慢），
        # 只在小范围时开；范围大就只报文件清单。
        preview_enabled = len(sources) <= 3
        if not preview_enabled and sources:
            print(f"[split] 范围较大（{len(sources)} 份），跳过切题预览；"
                  f"用 --file 指定单卷可看逐题明细", flush=True)
        for s in sources:
            key = str(s.rel_path / s.md_path.name)
            if args.self_built:
                kind = KIND_PAPER
                label = KIND_LABELS[kind]
            else:
                try:
                    kind = resolve_kind(key, s.md_path.name, s.md_path, kind_cache,
                                        allow_ask=False)
                    label = KIND_LABELS[kind]
                except MaterialKindUnknown:
                    kind = None
                    label = "类型未知（正式执行时会问你）"
            print(f"[dry-run] {s.rel_path / s.md_path.name} ({label})", flush=True)
            if kind == KIND_PAPER and preview_enabled:
                _print_split_preview(s, detailed=detailed,
                                     self_built=args.self_built,
                                     assets_root=config.output_dir / "assets")
        return

    # --reconvert：清理匹配页的 checkpoint + 删除已有 JSONL
    if args.reconvert:
        cleared = 0
        for source in sources:
            rel_file = source.rel_path / source.md_path.name
            file_key = str(rel_file)
            if checkpoint.is_extracted(file_key):
                checkpoint.unmark_extracted(file_key)
            out_file = extracted_dir / rel_file.with_suffix(".jsonl")
            if out_file.exists():
                out_file.unlink()
                print(f"[reconvert] deleted {out_file}", flush=True)
            cleared += 1
        print(f"[reconvert] cleared checkpoint for {cleared} source(s)", flush=True)

    # Per-book state: 跨页 lesson_id 继承
    book_lesson: dict[str, str | None] = {}
    # Per-book chrome: 运行页眉/水印页脚集合（书目录级频率统计，lazy 计算）
    chrome_cache: dict[str, set[str]] = {}

    total_processed = len(sources)
    extracted = 0
    skipped = 0
    failed = 0
    llm_calls = 0  # 仅统计真正发生 LLM 调用的页，用于节流

    for idx, source in enumerate(sources, 1):
        rel_file = source.rel_path / source.md_path.name
        file_key = str(rel_file)
        book_key = str(source.rel_path)

        if not args.force and not args.reconvert and checkpoint.is_extracted(file_key):
            skipped += 1
            # 断点续传：从已抽页 jsonl 回填 per-book 状态，保证后续续页能继承
            if source.kind == "cards":
                last = _last_lesson_id(extracted_dir / rel_file.with_suffix(".jsonl"))
                if last is not None:
                    book_lesson[book_key] = last
            print(f"[skip] ({idx}/{total_processed}) {file_key}", flush=True)
            continue

        # 试卷题（questions）与教材卡（cards）分流：
        # 名称 → 卷面首屏 → 目录结构（同目录有 page_*.md 即教材）→ 都没有就问用户。
        # 判不出时绝不默认当教材：2026-11-03 两份手工丢进来的卷子就是这样静默降级的。
        # --self-built 是用户显式声明，不再猜类型。
        if args.self_built:
            material_kind = KIND_PAPER
        else:
            try:
                material_kind = resolve_kind(
                    file_key, source.md_path.name, source.md_path, kind_cache,
                )
            except MaterialKindUnknown:
                print(f"[ERROR] ({idx}/{total_processed}) {file_key}：无法判断素材类型"
                      f"（文件名、卷面、目录结构都没有试卷/答案/教材特征）", flush=True)
                print(f"        交互终端下重跑会问你；也可以直接写 "
                      f"{kind_cache.path}：{{\"{file_key}\": \"paper|answer|textbook\"}}", flush=True)
                failed += 1
                continue

        if material_kind == KIND_PAPER:
            from question_extract import extract_questions_file
            try:
                count = extract_questions_file(
                    source, config, llm, fb_llm_client,
                    extracted_dir, args.label_batch_size,
                    self_built=args.self_built,
                )
            except Exception as e:
                print(f"[ERROR] ({idx}/{total_processed}) {file_key}: {e}", flush=True)
                failed += 1
                continue
            checkpoint.mark_extracted(file_key)
            print(f"[ok] ({idx}/{total_processed}) {file_key} -> {count} items (questions)", flush=True)
            extracted += 1
            continue

        # 答案文件不单独切：答案内容由配对试卷的 maybe_merge_answer_md 吸收
        # （合并纯答案/选择有答案版），避免重复入库
        if material_kind == KIND_ANSWER:
            checkpoint.mark_extracted(file_key)
            print(f"[skip] ({idx}/{total_processed}) {file_key} (答案文件，由配对试卷吸收)", flush=True)
            skipped += 1
            continue

        try:
            # ⓪ 页眉/页脚剥离（书目录级频率统计；--pages/--book 过滤不影响统计）
            if book_key not in chrome_cache:
                chrome_cache[book_key] = compute_book_chrome(source.md_path.parent)
            chrome = chrome_cache[book_key]

            # ① 前置页预过滤（确定性规则，避免 LLM 误判）
            text = strip_chrome(source.md_path.read_text(encoding="utf-8"), chrome)
            _m = re.search(r"page_(\d+)", source.md_path.name)
            page_num = int(_m.group(1)) if _m else 0
            if is_front_matter(text, page_num):
                checkpoint.mark_extracted(file_key)
                print(f"[ok] ({idx}/{total_processed}) {file_key} -> 0 items (front matter)", flush=True)
                extracted += 1
                continue

            # ② image_scan：获取图片尺寸 + 折算字数（小图标自动舍弃，text 已清洗）
            images, text = scan_page(source.md_path)
            # scan_page 会重读文件，剥一次保证页眉不进卡片内容
            text = strip_chrome(text, chrome)

            # ②.5 全角括号统一半角（在 split_page 前，下游 splitter/labeler/
            # publish/db_loader 全部吃到统一文本；长度不变，图片偏移仍有效）
            text = normalize_fullwidth_parens(text)

            # ③ card_splitter：拆分卡片
            cards = split_page(source.md_path, text, images)

            if not cards:
                # 空页，跳过
                checkpoint.mark_extracted(file_key)
                print(f"[ok] ({idx}/{total_processed}) {file_key} -> 0 items (empty)", flush=True)
                extracted += 1
                continue

            # ③ card_labeler：LLM 标注
            page_num = cards[0].textbook_page.replace("P", "") if cards else ""
            prev = book_lesson.get(book_key)

            # 节流：在调用前（跳过首次）按批次/间隔 sleep
            if llm_calls > 0:
                if args.batch_size > 0 and llm_calls % args.batch_size == 0:
                    if args.batch_sleep > 0:
                        print(f"[throttle] batch of {args.batch_size} done, sleeping {args.batch_sleep}s", flush=True)
                        time.sleep(args.batch_sleep)
                elif args.interval > 0:
                    time.sleep(args.interval)
            llm_calls += 1

            cards_text = [c.content for c in cards]
            toc_labels = (_flatten_toc_labels(toc_cache[book_key])
                          if book_key in toc_cache else None)
            result, status = _label_with_escalation(
                labeler, fallback_labeler, cards_text,
                page_number=f"P{page_num}", prev_lesson_id=prev,
                toc_labels=toc_labels, file_key=file_key,
                err_log_path=err_log_path)

            if result is None:
                # 所有尝试均异常（网络/JSON 等）：默认标注兜底（与旧版行为一致）
                print(f"[WARN] ({idx}/{total_processed}) {file_key}: "
                      f"LLM label failed (all attempts), using defaults", flush=True)
                from card_labeler import LabelResult, PageLabelResult
                result = PageLabelResult(
                    page_type="front_matter",
                    labels=[LabelResult(
                        page_type="front_matter", card_type="concept",
                        lesson_id=prev, title=None,
                        textbook_page=f"P{page_num}",
                    ) for _ in cards],
                )
            elif status == "exhausted":
                # 主模型 + 重试 + 兜底模型均返回非法 card_type：报错并交由用户/环境决定
                action = _ask_continue_on_exhausted(
                    file_key, result.invalid_card_types, err_log_path)
                if action == "stop":
                    print(f"[中断] 用户选择停止。失败详情见 {err_log_path}", flush=True)
                    raise SystemExit(1)
                if action == "fail":
                    # 非交互：页面计失败（不写 jsonl / 不记 checkpoint，下轮重试）
                    print(f"[ERROR] ({idx}/{total_processed}) {file_key}: "
                          f"重试穷尽，本页计为失败", flush=True)
                    failed += 1
                    continue
                print(f"[WARN] ({idx}/{total_processed}) {file_key}: "
                      f"重试穷尽，用户选择以归一化标签继续本页", flush=True)
            elif status != "ok":
                print(f"[WARN] ({idx}/{total_processed}) {file_key}: "
                      f"card_type 超范围，{status} 后成功", flush=True)

            # 前置内容跳过
            if result.page_type == "front_matter":
                checkpoint.mark_extracted(file_key)
                print(f"[ok] ({idx}/{total_processed}) {file_key} -> 0 items (front matter)", flush=True)
                extracted += 1
                continue

            # ④ 组装 TextbookCard
            items = []
            for card, label in zip(cards, result.labels):
                # lesson_id 继承逻辑
                lesson_id = label.lesson_id
                if lesson_id:
                    book_lesson[book_key] = lesson_id
                else:
                    lesson_id = book_lesson.get(book_key)

                # title 去重：若 content 首行是 `#/## {title}`，从 content 剥离，
                # 标题由前端用 title 字段渲染 H2，避免出现两次。
                content = card.content
                title = label.title
                if title:
                    for marker in ("## ", "# "):
                        if content.startswith(f"{marker}{title}"):
                            content = content[len(f"{marker}{title}"):].lstrip("\n")
                            break

                # practice 卡：把 groups 放进 content_metadata，
                # 后续 publish 追加 images，db_loader 做子串校验并落库。
                content_metadata = None
                if label.card_type == "practice":
                    if label.groups is not None:
                        content_metadata = {"groups": label.groups}

                items.append(TextbookCard(
                    lesson_id=lesson_id,
                    sort_order=card.sort_order,
                    card_type=label.card_type,
                    title=title,
                    content=content,
                    content_metadata=content_metadata,
                    knowledge_point_ids=[],
                    textbook_page=label.textbook_page or card.textbook_page,
                ))

            # ⑤ 写入 JSONL
            if items:
                out_file = extracted_dir / rel_file.with_suffix(".jsonl")
                out_file.parent.mkdir(parents=True, exist_ok=True)
                with out_file.open("w", encoding="utf-8") as f:
                    for item in items:
                        f.write(json.dumps(item.model_dump(mode="json"), ensure_ascii=False) + "\n")
                print(f"[ok] ({idx}/{total_processed}) {file_key} -> {len(items)} items", flush=True)
            else:
                print(f"[ok] ({idx}/{total_processed}) {file_key} -> 0 items", flush=True)

            checkpoint.mark_extracted(file_key)
            extracted += 1
        except Exception as e:
            print(f"[ERROR] ({idx}/{total_processed}) {file_key}: {e}", flush=True)
            failed += 1

    # --toc-dir：逐书后置校验（模糊修正写回 jsonl；不写 diff_report，
    # 由 toc_merge 的 merge_report 取代；修正发生时清 publish checkpoint 让下轮重发）
    if toc_cache:
        book_keys: list[str] = []
        for source in sources:
            if source.kind == "cards":
                bk = str(source.rel_path)
                if bk in toc_cache and bk not in book_keys:
                    book_keys.append(bk)
        for bk in book_keys:
            cards_by_file: dict[str, list] = {}
            for source in sources:
                if str(source.rel_path) != bk:
                    continue
                rel_file = source.rel_path / source.md_path.name
                out_file = extracted_dir / rel_file.with_suffix(".jsonl")
                if out_file.exists():
                    items = [json.loads(l) for l in
                             out_file.read_text(encoding="utf-8").splitlines() if l.strip()]
                    if items:
                        cards_by_file[str(rel_file)] = items
            if not cards_by_file:
                continue
            report = validate_and_correct(cards_by_file, toc_cache[bk], extracted_dir)
            if report["corrected"]:
                for file_key, cards in cards_by_file.items():
                    out_file = extracted_dir / file_key.replace(".md", ".jsonl")
                    with out_file.open("w", encoding="utf-8") as f:
                        for item in cards:
                            f.write(json.dumps(item, ensure_ascii=False) + "\n")
                    # jsonl 已改写：若已 publish 过需清除标记，下轮 publish 重发
                    if checkpoint.is_published(file_key):
                        checkpoint.unmark_published(file_key)
            print(f"[toc-dir] {bk}: {report['summary']}", flush=True)

    # --toc：校验 + 自动修正（在所有 JSONL 写入完成后；--toc-dir 优先，两者都给时忽略本参数）
    if args.toc and not args.toc_dir:
        toc_path = Path(args.toc)
        if toc_path.exists():
            toc = json.loads(toc_path.read_text(encoding="utf-8"))
            # 收集所有已写入的 cards
            cards_by_file = {}
            for source in sources:
                rel_file = source.rel_path / source.md_path.name
                out_file = extracted_dir / rel_file.with_suffix(".jsonl")
                if out_file.exists():
                    items = [json.loads(l) for l in out_file.read_text(encoding="utf-8").splitlines() if l.strip()]
                    if items:
                        cards_by_file[str(rel_file)] = items
            report = validate_and_correct(cards_by_file, toc, extracted_dir)
            # 写回修正后的 cards
            for file_key, cards in cards_by_file.items():
                out_file = extracted_dir / file_key.replace(".md", ".jsonl")
                with out_file.open("w", encoding="utf-8") as f:
                    for item in cards:
                        f.write(json.dumps(item, ensure_ascii=False) + "\n")
            # 输出 diff report
            report_path = extracted_dir / "diff_report.json"
            report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"[toc] diff report: {report['summary']}", flush=True)
        else:
            print(f"[WARN] TOC file not found: {args.toc}", flush=True)

    print(f"Extracted: {extracted}, Skipped: {skipped}, Failed: {failed}", flush=True)


if __name__ == "__main__":
    main()
