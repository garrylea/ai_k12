"""import_cli：一条命令把素材导入题库（convert → extract → publish → db_loader → 答案回填）。

面向「单科/单卷」的日常导入，全部阶段共用同一套范围参数
（`--subject/--stage/--term/--year/--file`，见 scope_filter）：

    python src/import_cli.py --subject 物理 --files "一零一中学,人大附中"  # 一次导入多份卷
    python src/import_cli.py --subject 语文 --year 2025 --dry-run   # 先看范围
    python src/import_cli.py --subject 语文 --year 2025             # PDF → md → jsonl → 题库
    python src/import_cli.py --subject 道法 --file "2026 海淀"       # 关键词定位单卷
    python src/import_cli.py --answers 题解.md --paper-id 362         # 卷名重名时指定卷
    python src/import_cli.py --answers "35中 期末月考"                # 关键词模糊匹配试卷 + 找答案文件
    python src/import_cli.py --subject 物理 --file "汇文" --fix-only   # 只补题，不重跑转换/切题/入库
    python src/import_cli.py --file "自建专项题2" --self-built --add "自建专项题1"  # 自建题追加到已有试卷

`--file` 是**关键词**不是文件路径，也不是一段连续子串：按空格等分隔符分词，
所有词都出现在素材相对路径里才算命中（顺序无关）。入口会先解析一次：

- 命中 0 份 → 打印「在 道法/初中/first/2026 下没有同时含「2026」「海淀」的素材」并退出，
  不会空跑后面 9 步；
- 命中 1 份 → 打印命中的是哪一份，继续；
- 命中多份 → 列编号选一份（非交互终端直接报错退出，不猜）。
解析出唯一素材后，后续阶段改用完整相对路径的精确选择器，不再重新分词匹配。

设计原则（与 db_loader 的 P0/P1 一致）：
- **只碰指定范围**：每个子阶段都带同样的范围参数；未指定范围时才会全量。
- **增量入库**：固定使用 `--load-cards`（原地 upsert），**不会** full-reload；
  需要全量重建请直接用 `db_loader_cli` 并显式加 `--purge-business-data`。
- **分步可跳过/重做**：`--skip-convert/extract/publish/load/answers`、
  `--reconvert`（重跑 MinerU）、`--re-extract`、`--re-publish`，或 `--redo` 全部重做。

答案回填是第 5 步（2026-10-28 并入）：默认只补空答案，已有内容不动；
`--re-answer` 才覆盖；`--skip-answers` 可跳过。

第 6 步扫识别问题（缺号/被吞/卷首页脚），第 7 步在**交互终端**下直接逐条引导
人工补题（粘贴 md 或给图片走 MinerU），补好的内容落 output/manual_fixes/；
第 8 步先预览「会改哪些题」，交互终端下问一次 `y` 才写库。非交互终端只打印
命令，不会卡住 CI。`--skip-review` 可关掉第 7/8 步。

语文卷在答案回填之后自动重建板块映射（6.5 步，只重建本卷）；`--skip-sections`
可跳过。存量全量回填请直接跑 `src/build_section_map.py --subject 语文 --apply`。
"""

import argparse
import copy
import re
import sys
import unicodedata
from datetime import datetime
from pathlib import Path

from answer_backfill import backfill as answers_backfill
from answer_merger import is_answer_pair
from chinese_textbook_cli import main as chinese_textbook_main
from config import RefineryConfig
from convert_cli import main as convert_main
from db_loader_cli import main as db_loader_main
from extract_cli import main as extract_main
from paper_meta_cli import main as paper_meta_main
from publish_cli import main as publish_main
from scope_filter import (
    add_scope_args, build_scope, describe, match_keyword, match_scope,
    normalize_path, scope_argv, scope_from_args, scope_prefix, split_keyword,
)
from subject_codes import subject_code_for_parts


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="一键导入：convert → extract → publish → db_loader（增量、按范围）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
示例:
  python src/import_cli.py --subject 语文 --year 2025 --dry-run
  python src/import_cli.py --subject 语文 --year 2025
  python src/import_cli.py --subject 数学 --file "202407-西城-模拟二"  # 转换阶段自动带 --model vlm（MinerU）
  python src/import_cli.py --file "202507-海淀-模拟二-试卷"
  python src/import_cli.py --subject 物理 --files "一零一中学,人大附中,北师大实验"
  python src/import_cli.py --subject 语文 --re-extract --re-publish   # 只重抽+重发布
  python src/import_cli.py --answers /path/to/八中语文期中试卷答案.pdf --paper-id 667
                                                          # PDF 答案：自动转 md→提取→回写
  python src/import_cli.py --answers 题解.md                          # 只导 .md 答案
  python src/import_cli.py --answers "35中 期末月考"                  # 关键词匹配试卷 + 找答案文件
  python src/import_cli.py --answers 题解.md --dry-run                # 只看会改哪些题
  python src/import_cli.py --file "自建专项题1" --self-built --preview   # 自建专题卷（手写 md）只看切题
  python src/import_cli.py --file "自建专项题1" --self-built             # 自建专题卷：物化+建卷+入库
  python src/import_cli.py --file "自建专项题2" --self-built --add "自建专项题1"  # 追加自建题到已有试卷（多套时终端选择 + y 确认）
  python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级"            # 语文课本图片直读：目录→正文/字词/译文→入库
  python src/import_cli.py --chinese-passages --subject 语文 --term 下册 --file "七年级" --dry-run  # 语文课本：只预览目录候选，不写库
        """,
    )
    parser.add_argument("--source", choices=["all", "zgkao", "smartedu"], default="all",
                        help="素材来源过滤（默认 all）")
    add_scope_args(parser)
    parser.add_argument("--files", metavar="KW[,KW...]",
                        help="逗号分隔的多个卷名关键字：等价于对每个关键字各跑一遍 --file，"
                             "一次导入多份卷（与 --file 互斥）")
    parser.add_argument("--dry-run", action="store_true", help="每步只打印，不写盘/不入库")
    parser.add_argument("--preview", action="store_true",
                        help="只看切题结果：必要时先转换出 md，再打印每题"
                             "（不调 LLM、不入库；等价于 convert + extract --dry-run）")
    parser.add_argument("--skip-convert", action="store_true", help="跳过 convert（复用已有 md）")
    parser.add_argument("--skip-extract", action="store_true", help="跳过 extract")
    parser.add_argument("--skip-publish", action="store_true", help="跳过 publish")
    parser.add_argument("--skip-meta", action="store_true",
                        help="跳过卷面元数据（output/meta sidecar），文件名缺区县时不再补")
    parser.add_argument("--skip-load", action="store_true", help="跳过 db_loader（只到 published）")
    parser.add_argument("--answers", metavar="PATH|KEYWORD",
                        help="指定答案/解析文件（.pdf 自动转 md 提取回写；.md 按卷答案文档；"
                             ".jsonl 记录），或给关键词（如 \"35中 期末月考\"）按空格分词模糊"
                             "匹配试卷列表并自动查找对应答案文件（多份时终端里选择）。"
                             "按文件名自动定位试卷（去「答案」后缀模糊查），重名时在终端里选择；"
                             "只做答案导入，不带其它范围/重建参数；可搭配 --paper-id / --dry-run。")
    parser.add_argument("--paper-id", type=int, default=None,
                        help="试卷 id：跳过按文件名自动定位，直接指定卷（.md/.pdf 均可用）")
    parser.add_argument("--reload-paper", action="store_true",
                        help="重导本卷：删该卷旧题与关联业务数据后从 published 重插"
                             "（题数会变的场景；会删除该卷考试作答，不可恢复）")
    parser.add_argument("--skip-answers", action="store_true", help="跳过第 6 步答案回填")
    parser.add_argument("--skip-sections", action="store_true", help="跳过板块映射构建")
    parser.add_argument("--skip-model-tags", action="store_true",
                        help="跳过数学中考模型标签自动打标")
    parser.add_argument("--model-tag-key", default=None,
                        help="数学模型标签用的模型名（llm_plans / llm_models，如 qwen4-max / qwen3.8-max / deepseek-flash / local）"
                             "（默认同 label_model_tags.py：qwen3.8-max；本地模型传 local）")
    parser.add_argument("--skip-review", action="store_true",
                        help="发现缺题时不进入人工补题（只打印清单与补题命令）")
    parser.add_argument("--fix-only", action="store_true",
                        help="只补题：等价于 --skip-convert --skip-extract --skip-publish "
                             "--skip-meta --skip-load --skip-answers，"
                             "只跑「扫描识别问题 → 人工补题 → 补题入库」三步")
    parser.add_argument("--re-answer", action="store_true",
                        help="答案回填覆盖已有内容（默认只补空答案）")
    parser.add_argument("--reconvert", action="store_true", help="重跑 MinerU（删除已有 md 重新转换）")
    parser.add_argument("--re-extract", action="store_true", help="重新切题+LLM 标注（保留 md）")
    parser.add_argument("--re-publish", action="store_true", help="重新物化图片+改写路径")
    parser.add_argument("--redo", action="store_true", help="等价于 --reconvert --re-extract --re-publish")
    parser.add_argument("--questions-only", action="store_true", help="入库只写试卷题（不碰教材卡）")
    parser.add_argument("--cards-only", action="store_true", help="入库只写教材卡（不碰试卷题）")
    parser.add_argument("--self-built", action="store_true",
                        help="自建专题卷：md 放 output/md/<学科>/<学段>/...，格式为 "
                             "## 试卷 + ## 参考答案 + 每题 ### 答案/思路/解析"
                             "（解析写入 explanation）；自动跳过 convert（手工 md 无 PDF）"
                             "与答案回填（答案已在 md 里）。需配合 --file/--files 指定自建卷")
    parser.add_argument("--add", metavar="KEYWORD",
                        help="把本次自建题追加到已有试卷：按关键词模糊查找库内试卷"
                             "（title/source_key，空格分词全命中），多套时终端选择，"
                             "选定后 y 确认才入库。需与 --self-built + --file 同用")
    parser.add_argument("--interval", type=float, default=0.0,
                        help="extract 每次 LLM 调用后 sleep 秒数（默认 0）")
    parser.add_argument("--batch-size", type=int, default=0,
                        help="extract 每 N 页后批次间歇（默认 0=不分批）")
    parser.add_argument("--batch-sleep", type=float, default=0.0,
                        help="extract 批次之间 sleep 秒数")
    parser.add_argument("--chinese-passages", action="store_true",
                        help="语文古诗文课本导入（deepseek-flash 直读图片；需 --file/--files 指定课本）")
    parser.add_argument("--skip-toc", action="store_true",
                        help="古诗文导入跳过目录识别（复用已有 candidates.json）")
    parser.add_argument("--overwrite-existing", action="store_true",
                        help="古诗文导入允许更新数据库已有同名篇目（默认跳过已有）")
    parser.add_argument("--limit", type=int, default=None,
                        help="古诗文导入只处理前 N 篇（打样）")
    parser.add_argument("--offset", type=int, default=None,
                        help="古诗文导入手动指定 图片页序号 - 印刷页码（自动校准失败时用）")
    args = parser.parse_args(argv)
    if args.questions_only and args.cards_only:
        parser.error("--questions-only 与 --cards-only 互斥")
    if args.files and args.file:
        parser.error("--files 与 --file 只能用一个（--files 就是多个 --file）")
    if args.self_built and not (args.file or args.files):
        parser.error("--self-built 需要 --file/--files 指定自建卷")
    if args.self_built and args.cards_only:
        parser.error("--self-built 只用于自建专题试卷，不能与 --cards-only 同用")
    if args.add is not None:
        if not str(args.add).strip():
            parser.error("--add 关键词不能为空")
        if not args.self_built:
            parser.error("--add 需要与 --self-built 同用（只支持向已有试卷追加自建题）")
        if args.files:
            parser.error("--add 只支持单份 --file，不能与 --files 同用")
        if not args.file:
            parser.error("--add 需要 --file 指定新自建题")
        for given, flag in (
            (args.preview, "--preview"), (args.fix_only, "--fix-only"),
            (args.cards_only, "--cards-only"), (args.questions_only, "--questions-only"),
            (args.reload_paper, "--reload-paper"),
            (args.chinese_passages, "--chinese-passages"),
            (args.answers, "--answers"),
        ):
            if given:
                parser.error(f"--add 不能与 {flag} 同用")
    if args.paper_id is not None:
        if not args.answers:
            parser.error("--paper-id 只用于 --answers 的 .md 答案文档；"
                         "其它情况请用 --file/--subject 等范围参数")
        if args.paper_id <= 0:
            parser.error("--paper-id 必须是正整数")
    if args.answers:
        # --answers 只做答案导入，任何会把流程拉回 convert~入库/其它动作的参数都冲突，
        # 必须显式报错停下，不能默默跑整条管线（用户带 --subject/--year 时以为是只补答案）。
        conflicts = []
        for given, flag in (
            (args.subject, "--subject"), (args.stage, "--stage"), (args.term, "--term"),
            (args.year, "--year"), (args.file, "--file"), (args.files, "--files"),
            (args.preview, "--preview"), (args.cards_only, "--cards-only"),
            (args.fix_only, "--fix-only"), (args.self_built, "--self-built"),
            (args.add, "--add"),
            (args.reconvert, "--reconvert"), (args.re_extract, "--re-extract"),
            (args.re_publish, "--re-publish"), (args.redo, "--redo"),
        ):
            if given:
                conflicts.append(flag)
        if conflicts:
            parser.error(
                "--answers 只做答案导入，不能与 " + " / ".join(conflicts) + " 同用"
                "（这些参数会拉起 convert~入库整条管线或别的操作）。"
                "只导答案时可加 --paper-id / --dry-run。"
            )
    if args.fix_only:
        # 这些开关和「只补题」语义相反：同给会让用户以为会重建/导入，实际都被跳过
        for given, flag in (            (args.answers, "--answers"),
            (args.cards_only, "--cards-only"),
            (args.self_built, "--self-built"),
            (args.add, "--add"),
            (args.reconvert, "--reconvert"),
            (args.re_extract, "--re-extract"),
            (args.re_publish, "--re-publish"),
            (args.redo, "--redo"),
        ):
            if given:
                parser.error(f"--fix-only 只补题，不能与 {flag} 同用")
    if args.preview and (args.dry_run or args.fix_only):
        parser.error("--preview 不能与 --dry-run / --fix-only 同用"
                     "（--preview 自己就是「只预览切题」）")
    if args.reload_paper:
        if not (args.file or args.files):
            parser.error("--reload-paper 需要 --file/--files 指定唯一一份卷")
        for given, flag in ((args.cards_only, "--cards-only"),
                            (args.skip_load, "--skip-load")):
            if given:
                parser.error(f"--reload-paper 不能与 {flag} 同用")
    if args.offset is not None and not args.chinese_passages:
        parser.error("--offset 只用于 --chinese-passages（古诗文课本导入）")
    if args.chinese_passages:
        conflicts = []
        for given, flag in (
            (args.answers, "--answers"), (args.fix_only, "--fix-only"),
            (args.self_built, "--self-built"), (args.add, "--add"),
            (args.preview, "--preview"),
            (args.reload_paper, "--reload-paper"), (args.cards_only, "--cards-only"),
            (args.questions_only, "--questions-only"),
        ):
            if given:
                conflicts.append(flag)
        if conflicts:
            parser.error("--chinese-passages 只用于古诗文课本导入，不能与 "
                         + " / ".join(conflicts) + " 同用")
        if not (args.file or args.files):
            parser.error("--chinese-passages 需要 --file/--files 指定要导入的课本"
                         "（如 --file \"七年级 下册\"）")
        raw_subjects = str(args.subject or "").replace("，", ",").split(",")
        subjects = {s.strip().lower() for s in raw_subjects if s.strip()}
        if not subjects:
            args.subject = "语文"
        elif not subjects <= {"语文", "chinese"}:
            parser.error("--chinese-passages 只支持语文课本")
    # 全范围跑（不传 --file）时不会经过 _resolve_file 的命中分支，这里给默认值，
    # 保证下游可以无条件读取。
    args._paired_answer_rel = None
    # 单卷 paper_id 要等 db_loader 入库后才查得到，入口解析阶段先置空；
    # 语文板块映射 stage 运行时会按 _resolved_rel 反查。
    args._resolved_paper_id = None
    return args


def _common(args) -> list[str]:
    """各阶段通用的 --source + 维度参数（不含 --file，各阶段映射方式不同）。"""
    return ["--source", args.source] + scope_argv(args, include_file=False)


def _resolved_source(args) -> str | None:
    """入口解析出的精确卷名（source / 文件名）；未解析时返回 None。"""
    exact = getattr(args, "_resolved_rel", None)
    return Path(exact).name if exact else None


def convert_argv(args) -> list[str]:
    """convert：入口已解析时传精确素材路径，否则传公开关键词。"""
    argv = _common(args)
    entries = [
        e for e in (getattr(args, "_resolved_rel", None),
                    getattr(args, "_paired_answer_rel", None)) if e
    ]
    if entries:
        argv += ["--materials-exact", ",".join(entries)]
    elif args.file:
        argv += ["--materials", args.file]
    if args.dry_run:
        argv.append("--dry-run")
    if args.reconvert or args.redo:
        argv.append("--reconvert")
    argv += ["--model", "vlm"]
    return argv


def extract_argv(args) -> list[str]:
    argv = _common(args)
    exact = getattr(args, "_resolved_rel", None)
    if exact:
        argv += ["--file-exact", exact]
    elif args.file:
        argv += ["--file", args.file]
    if args.self_built:
        argv.append("--self-built")
    if args.dry_run or args.preview:
        argv.append("--dry-run")
    if args.re_extract or args.redo:
        argv.append("--reconvert")
    if args.interval:
        argv += ["--interval", str(args.interval)]
    if args.batch_size:
        argv += ["--batch-size", str(args.batch_size)]
    if args.batch_sleep:
        argv += ["--batch-sleep", str(args.batch_sleep)]
    return argv


def publish_argv(args) -> list[str]:
    """publish：没有 --file，用 --book（同一套关键词匹配）。"""
    argv = _common(args)
    exact = getattr(args, "_resolved_rel", None)
    if exact:
        argv += ["--file-exact", exact]
    elif args.file:
        argv += ["--book", args.file]
    if args.dry_run:
        argv.append("--dry-run")
    if args.re_publish or args.redo:
        argv.append("--reconvert")
    return argv


def meta_argv(args) -> list[str]:
    """paper_meta_cli：与 extract 同样用 --file。"""
    argv = _common(args)
    exact = getattr(args, "_resolved_rel", None)
    if exact:
        argv += ["--file-exact", exact]
    elif args.file:
        argv += ["--file", args.file]
    if args.self_built:
        argv.append("--self-built")
    if args.dry_run:
        argv.append("--dry-run")
    return argv


def load_argv(args) -> list[str]:
    """db_loader：固定增量（--load-cards），绝不隐式 full-reload。"""
    argv = _common(args)
    if args.reload_paper:
        # 题数会变（拆小问）时必须先删本卷旧题，否则旧行变孤儿留在题库
        argv += ["--reload-source", Path(args.file or "").stem, "--purge-paper-data"]
        if args.dry_run:
            argv.append("--dry-run")
        return argv
    if getattr(args, "_add_paper_id", None) and not args.skip_load:
        argv = _common(args)
        exact = getattr(args, "_resolved_rel", None)
        if exact:
            argv += ["--file-exact", exact]
        elif args.file:
            argv += ["--file", args.file]
        argv += ["--append-paper-id", str(args._add_paper_id)]
        return argv
    exact = getattr(args, "_resolved_rel", None)
    if exact:
        argv += ["--file-exact", exact]
    elif args.file:
        argv += ["--file", args.file]
    argv.append("--load-cards")
    if args.questions_only:
        argv.append("--questions-only")
    if args.cards_only:
        argv.append("--cards-only")
    if args.dry_run:
        argv.append("--dry-run")
    return argv


_PAGE_MD_RE = re.compile(r"^page_\d+$")


def _collect_candidates(cfg) -> tuple[list[Path], list[str]]:
    """收集「卷 / 书」粒度的素材相对路径（去重）与扫描错误。

    两处来源形状不同：爬虫素材里试卷是「父目录/文件名」，教材拆页是「书目录」；
    md 里嵌套布局是 `卷名/卷名.md`、平面布局是 `卷名.md`、教材是 `书目录/page_001.md`。
    统一收敛成同一粒度，否则一本教材会被算成 N 页、pdf+md 会被算成两份。
    """
    from markdown_scanner import MarkdownScanner
    from scanner import MaterialScanner

    candidates: list[Path] = []
    seen: set[str] = set()
    errors: list[str] = []

    def add(rel: Path) -> None:
        key = rel.as_posix()
        if key not in seen:
            seen.add(key)
            candidates.append(rel)

    try:
        for material in MaterialScanner(cfg.input_dir).scan():
            add(material.rel_path)
    except Exception as exc:                       # 扫描失败不能伪装成「0 命中」
        errors.append(f"扫描素材目录 {cfg.input_dir} 失败：{exc}")

    md_dir = cfg.output_dir / "md"
    try:
        for source in MarkdownScanner(md_dir).scan():
            stem = source.md_path.stem
            if _PAGE_MD_RE.match(stem) or source.rel_path.name == stem:
                add(source.rel_path)               # 教材拆页 → 书目录；嵌套布局 → 卷目录
            else:
                add(source.rel_path / stem)        # 平面布局 → 卷名
    except Exception as exc:
        errors.append(f"扫描已转换目录 {md_dir} 失败：{exc}")

    return candidates, errors


def _common_parent(paths: list[Path]) -> str:
    """一组素材所在目录的最长公共前缀（0 命中文案里说「在哪个目录下没找到」）。"""
    if not paths:
        return ""
    parts = [p.parent.parts for p in paths]
    common: list[str] = []
    for segment in zip(*parts):
        if len(set(segment)) == 1:
            common.append(segment[0])
        else:
            break
    return "/".join(common)


def _print_no_match(args, scope, candidates: list[Path]) -> None:
    """0 命中：说清在哪个范围、缺哪个词，并列出该范围现有的素材。"""
    tokens = "".join(f"「{t}」" for t in split_keyword(args.file))
    narrowed = [c for c in candidates if match_scope(c, scope)]
    if narrowed:
        where = _common_parent(narrowed) or "全部素材"
        print(f"[未命中] 在 {where} 下没有同时含{tokens}的素材。", flush=True)
        # 逐词点名：一眼看出是哪个词没找到（用户常写「年份 + 区县」，缺的往往就是区县）
        counts = [(t, sum(1 for c in narrowed if t in normalize_path(c)))
                  for t in split_keyword(args.file)]
        print("         逐词命中：" + "；".join(f"{t} → {n} 份" for t, n in counts), flush=True)
        print(f"         该范围现有 {len(narrowed)} 份：", flush=True)
        # 相关度高的排前面：命中词数多的先显示，别把不相关的老卷顶在最上面
        keywords = split_keyword(args.file)
        ordered = sorted(narrowed,
                         key=lambda c: -sum(t in normalize_path(c) for t in keywords))
        for rel in ordered[:5]:
            print(f"           - {rel.as_posix()}", flush=True)
        if len(ordered) > 5:
            print(f"           …另有 {len(ordered) - 5} 份", flush=True)
        if getattr(args, "self_built", False):
            # 自建卷常被文件名一字之差卡住（「自建专题1」vs「自建专项题1」）；
            # 直接把自建目录下的候选列出来，省得翻 728 份素材。
            built = [c for c in candidates if "自建" in normalize_path(c)]
            if built:
                print("         自建卷候选（--file 用完整文件名）：", flush=True)
                for rel in built[:10]:
                    print(f"           - {rel.as_posix()}", flush=True)
        print("         换个关键词，或去掉 --year/--subject 扩大范围。", flush=True)
    else:
        where = scope_prefix(args.subject, args.stage, args.term, args.year) or "全部素材"
        print(f"[未命中] 在 {where} 下没有任何素材 —— 检查 --subject/--stage/--year 是否写错。",
              flush=True)


def _ask_candidate(hits: list[Path]) -> Path | None:
    """多命中：列编号让用户选一份；回车取消。"""
    while True:
        print(f"\n输入编号 1-{len(hits)}（直接回车取消）› ", end="", flush=True)
        raw = (sys.stdin.readline() or "").strip()
        if not raw:
            print("[取消] 未选择，未做任何改动", flush=True)
            return None
        if raw.isdigit() and 1 <= int(raw) <= len(hits):
            return hits[int(raw) - 1]
        print(f"请输入 1–{len(hits)} 之间的编号", flush=True)


def _pick_paired_paper(hits: list[Path]) -> Path | None:
    """多命中里若恰好是「一份试卷 + 它的答案文件」，返回试卷路径。

    试卷与答案拆成两个 PDF 时，按卷名搜索必然同时命中两份；让人二选一既多余
    又容易选错（选到答案那份 → 只转答案、不切题）。两份在管线里是一个整体：
    convert 两份都转，extract 时试卷通过 maybe_merge_answer_md 吸收答案。
    """
    if len(hits) != 2:
        return None
    first, second = hits
    if is_answer_pair(first, second):
        return first
    if is_answer_pair(second, first):
        return second
    return None


def _answer_sibling(paper: Path, candidates: list[Path]) -> Path | None:
    """同一目录下与 paper 配对的答案素材（只看文件名变体，不读内容）。"""
    for cand in candidates:
        if cand != paper and is_answer_pair(paper, cand):
            return cand
    return None


def _paper_for_answer(answer: Path, candidates: list[Path]) -> Path | None:
    """答案素材对应的试卷素材（is_answer_pair 反向）。"""
    for cand in candidates:
        if cand != answer and is_answer_pair(cand, answer):
            return cand
    return None


def _resolve_file(args, cfg) -> int | None:
    """把用户写的 `--file` 关键词解析成唯一一份素材；返回非 None 表示要中止（值即 rc）。

    这是「一次导入只碰指定范围」的入口闸门：0 命中就说清没命中什么，
    多命中就让人选一份，绝不猜、也不整批跑。唯独「试卷 + 配对答案」是同一份卷，
    自动收敛到试卷（答案由切题阶段吸收），不再让人二选一。
    """
    raw = args.file
    if not raw:
        return None

    scope = build_scope(subject=args.subject, stage=args.stage, term=args.term, year=args.year)
    candidates, errors = _collect_candidates(cfg)
    hits = [c for c in candidates if match_scope(c, scope) and match_keyword(c, raw)]

    if not hits:
        if errors:
            for err in errors:
                print(f"[ERROR] {err}", flush=True)
            print("[ERROR] 素材目录扫描失败，无法判断是否命中；修好后重跑本命令", flush=True)
            return 2
        _print_no_match(args, scope, candidates)
        return 2

    paired_note = ""
    if len(hits) > 1:
        paired = _pick_paired_paper(hits)
        if paired is not None:
            chosen = paired
            paired_note = "（含配对答案，切题时自动并入）"
        else:
            print(f"[命中 {len(hits)} 份] 关键词 {raw} 需要收窄，先选一份：", flush=True)
            for idx, rel in enumerate(hits, 1):
                print(f"  {idx}. {rel.as_posix()}", flush=True)
            if args.dry_run or args.preview:
                print("         [dry-run] 正式执行时会让你选一份；本次按全部候选预演", flush=True)
                return None
            if not sys.stdin.isatty():
                print("[ERROR] 非交互终端无法选择，请把 --file 写得更精确"
                      "（如再补区县/学校），或改用 --files 逐份指定", flush=True)
                return 2
            chosen = _ask_candidate(hits)
            if chosen is None:
                return 2
    else:
        chosen = hits[0]

    answer_rel: Path | None = None
    if _strip_answer_suffix(chosen.name) != chosen.name:
        # 关键词命中的是答案：改选它的试卷，否则只转答案、extract 会跳过 → 0 题
        paper = _paper_for_answer(chosen, candidates)
        if paper is not None:
            answer_rel, chosen = chosen, paper
            paired_note = "（关键词命中的是答案，已改为导入其试卷）"

    if answer_rel is None:
        answer_rel = _answer_sibling(chosen, candidates)
        if answer_rel is not None and not paired_note:
            paired_note = "（含配对答案，切题时自动并入）"

    args.file = chosen.name                     # 卷名/书名：第 7/8/9 步与 paper_id 反查用
    args._resolved_rel = chosen.as_posix()      # 精确相对路径：五个路径阶段用
    args._resolved_subject = chosen.parts[0] if chosen.parts else None
    args._paired_answer_rel = answer_rel.as_posix() if answer_rel else None
    print(f"[解析] {raw} → {args._resolved_rel}{paired_note}", flush=True)
    return None


def _answers_entry(args):
    """第 5 步不是子 CLI（要逐卷查 paper_id 再调 importer），包装成同样的 (label, fn, argv) 形状。"""
    def run(_argv=None):
        cfg = RefineryConfig.from_env()
        answers_backfill(
            cfg, scope_from_args(args), dry_run=args.dry_run, overwrite=args.re_answer,
        )
    return run


def _resolved_subject_is_chinese(args) -> bool:
    """入口已解析出的素材是否语文卷（未解析的全范围跑不触发板块构建）。"""
    rel = getattr(args, "_resolved_rel", None)
    return bool(rel) and Path(rel).parts[0] == "语文"


def _resolved_subject_is_math(args) -> bool:
    """本次导入是否数学（单卷看素材路径；全范围看 --subject，接受中文名或 code）。"""
    rel = getattr(args, "_resolved_rel", None)
    if rel:
        return Path(rel).parts[0] == "数学"
    raw = getattr(args, "subject", None) or ""
    subjects = {
        tok.strip().lower()
        for tok in str(raw).replace("，", ",").split(",") if tok.strip()
    }
    return bool(subjects & {"数学", "math"})


def _paper_id_by_source(cfg, resolved_rel: str) -> int | None:
    """按 exam_papers.source_key 精确反查本卷 paper_id；唯一命中才返回。

    必须在 db_loader 之后调用（新卷此时才入库）。素材相对路径两种布局并存：
    平面布局 source_key == 素材路径，嵌套布局 == 素材目录/目录名，两种都查。
    教材目录/尚未成卷时返回 None，由调用方跳过（全量重建代价高，不做兜底）。
    """
    rel = Path(resolved_rel)
    keys = sorted({rel.as_posix(), (rel / rel.name).as_posix()})
    import pymysql

    conn = pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM exam_papers WHERE source_key IN ("
                + ",".join(["%s"] * len(keys)) + ")",
                tuple(keys),
            )
            rows = cur.fetchall()
        return int(rows[0][0]) if len(rows) == 1 else None
    finally:
        conn.close()


def _run_section_map(argv: list[str]) -> int:
    """延迟 import：只有语文卷真正跑这一步时才加载构建程序。"""
    from build_section_map import main as build_main
    return build_main(argv)


def _run_model_tags(argv: list[str]) -> int:
    """延迟 import：只有数学卷真正跑这一步时才加载打标程序。"""
    from label_model_tags import main as model_tags_main
    return model_tags_main(argv)


def _paper_question_ids_for_model_tags(cfg, args) -> list[int] | None:
    """本卷待打标的在架初中数学题 id。

    返回 None = 没有单卷上下文（全范围导入）；空列表 = 本卷定位到了但没有待打标题；
    单卷在库中定位不到（教材目录 / 尚未成卷）也返回 None，由调用方跳过、不兜底跑全量。
    """
    rel = getattr(args, "_resolved_rel", None)
    pid = getattr(args, "_resolved_paper_id", None)
    if pid is None and rel:
        pid = _paper_id_by_source(cfg, rel)
    if pid is None:
        return [] if rel else None
    conn = _connect_db(cfg)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT pq.question_id FROM paper_questions pq "
                "JOIN questions q ON q.id = pq.question_id "
                "WHERE pq.paper_id=%s AND q.subject_id=1 AND q.is_active=1 "
                "AND (q.grade_band='junior' OR q.grade_band IS NULL) "
                "AND q.model_tagged_at IS NULL "
                "AND COALESCE(q.model_tag_source, '') <> 'manual' "
                "AND NOT EXISTS (SELECT 1 FROM question_model_tags m "
                "                WHERE m.question_id = q.id AND m.source = 'manual') "
                "ORDER BY pq.question_id",
                (pid,),
            )
            return [int(r[0]) for r in cur.fetchall()]
    finally:
        conn.close()


def _model_tags_entry(args):
    """5.5 步：数学导入入库后，对本卷未打标的题增量打中考模型标签。

    打标属增强能力：失败只告警、不阻断导入（model_tagged_at 仍为 NULL，重跑脚本可补）。
    """
    def run(_argv=None):
        cfg = RefineryConfig.from_env()
        qids = _paper_question_ids_for_model_tags(cfg, args)
        if qids is not None and not qids:
            print("[模型标签] 本卷没有待打标的初中数学题，跳过", flush=True)
            return 0
        argv: list[str] = []
        if qids is None:
            rel = getattr(args, "_resolved_rel", None)
            if rel:
                print("[模型标签] 本卷未入库/不是试卷，跳过（存量回填："
                      "python3 src/label_model_tags.py）", flush=True)
                return 0
            print("[模型标签] 全范围导入：按未打标全集增量打标", flush=True)
        else:
            for qid in qids:
                argv += ["--question-id", str(qid)]
        if getattr(args, "model_tag_key", None):
            argv += ["--model-key", args.model_tag_key]
        try:
            rc = _run_model_tags(argv)
        except SystemExit as exc:
            print(f"[WARN] 模型标签失败（{exc}）；不影响已完成的导入，"
                  f"可重跑 python3 src/label_model_tags.py 补齐", flush=True)
            return 0
        except Exception as exc:
            print(f"[WARN] 模型标签失败（{exc}）；不影响已完成的导入，"
                  f"可重跑 python3 src/label_model_tags.py 补齐", flush=True)
            return 0
        if rc not in (None, 0):
            print("[WARN] 部分题模型标签失败；不影响已完成的导入，"
                  "重跑 python3 src/label_model_tags.py 可补齐", flush=True)
        return 0
    return run


def _section_map_entry(args):
    """6.5 步：语文卷入库 + 答案回填后，重建该卷的三张板块映射表。"""
    def run(_argv=None):
        pid = getattr(args, "_resolved_paper_id", None)
        rel = getattr(args, "_resolved_rel", None)
        if pid is None and rel:
            pid = _paper_id_by_source(RefineryConfig.from_env(), rel)
        if pid is None:
            print("[板块] 本卷未入库 / 不是试卷，跳过板块映射构建"
                  "（存量回填：python src/build_section_map.py --subject 语文 --apply）",
                  flush=True)
            return 0
        return _run_section_map(["--paper-id", str(pid), "--apply"])
    return run


def _connect_db(cfg):
    import pymysql

    return pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )


def _all_paper_rows(cfg) -> list[tuple[int, str, str]]:
    conn = _connect_db(cfg)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, title, source_key FROM exam_papers ORDER BY id"
            )
            return [(int(r[0]), r[1] or "", r[2] or "") for r in cur.fetchall()]
    finally:
        conn.close()


def _paper_row_by_id(cfg, paper_id: int) -> tuple[int, str, str] | None:
    conn = _connect_db(cfg)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, title, source_key FROM exam_papers WHERE id=%s",
                (paper_id,),
            )
            row = cur.fetchone()
            return (int(row[0]), row[1] or "", row[2] or "") if row else None
    finally:
        conn.close()


def _nfkc(text) -> str:
    return unicodedata.normalize("NFKC", str(text)).casefold()


def _keyword_tokens(keyword: str) -> tuple[str, ...]:
    """关键词分词（与 --file 同规则，另做 NFKC 统一全/半角括号等）。"""
    return split_keyword(_nfkc(keyword))


def _matches_tokens(text: str, tokens: tuple[str, ...]) -> bool:
    hay = _nfkc(text)
    return bool(tokens) and all(t in hay for t in tokens)


def _filter_paper_rows(rows: list[tuple[int, str, str]], keyword: str):
    tokens = _keyword_tokens(keyword)
    if not tokens:
        return []
    return [r for r in rows if _matches_tokens(f"{r[1]}\n{r[2]}", tokens)]


def _find_papers_by_keyword(cfg, keyword: str) -> list[tuple[int, str, str]]:
    """按关键词（空格分词，所有词都出现在 title 或 source_key）模糊匹配试卷列表。"""
    return _filter_paper_rows(_all_paper_rows(cfg), keyword)


def _lookup_paper_rows(cfg, keyword: str) -> list[tuple[int, str, str]]:
    """按卷名/来源键子串查 exam_papers，返回全部命中的 (id, title, source_key)。

    --answers 的定位需要区分「0 份 / 1 份 / 多份」三种情况，故不能像旧版
    _lookup_paper_id 那样只返回唯一命中。
    """
    # LIKE 的通配符必须转义：卷名里出现 % 或 _（如「2025_一模」）会扩成通配，误命中别的卷
    escaped = keyword.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    conn = _connect_db(cfg)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, title, source_key FROM exam_papers "
                "WHERE title LIKE %s OR source_key LIKE %s ORDER BY id",
                (f"%{escaped}%", f"%{escaped}%"),
            )
            rows = [(int(r[0]), r[1] or "", r[2] or "") for r in cur.fetchall()]
    finally:
        conn.close()
    if rows:
        return rows
    # 素材名里的全角括号/下划线常与答案文件名（半角括号/连字符）不同
    # （如 `数学-初三(下)-...-35中-期末月考-试卷-答案.md` vs 库内 source_key），
    # LIKE 0 命中时退回分词匹配，避免唯一可定位的答案文件被报「没有匹配到试卷」。
    return _filter_paper_rows(_all_paper_rows(cfg), keyword)


def _lookup_paper_id(cfg, keyword: str) -> int | None:
    """唯一命中才返回 paper_id（保留给非 --answers 的旧调用点）。"""
    rows = _lookup_paper_rows(cfg, keyword)
    return rows[0][0] if len(rows) == 1 else None


def _papers_for_subject(cfg, subject_code: str) -> list[tuple[int, str, str, int]]:
    """同科全部试卷及实际卷内题数（不信任可能滞后的 question_count 列）。"""
    conn = _connect_db(cfg)
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT ep.id, ep.title, ep.source_key, "
                "(SELECT COUNT(*) FROM paper_questions pq WHERE pq.paper_id = ep.id) "
                "FROM exam_papers ep JOIN subjects s ON s.id = ep.subject_id "
                "WHERE s.code = %s ORDER BY ep.id",
                (subject_code,),
            )
            return [(int(r[0]), r[1] or "", r[2] or "", int(r[3] or 0))
                    for r in cur.fetchall()]
    finally:
        conn.close()


def _filter_add_candidates(rows, keyword: str):
    """--add 关键词筛选：空格分词（NFKC）、所有词都命中 title 或 source_key。"""
    tokens = _keyword_tokens(keyword)
    if not tokens:
        return []
    return [r for r in rows if _matches_tokens(f"{r[1]}\n{r[2]}", tokens)]


def _resolve_add_target(args, cfg) -> int | None:
    """--add 目标试卷：同科查询 → 关键词筛选 → 多命中终端选择 → y 确认。

    返回目标 paper_id；取消/失败返回 None。--dry-run 只解析打印、不要求确认；
    多命中在非交互终端/--dry-run 下直接报错退出（不猜）。
    """
    rel = getattr(args, "_resolved_rel", None)
    if not rel:
        print("[ERROR] 未能解析出新自建题，无法定位追加目标", flush=True)
        return None
    subject_code = subject_code_for_parts(Path(rel).parts, default=None)
    if not subject_code:
        print(f"[ERROR] 无法从路径推导新自建题学科：{rel}（路径首段须为学科名）",
              flush=True)
        return None
    try:
        rows = _papers_for_subject(cfg, subject_code)
    except Exception as exc:
        print(f"[ERROR] 查询 {subject_code} 试卷失败：{exc}", flush=True)
        return None
    cands = _filter_add_candidates(rows, args.add)
    if not cands:
        print(f"[ERROR] --add「{args.add}」没有匹配到 {subject_code} 学科的试卷"
              f"（关键词需全部出现在 title/source_key 中）", flush=True)
        return None

    if len(cands) == 1:
        chosen = cands[0]
        print(f"[匹配] --add「{args.add}」→ 试卷 #{chosen[0]} "
              f"{_paper_label(chosen[1], chosen[2])}（当前 {chosen[3]} 题）", flush=True)
    else:
        print(f"[匹配] --add「{args.add}」命中 {len(cands)} 份试卷：", flush=True)
        for i, (pid, title, sk, cur) in enumerate(cands, 1):
            print(f"  {i}. #{pid} {_paper_label(title, sk)}  当前 {cur} 题", flush=True)
        if args.dry_run or not sys.stdin.isatty():
            print("[ERROR] 非交互终端无法选择，请用更精确的 --add 关键词；"
                  "或在交互终端运行", flush=True)
            return None
        chosen = None
        while True:
            print(f"输入编号 1-{len(cands)}（直接回车取消）› ", end="", flush=True)
            raw = (sys.stdin.readline() or "").strip()
            if not raw:
                print("[取消] 未选择试卷，未做任何改动", flush=True)
                return None
            if raw.isdigit() and 1 <= int(raw) <= len(cands):
                chosen = cands[int(raw) - 1]
                break
            print(f"请输入 1–{len(cands)} 之间的编号", flush=True)

    pid, title, sk, cur = chosen
    if args.dry_run:
        print(f"[dry-run] 将追加到试卷 #{pid} {_paper_label(title, sk)}"
              f"（当前 {cur} 题）；跳过确认与入库", flush=True)
        return pid
    if not sys.stdin.isatty():
        print("[ERROR] 非交互终端无法确认追加，未做任何改动", flush=True)
        return None
    print(f"[确认] 将把自建题「{Path(rel).name}」追加到试卷 #{pid}："
          f"{_paper_label(title, sk)}", flush=True)
    print(f"        source_key={sk}，当前 {cur} 题", flush=True)
    print("        确认追加？ y=确认 / 其他=取消 › ", end="", flush=True)
    ans = (sys.stdin.readline() or "").strip().lower()
    if ans not in ("y", "yes"):
        print("[取消] 未追加，未做任何改动", flush=True)
        return None
    return pid


def _lookup_paper_question_numbers(cfg, paper_id: int) -> list[int]:
    """按卷面顺序读取 answer importer 使用的 question_no 清单。"""
    import pymysql

    conn = pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT question_no FROM ("
                " SELECT DISTINCT pq.question_no, pq.group_order, q.sub_no"
                " FROM paper_questions pq"
                " JOIN questions q ON q.id=pq.question_id"
                " WHERE pq.paper_id=%s"
                ") t ORDER BY group_order, sub_no, question_no",
                (paper_id,),
            )
            return [int(row[0]) for row in cur.fetchall()]
    finally:
        conn.close()


# 答案文件名 → 试卷名：与 answer_merger._answer_name_variants（试卷 → 答案名）
# 互为反向，后缀表同源、最长优先剥一次。
_ANSWER_SUFFIXES = ("（答案）", "(答案)", "-答案", "_答案", "答案")


def _strip_answer_suffix(name: str) -> str:
    """答案文件名去掉「答案」类后缀，得到用于定位试卷的关键词。"""
    for mark in _ANSWER_SUFFIXES:
        if name.endswith(mark) and len(name) > len(mark):
            return name[: -len(mark)]
    return name


def _paper_label(title: str, source_key: str) -> str:
    """候选卷的可读标签：同名卷必须带上素材原名才能区分。"""
    leaf = (source_key or "").rstrip("/").rsplit("/", 1)[-1]
    return title if leaf in ("", title) else f"{title}（来源：{leaf}）"


_ANSWER_SEARCH_SUFFIXES = (".md", ".jsonl", ".pdf")
_ANSWER_NAME_MARKERS = ("答案", "题解", "解题")


def _downloads_dir() -> Path:
    """用户下载目录：LLM 生成的答案 md 常落在这里。"""
    return Path.home() / "Downloads"


def _answer_candidate_roots(cfg) -> list[tuple[Path, bool]]:
    """答案文件候选目录（靠前者优先；同 stem 的 md/pdf 只留靠前那份）。"""
    return [
        (Path(cfg.output_dir) / "answers", False),
        (_downloads_dir(), False),
        (Path.cwd(), False),
        (Path(cfg.input_dir), True),
    ]


def _find_answer_files(cfg, keywords: list[str]) -> list[Path]:
    """按关键词（空格分词、所有词都命中文件名）在候选目录找答案文件。"""
    token_sets = [tokens for k in keywords if (tokens := _keyword_tokens(k))]
    if not token_sets:
        return []
    best: dict[str, tuple[int, Path]] = {}
    for prio, (root, recursive) in enumerate(_answer_candidate_roots(cfg)):
        if not root.is_dir():
            continue
        try:
            paths = root.rglob("*") if recursive else root.iterdir()
            for path in paths:
                if not path.is_file() or path.suffix.lower() not in _ANSWER_SEARCH_SUFFIXES:
                    continue
                if recursive and not any(m in _nfkc(path.name) for m in _ANSWER_NAME_MARKERS):
                    continue
                if not any(_matches_tokens(path.name, tokens) for tokens in token_sets):
                    continue
                key = _nfkc(path.stem)
                if key not in best or prio < best[key][0]:
                    best[key] = (prio, path)
        except OSError:
            continue
    return sorted((p for _, p in best.values()), key=lambda p: (p.name, str(p)))


def _select_answer_file(files: list[Path], keyword: str) -> Path | None:
    """唯一命中直接返回；多份时列出来让用户选；非交互终端直接报错。"""
    if len(files) == 1:
        print(f"[解析] 答案关键词「{keyword}」→ {files[0]}", flush=True)
        return files[0]
    print(f"[匹配] 关键词「{keyword}」命中 {len(files)} 份答案文件，请选择：", flush=True)
    for i, path in enumerate(files, 1):
        print(f"  {i}. {path}", flush=True)
    if not sys.stdin.isatty():
        print("[ERROR] 非交互终端无法选择，请直接给 --answers <答案文件路径>。",
              flush=True)
        return None
    ans = input("输入序号选择（直接回车取消）› ").strip()
    if not ans.isdigit() or not (1 <= int(ans) <= len(files)):
        print("[取消] 未选择答案文件，未做任何改动", flush=True)
        return None
    return files[int(ans) - 1]


def _resolve_answers_keyword(cfg, keyword: str, paper_id: int | None = None
                             ) -> tuple[Path, int] | None:
    """--answers 给关键词（非文件路径）：模糊匹配试卷列表，多份让用户选，
    再按选中试卷的素材名找对应答案文件（output/answers / ~/Downloads / 素材目录）。
    """
    stripped = Path(keyword).stem if Path(keyword).suffix.lower() in _ANSWER_SEARCH_SUFFIXES \
        else keyword
    stripped = _strip_answer_suffix(stripped)

    if paper_id is not None:
        row = _paper_row_by_id(cfg, paper_id)
        if row is None:
            print(f"[ERROR] --paper-id {paper_id} 在 exam_papers 中不存在。", flush=True)
            return None
        papers = [row]
    else:
        papers = _find_papers_by_keyword(cfg, stripped)
        if not papers:
            print(f"[ERROR] 关键词「{keyword}」没有匹配到试卷。", flush=True)
            print("  换个关键词（空格分词、所有词都要出现在卷名/素材路径里），"
                  "或直接给 --answers <答案文件路径> / --paper-id。", flush=True)
            return None

    if len(papers) == 1:
        chosen = papers[0]
        print(f"[匹配] 关键词「{keyword}」→ 试卷 #{chosen[0]} "
              f"{_paper_label(chosen[1], chosen[2])}", flush=True)
    else:
        print(f"[匹配] 关键词「{keyword}」命中 {len(papers)} 份试卷：", flush=True)
        for i, (pid, title, source_key) in enumerate(papers, 1):
            print(f"  {i}. #{pid} {_paper_label(title, source_key)}", flush=True)
        if not sys.stdin.isatty():
            print("[ERROR] 非交互终端无法选择，请用 --paper-id 指定；或在终端交互运行。",
                  flush=True)
            return None
        ans = input("输入序号选择（直接回车取消）› ").strip()
        if not ans.isdigit() or not (1 <= int(ans) <= len(papers)):
            print("[取消] 未选择试卷，未做任何改动", flush=True)
            return None
        chosen = papers[int(ans) - 1]

    leaf = (chosen[2] or "").rstrip("/").rsplit("/", 1)[-1] or chosen[1]
    files = _find_answer_files(cfg, [leaf])
    if not files:
        print(f"[ERROR] 试卷 #{chosen[0]} {_paper_label(chosen[1], chosen[2])} "
              f"没有找到对应答案文件（关键词：「{leaf}」）。", flush=True)
        print("  请把答案文件放到 output/answers/ 或 ~/Downloads，"
              "或直接给 --answers <答案文件路径>。", flush=True)
        return None
    path = _select_answer_file(files, keyword)
    if path is None:
        return None
    return path, chosen[0]


def _resolve_answers_paper(cfg, args, path: Path) -> tuple[int | None, str]:
    """--answers 专用：按答案文件名定位试卷，返回 (paper_id, 匹配依据)。

    用户只知道卷名、不知道 paper_id，所以从文件名（去「答案」后缀）模糊查
    exam_papers 的 title/source_key。三种命中分别处理：
      1 份 → 打印是哪份卷，让用户确认；
      多份 → 编号列出让用户选；
      0 份 → 提示把文件名改成合适的试卷名，或用 --paper-id 指定。
    非交互终端不猜、也不静默写入，引导用户用 --paper-id 或在终端运行。
    """
    if args.paper_id is not None:
        return args.paper_id, "显式 --paper-id"
    keyword_pid = getattr(args, "_keyword_paper_id", None)
    if keyword_pid is not None:
        return keyword_pid, "关键词匹配试卷"

    keyword = _strip_answer_suffix(path.stem)
    rows = _lookup_paper_rows(cfg, keyword)
    basis = f"文件名「{keyword}」"

    if not rows:
        print(f"[ERROR] 通过文件名「{keyword}」没有匹配到试卷。", flush=True)
        print("  请把答案文件名改成合适的试卷名（如「2026 西城 初三 期末-答案.md」），"
              "或用 --paper-id 指定卷。", flush=True)
        return None, basis

    if len(rows) > 1:
        print(f"[匹配] {basis} 命中 {len(rows)} 份试卷：", flush=True)
        for i, (pid, title, source_key) in enumerate(rows, 1):
            print(f"  {i}. #{pid} {_paper_label(title, source_key)}", flush=True)
        if not sys.stdin.isatty():
            print("[ERROR] 非交互终端无法选择，请用 --paper-id 指定；或在终端交互运行。",
                  flush=True)
            return None, basis
        ans = input("输入序号选择（直接回车取消）› ").strip()
        if not ans.isdigit() or not (1 <= int(ans) <= len(rows)):
            print("[取消] 未选择试卷，未做任何改动", flush=True)
            return None, basis
        chosen = rows[int(ans) - 1]
        return chosen[0], f"{basis} → 选择 #{chosen[0]}"

    pid, title, source_key = rows[0]
    label = _paper_label(title, source_key)
    if not sys.stdin.isatty():
        print(f"[ERROR] {basis} 唯一命中试卷 #{pid} {label}，但非交互终端无法确认。",
              flush=True)
        print(f"  请用 --paper-id {pid} 明确指定；或在终端交互运行确认。", flush=True)
        return None, basis
    print(f"[匹配] {basis} → 试卷 #{pid} {label}", flush=True)
    ans = input("确认导入该卷？y=确认 / 其他=取消 › ").strip().lower()
    if ans not in ("y", "yes"):
        print("[取消] 未确认，未做任何改动", flush=True)
        return None, basis
    return pid, f"{basis} → 确认 #{pid}"


def _pdf_paper_id(cfg, args, pdf: Path) -> tuple[int | None, str]:
    """PDF 与 .md 共用同一套按文件名定位逻辑。"""
    return _resolve_answers_paper(cfg, args, pdf)


def _pdf_answer_md(cfg, pdf: Path) -> tuple[Path, Path]:
    """答案 PDF → (转换后的 md, 素材相对路径)；md 已存在则直接复用，零 API 调用。"""
    try:
        rel = pdf.relative_to(cfg.input_dir).with_suffix("")
    except ValueError:
        raise ValueError(
            f"答案 PDF 不在素材目录 {cfg.input_dir} 下：{pdf}；"
            "试卷定位依赖素材目录结构，请把文件放进素材目录或用 --paper-id 指定卷"
        )
    md_path = cfg.output_dir / "md" / rel / f"{rel.name}.md"
    if md_path.exists():
        print(f"[convert] 复用已转换的答案 md：{md_path}", flush=True)
        return md_path, rel
    from convert import Converter, MineruRunner, token_problem_message
    from scanner import Material

    problem = token_problem_message(cfg.mineru_token)
    if problem:
        raise ValueError(problem)
    runner = MineruRunner(cfg.mineru_bin, cfg.mineru_timeout, cfg.mineru_token, model="vlm")
    Converter(runner, cfg.output_dir / "md").convert(
        Material(kind="pdf", source_dir=pdf.parent, rel_path=rel, input_paths=[pdf])
    )
    if not md_path.exists():
        raise ValueError(f"MinerU 转换完成但未生成答案 md：{md_path}")
    return md_path, rel


def _run_pdf_answers(args, pdf: Path, importer_main) -> int:
    """PDF 答案：转换 → 学科策略提取 → answer_importer --doc 回写。"""
    from answer_extract_cli import main as extract_main
    from subject_codes import subject_code_for_path

    pdf = pdf.resolve()  # 相对路径也能算 material.rel_path 与 md 落点
    cfg = RefineryConfig.from_env()
    # 先定卷再转换：定位失败时不浪费 MinerU 调用
    paper_id, basis = _pdf_paper_id(cfg, args, pdf)
    if paper_id is None:
        return 2  # 定位失败的具体提示已由 _resolve_answers_paper 打印
    print(f"[匹配] 依据={basis} → paper_id={paper_id}", flush=True)

    try:
        question_numbers = _lookup_paper_question_numbers(cfg, paper_id)
    except Exception as exc:
        print(
            f"[ERROR] 读取试卷 #{paper_id} 题号失败："
            f"{type(exc).__name__}: {exc}",
            flush=True,
        )
        return 2
    if not question_numbers:
        print(f"[ERROR] 试卷 #{paper_id} 没有可回写的题号，已停止", flush=True)
        return 2

    try:
        md_path, rel = _pdf_answer_md(cfg, pdf)
    except ValueError as e:
        print(f"[ERROR] {e}", flush=True)
        return 2
    subject = subject_code_for_path(rel, default="")
    if not subject:
        print(f"[ERROR] 无法从 {rel} 识别学科，无法选答案提取策略；"
              "请把答案 PDF 放到标准学科目录下。", flush=True)
        return 2

    doc = cfg.output_dir / "answers" / f"{pdf.stem}.md"
    # 不传 --dry-run：answer_extract_cli 在写文档前就 return，importer 会无文件可读
    rc = extract_main([
        "--input-dir", str(md_path.parent), "--file", md_path.stem,
        "--subject", subject, "--out", str(doc),
        "--question-numbers", ",".join(map(str, question_numbers)),
    ])
    if rc not in (None, 0):
        print(f"[ERROR] 答案提取失败（返回 {rc}），已停止", flush=True)
        return rc
    argv = ["--doc", str(doc), "--paper-id", str(paper_id)]
    if not args.dry_run:
        argv += ["--apply", "--yes"]
    return importer_main(argv)


def _answers_file_entry(args):
    """第 6 步（--answers 指定文件）：.jsonl 走 --records，.md 走 --doc，
    .pdf 先转 md → 按学科策略提取答案文档 → 再走 --doc。

    .md / .pdf 都按答案文件名定位试卷（见 _resolve_answers_paper）；
    .jsonl 记录自带 question_id / 试卷+题号，无需定位卷。
    """
    def run(_argv=None) -> int:
        from answer_importer_cli import main as importer_main

        raw = str(args.answers)
        path = Path(raw).expanduser()
        if not path.exists():
            if "/" in raw or "\\" in raw or raw.startswith(("~", ".")):
                print(f"[ERROR] --answers 文件不存在：{path}", flush=True)
                return 2
            resolved = _resolve_answers_keyword(
                RefineryConfig.from_env(), raw, paper_id=args.paper_id)
            if resolved is None:
                return 2
            path, pid = resolved
            args._keyword_paper_id = pid
        if path.suffix.lower() == ".pdf":
            return _run_pdf_answers(args, path, importer_main)
        is_jsonl = path.suffix.lower() == ".jsonl"
        argv = ["--records", str(path)] if is_jsonl else ["--doc", str(path)]
        if is_jsonl:
            if args.paper_id is not None:
                print("[提示] .jsonl 记录自带定位（question_id / 试卷+题号），"
                      f"--paper-id {args.paper_id} 已忽略", flush=True)
        else:
            pid, basis = _resolve_answers_paper(RefineryConfig.from_env(), args, path)
            if pid is None:
                return 2
            print(f"[匹配] 依据={basis} → paper_id={pid}", flush=True)
            argv += ["--paper-id", str(pid)]
        if not args.dry_run:
            argv += ["--apply", "--yes"]
        return importer_main(argv)
    return run


def _scan_entry(args):
    """识别问题扫描：按本次范围（学科 + 卷名子串）扫已提取的 jsonl。"""
    def _run(_argv) -> int:
        from recognition_scan import run as scan_run
        source = _resolved_source(args)
        issues = scan_run(args.subject or getattr(args, "_resolved_subject", None) or "物理",
                          None if source else args.file,
                          write=not args.dry_run,
                          sources={source} if source else None,
                          # 任何重建（重抽/重发布/重转）都会让该卷旧 issue 快照失效；
                          # 只有 --redo 传 redo 会让 --re-extract --re-publish 后
                          # 旧 pending/resolved 记录一直留在清单里（燕山 2026 实测）。
                          redo=bool(args.redo or args.reconvert
                                    or args.re_extract or args.re_publish))
        args._scanned_sources = {i["source"] for i in issues}
        if args.dry_run:
            for it in issues:
                print(f"[issue] {it['source'][:24]} 题{it['group_order']} {it['kind']}："
                      f"{'；'.join(it['reasons'])}", flush=True)
        return 0
    return _run


def _fix_entry(args):
    """人工补题：先处理扫描到的问题，再让用户主动点名重录（不依赖扫描）。"""
    def _run(_argv) -> int:
        import sys

        from manual_fix import review_by_numbers, review_pending

        sources = getattr(args, "_scanned_sources", None)
        if args.dry_run:
            if sources:
                print(f"[dry-run] {len(sources)} 份卷存在待补题；正式执行时会逐条确认", flush=True)
            print("[dry-run] 正式执行时还会问「还有哪道题要主动重录」", flush=True)
            return 0
        if args.skip_review or not sys.stdin.isatty():
            if sources:
                print(f"[提示] {len(sources)} 份卷有题目待人工确认；当前非交互终端，已跳过。",
                      flush=True)
                print("       唯一入口（录入后会自动问是否写库）：", flush=True)
                print("       python3 src/fix_question_cli.py --source <卷名>", flush=True)
            else:
                print("[done] 本次没有待人工处理的题", flush=True)
            return 0
        if sources:
            review_pending(sources=sources)
        # 扫描只报它认得出的结构问题；PDF→MD 阶段丢图/丢字它未必能发现
        # （2026-11-03 汇文题6 一张图没截出来）。所以每次都在交互终端里问一句
        # 「还有哪道题要主动重录」，用户可直接粘「材料+题干+选项+图片」整段。
        source = _resolved_source(args)
        review_by_numbers(
            args.subject or getattr(args, "_resolved_subject", None),
            None if source else args.file,
            sources={source} if source else None,
        )
        return 0
    return _run


def _answers_only(args) -> bool:
    """只给了 --answers、没给任何范围/重建参数 → 只做答案导入，不重跑整条管线。

    否则 `import_cli --answers x.md` 会按全库范围跑 convert/extract/publish/入库，
    还会进人工补题交互 —— 用户只是补答案时完全没必要，且代价很大。
    """
    if not args.answers:
        return False
    scope_keys = (args.file, args.files, args.subject, args.stage, args.term, args.year)
    rebuild = args.reconvert or args.re_extract or args.re_publish or args.redo
    return not any(scope_keys) and not rebuild


def _paper_data_counts(cfg, source: str) -> tuple[int, int]:
    """(该卷旧题数, 该卷考试作答数)：重导前给用户看清楚要删什么。"""
    import pymysql

    conn = pymysql.connect(
        host=cfg.db_host, port=cfg.db_port, user=cfg.db_user,
        password=cfg.db_pass, database=cfg.db_name, charset="utf8mb4",
        connect_timeout=5,
    )
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM questions WHERE source=%s", (source,))
            qn = int(cur.fetchone()[0])
            cur.execute(
                "SELECT COUNT(*) FROM exam_answers ea "
                "JOIN questions q ON q.id = ea.question_id WHERE q.source=%s",
                (source,))
            an = int(cur.fetchone()[0])
        return qn, an
    finally:
        conn.close()


def _confirm_reload(args) -> int | None:
    """返回 2 = 中止；None = 继续。非交互终端直接拒绝（防 CI 误删）。"""
    if not args.reload_paper or args.dry_run:
        return None
    if not sys.stdin.isatty():
        print("[ERROR] --reload-paper 会删除该卷旧题与考试作答，非交互终端不允许执行",
              flush=True)
        return 2
    source = Path(args.file or "").stem
    try:
        qn, an = _paper_data_counts(RefineryConfig.from_env(), source)
        detail = f"（{qn} 道旧题、{an} 条考试作答）"
    except Exception as exc:
        detail = f"（统计失败：{exc}）"
    print(f"\n[重导] 将删除「{source}」{detail}，再按 published 重新入库；不可恢复。")
    print("是否继续？ y=继续 / 直接回车=取消 › ", end="", flush=True)
    ans = (sys.stdin.readline() or "").strip().lower()
    if ans not in ("y", "yes"):
        print("[取消] 未做任何改动", flush=True)
        return 2
    return None


def chinese_stage_specs(args, resolved_rel: str) -> list[tuple[str, list[str]]]:
    """古诗文课本导入的子阶段 [(stage_key, argv)]；dry-run 只跑 toc 预览。"""
    book = resolved_rel
    specs: list[tuple[str, list[str]]] = []
    if not args.skip_toc:
        argv = ["--toc", "--book", book]
        if args.dry_run:
            argv.append("--dry-run")
        specs.append(("toc", argv))
    if args.dry_run:
        return specs
    if not args.skip_extract:
        argv = ["--extract", "--book", book]
        if args.limit:
            argv += ["--limit", str(args.limit)]
        offset = getattr(args, "offset", None)
        if offset is not None:
            argv += ["--offset", str(offset)]
        specs.append(("extract", argv))
    if not args.skip_load:
        argv = ["--load", "--book", book]
        if args.overwrite_existing:
            argv.append("--overwrite-existing")
        specs.append(("load", argv))
    return specs


def _execute_chinese_passages(args) -> int:
    cfg = RefineryConfig.from_env()
    print(f"=== import_cli 古诗文课本导入{' (dry-run)' if args.dry_run else ''} ===", flush=True)
    rc = _resolve_file(args, cfg)
    if rc is not None:
        return rc
    resolved = getattr(args, "_resolved_rel", None)
    if not resolved:
        print("[ERROR] 未能解析出唯一课本目录", flush=True)
        return 2
    specs = chinese_stage_specs(args, resolved)
    labels = {"toc": "1/3 目录识别（deepseek-flash）",
              "extract": "2/3 正文/字词/译文提取与自检（deepseek-flash）",
              "load": "3/3 入库 chinese_passages"}
    for key, argv in specs:
        label = labels[key]
        print(f"=== {label} ===", flush=True)
        print(f"    argv: {' '.join(argv)}", flush=True)
        code = chinese_textbook_main(argv)
        if code not in (None, 0):
            print(f"[ERROR] {label} 返回 {code}，已停止；后续阶段未执行", flush=True)
            return code
    print("=== 完成 ===", flush=True)
    return 0


def _execute(args) -> int:
    """按 args 里的范围跑完整管线（单卷/单批）。"""
    if getattr(args, "chinese_passages", False):
        return _execute_chinese_passages(args)
    answers_only = _answers_only(args)
    if args.self_built:
        # 自建卷是手工 md：没有 PDF 可转（也避免 MinerU token 拦截）；
        # 答案/思路/解析已在 md 里切好，不让 answer_backfill 再碰。
        args.skip_convert = True
        args.skip_answers = True
        print("=== 自建专题卷（--self-built）：跳过 convert 与答案回填 ===",
              flush=True)
    if args.add:
        # 追加模式：目标卷元数据不动（不写新卷 sidecar），也不重建板块映射；
        # 7/8/9 步的新 md 本地题号与入库偏移题号不一致，下方直接跳过。
        args.skip_meta = True
        args.skip_sections = True
        print(f"=== 自建题追加模式（--add「{args.add}」）：跳过元数据/板块映射/人工补题 ===",
              flush=True)
    if args.preview:
        # --preview：只跑 convert（必要时生成 md）+ extract --dry-run（打印切题），
        # 其余阶段全关；不调 LLM、不写库。
        args.skip_publish = args.skip_meta = args.skip_load = args.skip_answers = True
        args.skip_review = True
        args._preview = True
        print("=== 预览切题（convert → extract --dry-run；不入库、不调 LLM）===", flush=True)
    if args.fix_only:
        # 只补题：把前 6 步全关掉（含 MinerU 转换、切题、入库），
        # 只留第 7/8/9 步 —— 与手写那串 --skip-* 完全等价，没有额外分支逻辑。
        args.skip_convert = args.skip_extract = args.skip_publish = True
        args.skip_meta = args.skip_load = args.skip_answers = True
        print("=== 只补题（跳过 convert/extract/publish/入库/答案回填）===", flush=True)
    if answers_only:
        # 把前 5 步与 7/8/9 步关掉，只保留第 6 步
        args.skip_convert = args.skip_extract = args.skip_publish = True
        args.skip_meta = args.skip_load = args.skip_review = True
        # 只导答案时不涉及范围参数，进度里不要再提 --file/--subject 之类
        print("=== 只导入答案（按答案文件名定位试卷，不重跑转换/切题/入库）"
              f"{' dry-run' if args.dry_run else ''} ===", flush=True)
    scope = scope_from_args(args)
    if not answers_only:
        print(f"=== import_cli：范围 {describe(scope)} "
              f"{'(dry-run)' if args.dry_run else ''} ===", flush=True)

    # 入口解析：把 --file 关键词在「当前维度范围」里解析成一份素材。
    # 0 命中就说清没命中什么（直接退出，不跑 9 步），多命中就让人选一份；
    # 解析完 args._resolved_rel 记录精确素材路径，后续各阶段用 --file-exact /
    # --materials-exact 与精确 source 收窄，不再把完整路径重新拆成关键词。
    resolve_rc = _resolve_file(args, RefineryConfig.from_env())
    if resolve_rc is not None:
        return resolve_rc

    if args.add and not args.skip_load:
        add_pid = _resolve_add_target(args, RefineryConfig.from_env())
        if add_pid is None:
            return 2
        args._add_paper_id = add_pid
        args._resolved_paper_id = add_pid

    reload_rc = _confirm_reload(args)
    if reload_rc is not None:
        return reload_rc

    # 重转卷时是否清理旧补题，要等 extract 跑完才知道：只有「重抽后已经恢复」的题
    # 才作废旧补题；仍缺题的补录必须保留（上次在切题前无差别丢弃，导致 Q20 重录丢失）。
    rebuild = args.reconvert or args.re_extract or args.redo

    stages = []
    if not args.skip_convert:
        stages.append(("1/9 convert（素材 → md）", convert_main, convert_argv(args)))
    if not args.skip_extract:
        stages.append(("2/9 extract（md → cards/questions + LLM 标注）", extract_main, extract_argv(args)))
    if not args.skip_publish:
        stages.append(("3/9 publish（图片物化 + 路径改写）", publish_main, publish_argv(args)))
    # 卷面元数据 sidecar：文件名缺区县/学校时从 md 首屏补，写 output/meta/<卷>.json
    # 试卷才需要（教材卡不入 exam_papers）；--cards-only 时跳过避免空跑
    if not args.skip_meta and not args.cards_only:
        stages.append(("4/9 试卷元数据（卷面 → output/meta sidecar）",
                       paper_meta_main, meta_argv(args)))
    if not args.skip_load:
        if args.add and args.dry_run:
            print("[dry-run] 跳过入库阶段：dry-run 不产出 published JSONL", flush=True)
        else:
            label = (f"5/9 db_loader（追加到试卷 #{args._add_paper_id}，增量）"
                     if args.add else "5/9 db_loader（published → MySQL，增量）")
            stages.append((label, db_loader_main, load_argv(args)))
    # 数学中考模型标签：入库后对本卷未打标的题增量打标（新题/重灌重建后的题
    # model_tagged_at 为 NULL 才会命中）。只在真正写库时跑；失败不阻断后续阶段。
    if (not args.cards_only and not answers_only and not getattr(args, "_preview", False)
            and not args.dry_run and not args.skip_load and not args.skip_model_tags
            and _resolved_subject_is_math(args)):
        stages.append(("5.5/9 数学中考模型打标（只补未打标）",
                       _model_tags_entry(args), []))
    # 答案回填必须在入库之后（要按 source_key 反查 paper_id）；--skip-load 时无从查起。
    # --answers 是用户显式给的答案/解析文件：不依赖 md 里的答案段，也不受 --skip-load 限制
    if args.answers:
        label = ("答案/解析导入（--answers 指定文件）" if answers_only
                 else "6/9 答案/解析导入（--answers 指定文件）")
        stages.append((label, _answers_file_entry(args), []))
    elif not args.skip_answers and not args.cards_only and not args.skip_load:
        stages.append(("6/9 答案回填（试卷 md → questions.answer）", _answers_entry(args), []))
    # 语文板块映射构建：要在入库（拿到 paper_id）与答案回填之后。只重建本卷；
    # dry-run / --skip-load 不碰库，预览与教材卡（cards_only）不适用，可 --skip-sections 跳过。
    if (not args.cards_only and not answers_only and not getattr(args, "_preview", False)
            and not args.dry_run and not args.skip_load and not args.skip_sections
            and _resolved_subject_is_chinese(args)):
        stages.append(("6.5/9 板块映射构建（语文卷 → 三张映射表）", _section_map_entry(args), []))
    # 识别问题扫描：缺号 / 被吞 / 内容不完整 / 前后题合并 / 卷首页脚被当题，
    # 落 output/recognition_issues.jsonl，供 src/fix_question_cli.py 逐条人工确认
    # （不阻塞入库，可随时补跑）
    if (not args.cards_only and not answers_only and not getattr(args, "_preview", False)
            and not getattr(args, "add", None)):
        stages.append(("7/9 识别问题扫描（缺号/被吞/内容不完整/前后题合并/噪声题）",
                       _scan_entry(args), []))
        # 扫完直接引导人工补题：交互终端下会逐条问，非交互（CI/管道）只打印命令，
        # 避免 CI 卡在 input() 上。补完的内容在 output/manual_fixes/，
        # 用 src/apply_fixes_cli.py --apply 统一写库。
        stages.append(("8/9 人工补题（逐条确认，可跳过）", _fix_entry(args), []))
        # 补完就地入库：先跑一遍预览，TTY 下问一次 y 才写
        stages.append(("9/9 补题入库（预览后确认）", _apply_entry(args), []))

    try:
        for label, fn, sub_argv in stages:
            print(f"=== {label} ===", flush=True)
            if sub_argv:
                print(f"    argv: {' '.join(sub_argv)}", flush=True)
            rc = fn(sub_argv)
            # 子 CLI 出错时是「return 2」而不是抛异常（如 MinerU token 过期）；
            # 不能忽略返回值，否则会带着半截数据继续跑后面的阶段。
            if rc not in (None, 0):
                print(f"[ERROR] {label} 返回 {rc}，已停止；后续阶段未执行", flush=True)
                return rc
            # extract 之后才判定旧补题是否过时：重抽恢复的作废，仍缺题的保留，
            # 让第 9 步能写库（--redo 与首次导入得到同样的结果）。
            if rebuild and args.file and not args.dry_run and label.startswith("2/9 extract"):
                from manual_fix import discard_fixes_for_source
                source = _resolved_source(args)
                n = (discard_fixes_for_source(source, exact=True)
                     if source else discard_fixes_for_source(args.file))
                if n:
                    print(f"[rebuild] 该题已重抽恢复，旧补题记录作废（移入 _discarded/）："
                          f"{n} 条", flush=True)
    except KeyboardInterrupt:
        print("\n[中断] 已停止；已完成阶段有 checkpoint，重跑同一命令即可继续",
              flush=True)
        return 130
    except Exception as e:  # 子 CLI 的异常向上抛：立即停，不带着半截数据继续
        print(f"\n[ERROR] 阶段失败：{e}", flush=True)
        print("已完成的阶段有 checkpoint，修复后重跑同一命令即可", flush=True)
        return 1

    print("=== 完成 ===", flush=True)
    return 0


def _file_keywords(args) -> list[str]:
    """--files 拆成关键字列表（兼容中文逗号）。"""
    raw = (args.files or "").replace("，", ",")
    return [k.strip() for k in raw.split(",") if k.strip()]


def _write_preview_log(recs: list[dict], scope: list[str]) -> Path | None:
    """把本次待写入清单写到 output/apply_preview.log（覆盖写，只保留最近一次）。"""
    try:
        out_dir = Path(__file__).resolve().parents[1] / "output"
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / "apply_preview.log"
        lines = [f"[{datetime.now():%Y-%m-%d %H:%M:%S}] 范围: {' '.join(scope) or '全部学科'}"
                 f" · 待写入 {len(recs)} 条"]
        for rec in recs:
            lines.append(f"  {rec.get('source', '?')}  题{rec.get('group_order', '?')}"
                         f"  （{rec.get('_file', '')}）")
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"[日志] 清单已存到 {path}（看不清屏幕就打开它）", flush=True)
        return path
    except OSError as exc:                      # 日志失败绝不能挡住写库流程
        print(f"[WARN] 写预览日志失败：{exc}", flush=True)
        return None


def _apply_entry(args):
    """把第 7 步补的题写进库：先预览，交互终端下确认一次才真写。

    闸门同时看两种记录：还没写库的（pending）**和**写过后被重导冲掉的（needing_replay）。
    只看前者会漏掉「补过、后来又没了」的题，用户不额外跑命令就永远救不回来。
    """
    def _run(_argv) -> int:
        from apply_fixes import needing_replay, pending_records, run as apply_run

        source = _resolved_source(args)
        exact_sources = {source} if source else None
        recs = pending_records(
            args.subject, None if source else args.file, sources=exact_sources)
        lost = needing_replay(
            args.subject, None if source else args.file, sources=exact_sources)
        if not recs and not lost:
            print("[补题] 已是最新：没有待写入、也没有丢失的补题", flush=True)
            return 0

        scope = []
        if args.subject:
            scope += ["--subject", args.subject]
        if source:
            scope += ["--source-exact", source]
        elif args.file:
            scope += ["--source", args.file]
        head = f"{len(recs)} 条待写入"
        if lost:
            head += f"，另有 {len(lost)} 条被重导冲掉需重放"
        print(f"[补题] {head}，先预览：", flush=True)
        apply_run(["--dry-run"] + scope, via_pipeline=True)
        # 终端可能滚动或被别的程序接管输出，把清单同时落一份文件，随时可查
        log_path = _write_preview_log(recs + lost, scope)
        if args.dry_run:
            return 0
        if args.skip_review or not sys.stdin.isatty():
            print("       这一步会在下次运行同一条导入命令时自动再问一次"
                  "（非交互终端下不写库）", flush=True)
            return 0

        print("\n是否现在写入题库？ y=写入 / 直接回车=暂不写 › ", end="", flush=True)
        ans = (sys.stdin.readline() or "").strip().lower()
        if ans not in ("y", "yes"):
            # 把清单再贴一遍：预览可能已经滚上去，这里是屏幕上最后的记录
            print(f"[跳过] 未写库，本次未写入的 {len(recs) + len(lost)} 条：", flush=True)
            for rec in (recs + lost)[:12]:
                label = rec.get("source", "?")
                if "202407-" in label:
                    label = label.split("202407-", 1)[1]
                print(f"       {label}  题{rec.get('group_order', '?')}", flush=True)
            if len(recs) + len(lost) > 12:
                print(f"       …另有 {len(recs) + len(lost) - 12} 条", flush=True)
            print("       补题记录仍在 output/manual_fixes/；"
                  "重新运行同一条导入命令会再问一次", flush=True)
            return 0
        return apply_run(["--apply"] + scope, via_pipeline=True)
    return _run


def main(argv=None) -> int:
    """入口：一次 Ctrl+C 必须整体停下（含 --files 批量）。"""
    from cli_ui import install_interrupt_handler

    install_interrupt_handler()
    try:
        return _main(argv)
    except KeyboardInterrupt:
        print("\n[中断] 已停止", flush=True)
        return 130


def _main(argv=None) -> int:
    args = parse_args(argv)
    keywords = _file_keywords(args)
    if not keywords:
        return _execute(args)

    rc = 0
    for idx, kw in enumerate(keywords, 1):
        sub = copy.copy(args)
        sub.file = kw
        sub.files = None
        print(f"\n=== [批量 {idx}/{len(keywords)}] {kw} ===", flush=True)
        code = _execute(sub)
        if code in (130, -2):          # Ctrl+C：整批停下，别再问下一份
            print(f"[中断] 已在「{kw}」停止，剩余 {len(keywords) - idx} 份未处理",
                  flush=True)
            return 130
        if code not in (None, 0):
            rc = code
            print(f"[WARN] {kw} 返回 {code}，继续处理下一份", flush=True)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
