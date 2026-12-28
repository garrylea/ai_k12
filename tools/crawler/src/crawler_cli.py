"""CLI 入口：按 --site 选择 adapter 并运行通用 Crawler。

zgkao 线在下载前解析学期：优先从页面/文件名识别，判不出时交互询问；
非交互场景判不出则跳过该文件并在结束时以退出码 2 报告。
"""

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

from adapters.smartedu import SmartEduAdapter
from adapters.zgkao import ZgkaoAdapter
from classifier import SemesterResolver
from core.checkpoint import Checkpoint
from core.crawler import Crawler
from core.fetcher import Fetcher
from core.storage import ImageStore, PdfStore
from core.validator import ImageValidator, PdfValidator


_ADAPTERS = {
    "zgkao": ZgkaoAdapter,
    "smartedu": SmartEduAdapter,
}

_ADAPTER_REQUIRED = {"zgkao": {"url"}, "smartedu": set()}
_ADAPTER_FILTERS = {
    "zgkao": {"years", "subjects", "districts", "grades"},
    "smartedu": {"subject", "level", "grade", "semester", "publisher",
                 "title_contain", "title_exclude"},
}

_UNRESOLVED_EXIT_CODE = 2


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="K12 试卷/教材爬虫")
    parser.add_argument("--site", required=True, choices=list(_ADAPTERS.keys()), help="站点适配器")
    parser.add_argument("--url", help="入口页 URL（zgkao 必填）")
    parser.add_argument("--output", default="./data", help="输出目录")
    parser.add_argument("--subject", help="学科过滤")
    parser.add_argument("--year", help="年份过滤（zgkao）")
    parser.add_argument("--district", help="区县过滤（zgkao）")
    parser.add_argument("--level", help="学段过滤（smartedu）")
    parser.add_argument("--grade", help="年级过滤（zgkao: 初一/初二/初三/高一/高二/高三；smartedu: 九年级）")
    parser.add_argument("--semester", help="册次过滤（smartedu）")
    parser.add_argument("--publisher", help="版本过滤（smartedu）")
    parser.add_argument("--title-contain", help="书名须含任一关键词，逗号分隔（smartedu，如排除五四学制时反向用）")
    parser.add_argument("--title-exclude", help="书名含任一关键词即排除，逗号分隔（smartedu，如 五•四学制,五四学制）")
    parser.add_argument("--latest-only", action="store_true", default=True, help="smartedu 同书只取最新")
    parser.add_argument("--no-latest-only", dest="latest_only", action="store_false")
    parser.add_argument("--force", action="store_true", help="强制重新下载")
    parser.add_argument("--dry-run", action="store_true", help="只检查不下载")
    parser.add_argument("--crawl-delay", type=float, default=None, help="礼貌延时（秒）")
    args = parser.parse_args(argv)
    _validate_args(parser, args)
    return args


def _validate_args(parser, args):
    required = _ADAPTER_REQUIRED[args.site]
    if "url" in required and not args.url:
        parser.error(f"--site {args.site} requires --url")

    supported = _ADAPTER_FILTERS[args.site]
    filter_map = {
        "year": args.year,
        "subject": args.subject,
        "district": args.district,
        "level": args.level,
        "grade": args.grade,
        "semester": args.semester,
        "publisher": args.publisher,
        "title_contain": args.title_contain,
        "title_exclude": args.title_exclude,
    }
    for key, value in filter_map.items():
        if value is not None and key not in supported and key + "s" not in supported:
            parser.error(f"--{key.replace('_', '-')} is not supported for site {args.site}")


def _build_filters(args):
    filters = {}
    for key in ["year", "subject", "district", "level", "grade", "semester", "publisher",
                "title_contain", "title_exclude"]:
        value = getattr(args, key, None)
        if value:
            # 分隔符统一成英文逗号：支持 , ， 空格 |，避免多个值被当成一个字符串导致全部过滤掉
            normalized = value
            for sep in ("，", "|", " ", "\t", "\n"):
                normalized = normalized.replace(sep, ",")
            parts = [p.strip() for p in normalized.split(",") if p.strip()]
            if parts:
                filters[key + "s"] = set(parts)
    return filters


def _stdin_prompt(label: str) -> str:
    return input(f"无法从页面判断学期：{label}，请填写学期 [上/下]：")


def _unique_keep_order(items):
    """去重但保持原顺序（同一份试卷的「试卷/答案」都判不出时 identity 会重复）。"""
    return list(dict.fromkeys(items))


def _print_summary(result, dry_run: bool = False) -> None:
    """分两行报账：条目和文件不是一种东西，混在一行会被拿去相减。

    条目 = 索引页/表格的行数；文件 = 真正落盘或已存在的 PDF 个数。
    一行可能换不来文件（正文没附件）、也可能换 2 个（试卷 + 答案），
    还会整项跳过（连详情页都不抓），所以条目数永远不等于「新下载 + 已存在」。
    """
    matched = result.items_total - result.items_filtered
    print(
        f"条目：总计 {result.items_total}（命中 {matched}，重复 {result.items_duplicate}，"
        f"整项已下 {result.items_skipped}，无文件 {result.items_without_file}）"
    )
    if dry_run:
        # dry-run 在 _download_pdf 里一进函数就返回，既不落盘也不查文件级断点，
        # 所以这个数只等于「页面上有几个 PDF 链接」，不能叫「新下载」。
        print(f"文件：将下载 {result.files_downloaded}（dry-run 不落盘、不查已下文件）")
        return
    print(
        f"文件：新下载 {result.files_downloaded}，已存在 {result.files_skipped}，"
        f"失败 {result.files_failed}，学期未定 {result.files_unresolved}"
    )


def main(argv=None) -> int:
    args = parse_args(argv)

    crawl_time = datetime.now(timezone.utc)
    output_path = Path(args.output)
    checkpoint = Checkpoint(output_path / ".checkpoint.json")
    checkpoint.load()

    crawl_delay = args.crawl_delay
    if crawl_delay is None:
        crawl_delay = 0.0 if args.site == "zgkao" else 0.5

    fetcher = Fetcher(crawl_delay=crawl_delay)
    filters = _build_filters(args)

    resolver = None
    if args.site == "zgkao":
        # 非 TTY（管道/CI）不询问：判不出就跳过，结束时报未决并以非零码退出
        prompt_fn = _stdin_prompt if sys.stdin.isatty() else None
        resolver = SemesterResolver(prompt_fn=prompt_fn)
        store = PdfStore(
            base_dir=str(output_path),
            entry_url=args.url,
            crawl_time=crawl_time,
            site_adapter="zgkao",
        )
        validator = PdfValidator()
        adapter = ZgkaoAdapter(
            fetcher=fetcher,
            entry_url=args.url,
            filters=filters,
            semester_resolver=resolver,
        )
    else:
        store = ImageStore(
            base_dir=str(output_path),
            entry_url="https://basic.smartedu.cn/tchMaterial",
            crawl_time=crawl_time,
            site_adapter="smartedu",
        )
        validator = ImageValidator()
        adapter = SmartEduAdapter(
            fetcher=fetcher,
            base_dir=str(output_path),
            latest_only=args.latest_only,
        )

    crawler = Crawler(
        adapter=adapter,
        fetcher=fetcher,
        store=store,
        checkpoint=checkpoint,
        validator=validator,
        force=args.force,
        dry_run=args.dry_run,
    )

    # 先报运行上下文：长任务里用户要能立刻确认「跑的是哪一页、写到哪、过滤是否生效」
    print(f"入口：{args.url or '（smartedu 内置入口）'}")
    print(f"输出目录：{output_path.resolve()}")
    if filters:
        printable = ", ".join(f"{k}={','.join(sorted(v))}" for k, v in filters.items())
        print(f"过滤条件：{printable}")
    if args.dry_run:
        print("模式：dry-run（不落盘）")

    result = crawler.run(filters)
    _print_summary(result, dry_run=args.dry_run)
    if result.files_downloaded == 0 and (result.items_skipped + result.files_skipped) > 0:
        print("提示：本次没有新文件，上面逐条列出了已存在文件的位置；要重新下载请加 --force。")

    if resolver and resolver.unresolved:
        unresolved = _unique_keep_order(resolver.unresolved)
        print(f"Unresolved: {len(unresolved)}（无法判断学期，已跳过）")
        for identity in unresolved:
            print(f"  - {identity}")
        return _UNRESOLVED_EXIT_CODE
    return 0


if __name__ == "__main__":
    sys.exit(main())
