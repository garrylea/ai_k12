"""answer_extract_cli：按学科提取试卷答案，产出 answer_importer 可消费的答案文档。

两段式回写（答案只提取不生成）：
    1) 本 CLI：试卷 md → 分学科策略提取 → 规范答案文档（Markdown）
    2) answer_importer_cli --doc <文档> --paper-id <id>：写回 questions.answer/explanation

用法（cd tools/data-refinery）：
    python src/answer_extract_cli.py --file "202507-海淀-模拟二-试卷"            # 生成到 output/answers/
    python src/answer_extract_cli.py --file "..." --dry-run                       # 只看统计不写文件
    python src/answer_extract_cli.py --file "..." --subject chinese --out /tmp/a.md

学科默认从路径首段识别（语文/数学/…），识别不了要显式 --subject；
各学科走 subject_strategies 里各自的策略，互不影响。
"""

import argparse
import json
import sys
from pathlib import Path

from answer_gap_arbiter import refine_answers_with_local_llm
from config import RefineryConfig
from page_markers import strip_page_markers
from paper_meta import parse_paper_meta
from qr_detect import strip_qr_images
from scope_filter import build_scope, match_keyword, match_scope
from subject_codes import subject_code_for_path
from subject_strategies import UnknownStrategyError, get_strategy

DEFAULT_ISSUES_FILE = "answer_issues.jsonl"


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="按学科提取试卷答案，输出 answer_importer 答案文档")
    p.add_argument("--file", required=True, help="试卷 md 的相对路径子串（须唯一命中）")
    p.add_argument("--out", help="输出文档路径（默认 output/answers/<卷名>.md）")
    p.add_argument("--subject", help="学科 code（默认按路径首段识别；语文 chinese）")
    p.add_argument("--stage", help="学段过滤（初中/小学/高中 或 junior/primary/senior）")
    p.add_argument("--term", help="学期过滤（上/下 或 first/second；教材路径也可写 上册/下册）")
    p.add_argument("--year", help="年份过滤（4 位，如 2025）")
    p.add_argument("--input-dir", help="md 输入根目录（默认 output/md）")
    p.add_argument("--output-dir", help="输出根目录（默认 output）")
    p.add_argument("--dry-run", action="store_true", help="只打印统计与预览，不写文件")
    p.add_argument("--no-llm", action="store_true",
                   help="规则抽不到答案时，不调用本地 LLM 兜底")
    p.add_argument("--question-numbers",
                   help="内部选项：目标试卷题号，逗号分隔；用于无题干的纯答案文件")
    return p.parse_args(argv)


def find_paper_md(md_dir: Path, keyword: str, scope=None) -> Path | None:
    """按关键词（分词、所有词命中）找唯一试卷 md；命中多个/0 个打印候选并返回 None。

    scope（scope_filter.Scope）非空时先按学科/学段/学期/年份过滤。
    """
    hits = [p for p in sorted(md_dir.rglob("*.md"))
            if match_keyword(p.relative_to(md_dir), keyword)]
    if scope is not None and scope.active:
        hits = [p for p in hits if match_scope(p.relative_to(md_dir), scope)]
    if len(hits) == 1:
        return hits[0]
    if not hits:
        print(f"错误：未找到匹配「{keyword}」的 md", file=sys.stderr)
        return None
    print(f"错误：「{keyword}」命中 {len(hits)} 个文件，请缩小范围：", file=sys.stderr)
    for h in hits:
        print(f"  {h.relative_to(md_dir)}", file=sys.stderr)
    return None


def paper_title(rel_md: Path, text: str) -> str:
    """优先用文件名元数据（与 exam_papers.title 同源），否则取首个标题行。"""
    meta = parse_paper_meta(str(rel_md.with_suffix(".jsonl")))
    if meta:
        return meta.title
    for line in text.splitlines():
        stripped = line.strip().lstrip("#").strip()
        if stripped:
            return stripped
    return rel_md.stem


def render_answer_doc(title: str, answers) -> str:
    """按 answer_doc.py 的格式渲染（空答案题不写，避免文档校验失败）。"""
    parts = [f"# 试卷：{title}", ""]
    for item in answers:
        answer = (item.answer or "").strip()
        if not answer:
            continue
        lines = [ln.lstrip("#").rstrip() for ln in answer.split("\n") if ln.strip()]
        parts.append(f"## {item.no}")
        parts.append("答案：" + lines[0])
        parts.extend(lines[1:])
        if (item.approach or "").strip():
            parts.append("思路：" + item.approach.strip().split("\n")[0])
            for ln in item.approach.strip().split("\n")[1:]:
                if ln.strip():
                    parts.append(ln.rstrip())
        if (item.explanation or "").strip():
            parts.append("解析：" + item.explanation.strip().split("\n")[0])
            for ln in item.explanation.strip().split("\n")[1:]:
                if ln.strip():
                    parts.append(ln.rstrip())
        parts.append("")
        parts.append("---")
        parts.append("")
    return "\n".join(parts).rstrip() + "\n"


def write_issues(path: Path, source: str, answers) -> int:
    rows: list[dict] = []
    for answer in answers:
        if answer.issue_details:
            rows.extend({
                "source": source,
                "question_no": answer.no,
                **detail,
            } for detail in answer.issue_details)
            continue
        rows.extend(
            {"source": source, "question_no": answer.no, "reason": reason}
            for reason in answer.issues
        )
    if not rows:
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    return len(rows)


def has_no_answer_assignments(answers) -> bool:
    """是否出现「答案区存在但 0 道题解析成功」的 sentinel。"""
    return any(
        detail.get("code") == "answer_region_no_assignments"
        for answer in answers
        for detail in answer.issue_details
    )


def parse_question_numbers(spec: str | None) -> list[int] | None:
    if spec is None:
        return None
    numbers: set[int] = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        number = int(part)
        if number <= 0:
            raise ValueError(f"题号必须为正整数：{number}")
        numbers.add(number)
    if not numbers:
        raise ValueError("题号清单为空")
    return sorted(numbers)


def main(argv=None) -> int:
    args = parse_args(argv)
    config = RefineryConfig.from_env(input_dir=None, output_dir=None)
    md_dir = Path(args.input_dir) if args.input_dir else config.output_dir / "md"
    out_root = Path(args.output_dir) if args.output_dir else config.output_dir

    md_path = find_paper_md(md_dir, args.file, build_scope(
        stage=args.stage, term=args.term, year=args.year))
    if md_path is None:
        return 2
    rel_md = md_path.relative_to(md_dir)

    # 路径首段不是已知学科目录时 subject_code_for_path 返回 ""（不给默认 math），
    # 由 get_strategy 报错并退出 —— 答案提取错学科比失败更危险。
    subject = args.subject or subject_code_for_path(rel_md, default="")
    try:
        strategy = get_strategy(subject)
    except UnknownStrategyError as e:
        # 报错必须带文件：一批 md 里认不出学科的往往只有几份，不给路径就没法定位
        # 该补哪条目录映射（重构前 detect_subject 的报错带路径，这里补回来）。
        print(f"错误：{rel_md}：{e}", file=sys.stderr)
        return 2

    text = md_path.read_text(encoding="utf-8")
    # 答案跨页时 MinerU 会把页脚当普通文本行；不洗会并进上一题答案。
    text, marker_hits = strip_page_markers(text)
    removed = [h for h in marker_hits if h.removed]
    manual = [h for h in marker_hits if not h.removed]
    if removed:
        print(f"[page-marker] {rel_md}: 删除 {len(removed)} 处页码/页眉标记", flush=True)
    if manual:
        print(f"[WARN] [page-marker] {rel_md}: 未处理 {len(manual)} 处"
              f"（表格/标签/围栏内）", flush=True)
    text = strip_qr_images(text, md_path.parent)
    try:
        question_numbers = parse_question_numbers(args.question_numbers)
    except ValueError as exc:
        print(f"错误：--question-numbers 非法：{exc}", file=sys.stderr)
        return 2
    if question_numbers is None:
        answers = strategy.extract_answers(text, md_path)
    else:
        extractor = getattr(strategy, "extract_answers_with_numbers", None)
        answers = (
            extractor(text, md_path, question_numbers)
            if callable(extractor)
            else strategy.extract_answers(text, md_path)
        )
    title = paper_title(rel_md, text)
    # 规则抽不到答案、但答案区确实存在时，让本地 LLM 做最后一次缺口抽取。
    # 只补空、证据必须来自原文；失败/非本地模型时原样返回。
    answers, _ = refine_answers_with_local_llm(
        answers, text,
        paper_title=title,
        cfg=config,
        allow_llm=not args.no_llm,
        label=str(rel_md),
    )

    with_answer = [a for a in answers if (a.answer or "").strip()]
    issue_count = sum(len(a.issues) for a in answers)
    print(f"学科：{subject}")
    print(f"提取：{len(answers)} 题，有答案 {len(with_answer)} 题，issues {issue_count} 条")
    for a in answers:
        for reason in a.issues:
            print(f"  [issue] {reason}")

    if question_numbers is not None and not with_answer:
        print("[ERROR] 纯答案文件没有解析出可写入答案，未写答案文档",
              file=sys.stderr)
        return 2
    if not with_answer and has_no_answer_assignments(answers):
        print("[ERROR] 答案区存在但未解析出任何答案，未写答案文档", file=sys.stderr)
        return 2

    doc = render_answer_doc(title, answers)
    if args.dry_run:
        print("\n--- dry-run 预览（前 30 行）---")
        print("\n".join(doc.splitlines()[:30]))
        return 0

    out_path = Path(args.out) if args.out else out_root / "answers" / f"{rel_md.stem}.md"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(doc, encoding="utf-8")
    written_issues = write_issues(out_root / DEFAULT_ISSUES_FILE, str(rel_md), answers)
    print(f"已写入：{out_path}")
    if written_issues:
        print(f"issues 已追加：{out_root / DEFAULT_ISSUES_FILE}（{written_issues} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
