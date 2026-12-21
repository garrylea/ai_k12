"""教材下载的用户友好入口（两种模式）。

设计：用户只知道「北京 / 七年级 / 语文 / 上册」，不该关心 smartedu 内部的
publisher 是「统编版」还是「人教版」、学制是六三还是五四。本脚本负责把用户语言
翻译成底层 crawler_cli 的参数，最后仍调用 crawler_cli.main(argv)——底层函数不变。

两种模式：
  * 不带任何用户参数   → 交互模式，逐项问地区/学科/年级/学期
  * 带任意用户参数     → 命令模式；**未给的参数视为「不限」**，不是报错：
      - 不给 --semester → 上册 + 下册都下
      - 不给 --grade    → 该学科该地区的所有年级都下
      - 不给 --subject  → 该地区所有学科都下
      - 不给 --area     → 不按地区/学制筛选

无论哪种模式，正式下载前都会先列出命中的课本清单并请用户确认；确认后才会调
crawler_cli.main()。--dry-run 只列清单不下载；非交互环境用 --yes 跳过确认。

底层zgkao下载试卷的用法完全不受影响：仍走原 crawler_cli.py。

用法见 ../README.md「教材下载（用户友好入口）」一节。
"""

from __future__ import annotations

import argparse
import sys

import crawler_cli


# 地区 → 各学科默认版本 + 学制。smartedu 的 tag 里没有「地区/学制」维度，
# 学制只写在书名里（「五•四学制」），所以这张表是本脚本唯一的业务知识来源。
# 新增地区/学科时只改这里，不动底层。
REGION_RULES: dict[str, dict] = {
    "北京": {
        "system": "六三",
        "publisher": {
            "语文": "统编版", "数学": "人教版", "英语": "人教版",
            "道德与法治": "统编版", "历史": "统编版",
            "物理": "人教版", "化学": "人教版", "生物": "人教版",
        },
    },
    "上海": {
        "system": "五四",
        "publisher": {
            "语文": "统编版", "数学": "沪教版", "英语": "沪教版",
            "道德与法治": "统编版", "历史": "统编版",
            "物理": "沪科教版", "化学": "沪科教版", "生物": "沪教版",
        },
    },
}

# 未列入的地区按全国通用口径处理。
DEFAULT_RULE = {
    "system": "六三",
    "publisher": {
        "语文": "统编版", "数学": "人教版", "英语": "人教版",
        "道德与法治": "统编版", "历史": "统编版",
        "物理": "人教版", "化学": "人教版", "生物": "人教版",
    },
}

# 书名里的学制写法有多种（教材页用「•」，目录 label 用「·」），全部列出以兼容。
SYSTEM_TITLE_KEYWORDS = {
    "六三": ["五•四学制", "五·四学制", "五四学制"],
    "五四": ["五•四学制", "五·四学制", "五四学制"],
}

# 学生/家长口语写法 → smartedu 原生 tag 写法。
AREA_ALIASES = {"北京市": "北京", "上海": "上海", "上海市": "上海"}
GRADE_ALIASES = {
    "七": "七年级", "初一": "七年级", "七年级": "七年级",
    "八": "八年级", "初二": "八年级", "八年级": "八年级",
    "九": "九年级", "初三": "九年级", "九年级": "九年级",
}
SEMESTER_ALIASES = {"上": "上册", "上册": "上册", "下": "下册", "下册": "下册"}
ALL_KEYWORDS = {"全部", "不限", "all", "*"}


def normalize_area(value: str | None) -> str | None:
    value = (value or "").strip()
    if not value:
        return None
    return AREA_ALIASES.get(value, value)


def normalize_grade(value: str | None) -> str | None:
    value = (value or "").strip()
    if not value or value in ALL_KEYWORDS:
        return None
    if value not in GRADE_ALIASES:
        raise ValueError(f"无法识别年级 {value!r}，可用：七年级 / 八年级 / 九年级（或初一/初二/初三），或 全部/不限")
    return GRADE_ALIASES[value]


def normalize_semester(value: str | None) -> str | None:
    value = (value or "").strip()
    if not value or value in ALL_KEYWORDS:
        return None
    if value not in SEMESTER_ALIASES:
        raise ValueError(f"无法识别学期 {value!r}，可用：上册 / 下册，或 全部/不限")
    return SEMESTER_ALIASES[value]


def resolve(area, subject, grade, semester) -> dict:
    """把用户参数翻译成底层参数；任何一项缺省都表示「不限」。"""
    area = normalize_area(area)
    grade = normalize_grade(grade)
    semester = normalize_semester(semester)
    subject = (subject or "").strip()
    if subject in ALL_KEYWORDS:
        subject = ""

    publisher = None
    system = None
    if area:
        rule = REGION_RULES.get(area, DEFAULT_RULE)
        system = rule["system"]
        if subject:
            publisher = rule["publisher"].get(subject)
            if not publisher:
                raise ValueError(
                    f"该地区暂无学科 {subject!r} 的版本规则；"
                    "请在 textbook_cli.py 的 REGION_RULES 中补充"
                )
    # 没给地区时不猜 publisher/学制（避免把某个地区的规则误用到全国）。
    return {
        "area": area,
        "subject": subject or None,
        "grade": grade,
        "semester": semester,
        "publisher": publisher,
        "system": system,
    }


def build_argv(resolved: dict, extra: argparse.Namespace) -> list[str]:
    """拼出底层 crawler_cli.main 能直接吃的 argv（缺省项不传 = 不限）。"""
    argv = ["--site", "smartedu"]
    if resolved["subject"]:
        argv += ["--subject", resolved["subject"]]
    if resolved["publisher"]:
        argv += ["--publisher", resolved["publisher"]]
    if resolved["grade"]:
        argv += ["--grade", resolved["grade"]]
    if resolved["semester"]:
        argv += ["--semester", resolved["semester"]]
    if resolved["system"] == "六三":
        argv += ["--title-exclude", ",".join(SYSTEM_TITLE_KEYWORDS["六三"])]
    elif resolved["system"] == "五四":
        argv += ["--title-contain", ",".join(SYSTEM_TITLE_KEYWORDS["五四"])]
    if extra.output:
        argv += ["--output", extra.output]
    if extra.dry_run:
        argv += ["--dry-run"]
    if extra.force:
        argv += ["--force"]
    if extra.crawl_delay is not None:
        argv += ["--crawl-delay", str(extra.crawl_delay)]
    return argv


def _ask(label: str, default: str = "") -> str:
    suffix = f" [默认 {default}]" if default else ""
    try:
        answer = input(f"{label}{suffix}：").strip()
    except EOFError:
        answer = ""
    return answer or default


def interactive_args(base: argparse.Namespace) -> argparse.Namespace:
    """无参数时逐项询问，返回与命令模式同形的 Namespace。

    base 里用户显式给的 --dry-run/--force/--output/--crawl-delay 必须原样保留，
    否则交互模式下这些开关会被静默丢弃（曾导致 --dry-run 实际下载文件）。
    """
    print("=== 教材下载（交互模式）===")
    print("只按你的本地情况回答，版本/学制由脚本自动判断。填 全部/不限 表示不限制。\n")
    area = _ask("地区（北京 / 上海 / 其它，直接回车=北京）", "北京")
    subject = _ask("学科（语文 / 数学 / 英语 / …，直接回车=语文）", "语文")
    grade = _ask("年级（七年级 / 八年级 / 九年级 / 全部，直接回车=七年级）", "七年级")
    semester = _ask("学期（上册 / 下册 / 全部，直接回车=上册）", "上册")
    return argparse.Namespace(
        area=area, subject=subject, grade=grade, semester=semester,
        output=base.output, dry_run=base.dry_run,
        force=base.force, crawl_delay=base.crawl_delay,
        yes=base.yes,
    )


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description="教材下载（地区/学科/年级/学期 → 自动选课本）")
    parser.add_argument("--area", help="地区，如 北京 / 上海；不传=不限地区")
    parser.add_argument("--subject", help="学科，如 语文 / 数学 / 英语；不传=不限学科")
    parser.add_argument("--grade", help="年级，如 七年级 / 初一；不传=所有年级")
    parser.add_argument("--semester", help="学期，上册 / 下册；不传=上下两册")
    parser.add_argument("--output", help="输出目录（默认 ./data）")
    parser.add_argument("--dry-run", action="store_true", help="只列命中课本、不下载")
    parser.add_argument("--yes", "-y", action="store_true", help="跳过下载前确认（非交互环境用）")
    parser.add_argument("--force", action="store_true", help="强制重新下载")
    parser.add_argument("--crawl-delay", type=float, default=None, help="礼貌延时（秒）")
    args = parser.parse_args(argv)
    is_interactive = not any(
        getattr(args, key) for key in ("area", "subject", "grade", "semester")
    )
    return args, is_interactive


def _preview_filters(resolved: dict) -> dict:
    """构造与底层 _build_filters 同形的 filters，用来预览命中课本。"""
    args_like = argparse.Namespace(
        year=None, subject=resolved["subject"], district=None, level=None,
        grade=resolved["grade"], semester=resolved["semester"],
        publisher=resolved["publisher"],
        title_contain=None, title_exclude=None,
    )
    if resolved["system"] == "六三":
        args_like.title_exclude = ",".join(SYSTEM_TITLE_KEYWORDS["六三"])
    elif resolved["system"] == "五四":
        args_like.title_contain = ",".join(SYSTEM_TITLE_KEYWORDS["五四"])
    return crawler_cli._build_filters(args_like)


def preview_items(resolved: dict, output: str | None) -> list:
    """只读：拉教材目录并过滤出将要下载的课本（不落盘）。"""
    from adapters.smartedu import SmartEduAdapter
    from core.fetcher import Fetcher

    fetcher = Fetcher(crawl_delay=0)
    adapter = SmartEduAdapter(fetcher=fetcher, base_dir=output or "./data", latest_only=True)
    return list(adapter.list_items(_preview_filters(resolved)))


def _print_preview(items: list) -> None:
    print(f"\n命中课本 {len(items)} 本：")
    for i, item in enumerate(items, 1):
        t = item.tags
        bits = [b for b in (
            t.get("publisher"), t.get("grade"), t.get("semester"), t.get("subject"),
        ) if b]
        print(f"  {i}. 《{item.title}》" + (f"（{' / '.join(bits)}）" if bits else ""))


def main(argv=None) -> int:
    args, is_interactive = parse_args(argv)
    if is_interactive:
        args = interactive_args(args)

    try:
        resolved = resolve(args.area, args.subject, args.grade, args.semester)
    except ValueError as e:
        print(f"[ERROR] {e}", file=sys.stderr)
        return 2

    extra = []
    if resolved["publisher"]:
        extra.append(f"publisher={resolved['publisher']}")
    if resolved["system"]:
        extra.append(f"学制={resolved['system']}")
    print(
        "解析结果："
        f"地区={resolved['area'] or '不限'}，"
        f"学科={resolved['subject'] or '不限'}，"
        f"年级={resolved['grade'] or '不限'}，"
        f"学期={resolved['semester'] or '不限'}"
        + (" → " + "，".join(extra) if extra else "")
    )

    try:
        items = preview_items(resolved, args.output)
    except Exception as e:  # 目录接口失败不阻断执行计划展示，但要让用户看到原因
        print(f"[WARN] 预览命中课本失败（将直接执行）：{e}", file=sys.stderr)
        items = None

    if items is not None:
        _print_preview(items)
        if not items:
            print("没有匹配到任何课本，请调整参数后重试。")
            return 1

    # 正式下载前确认（--dry-run 不下载、--yes 显式跳过）
    if not args.dry_run and not args.yes:
        try:
            answer = input("\n确认按以上条件下载？[y/N]：").strip().lower()
        except EOFError:
            answer = ""
        if answer not in ("y", "yes"):
            print("已取消，请调整参数后重新运行。")
            return 0

    bottom_argv = build_argv(resolved, args)
    print("底层命令参数：" + " ".join(bottom_argv))
    return crawler_cli.main(bottom_argv)


if __name__ == "__main__":
    sys.exit(main())
