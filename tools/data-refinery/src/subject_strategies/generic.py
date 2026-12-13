"""通用策略：A–D 四项、无材料归属，答案复用 question_splitter 的整卷切分与对齐。

禁止把它当「未登记学科的兜底」——get_strategy 不认未登记 code。

答案提取也在本文件（2026-10-30 并入）：数学 / 物理 / 化学 / 道法 / 英语都用这一份实现
（与主管线 extract 行为一致），将来单科要定制答案规则就在自己文件里覆盖
`answers` / `extract_answers`，不影响其他学科。
"""

from pathlib import Path

from answer_blocks import AnswerLine, AnswerParseResult, AnswerQuestion
from question_splitter import (
    is_answer_keyword,
    is_main_stem,
    split_options,
    split_page_result,
)
from subject_strategies.types import ExtractedAnswer, MaterialPolicy, NO_MATERIAL


def _issue_detail(issue) -> dict:
    return {
        "code": issue.code,
        "severity": issue.severity,
        "message": issue.message,
        "question_no": issue.question_no,
        "line_start": issue.line_start,
        "line_end": issue.line_end,
        "excerpt": issue.excerpt,
    }


def extract_generic_answers(text: str, md_path: Path,
                            strategy=None) -> list[ExtractedAnswer]:
    """整卷切分 → 取每题已对齐的答案（空答案原样留空，不猜）。

    `strategy` 必须与切题用的是同一个：某科一旦覆盖了 `split_options` /
    `material_policy`，答案按另一套切分对齐就会静默错位（题号对得上、内容对不上）。
    None 表示 generic（既有两参调用行为不变）。
    """
    result = split_page_result(text, md_path, strategy=strategy)
    parse_result = result.answer_result
    answers: list[ExtractedAnswer] = []
    for question in result.questions:
        details = [
            _issue_detail(issue)
            for issue in (parse_result.issues if parse_result else [])
            if issue.question_no == question.group_order
        ]
        answers.append(ExtractedAnswer(
            no=question.group_order,
            answer=(question.answer or "").strip(),
            approach=(question.approach or "").strip(),
            explanation=(question.explanation or "").strip(),
            content=(question.content or "").strip(),
            issues=[detail["message"] for detail in details],
            issue_details=details,
        ))
    if parse_result is not None:
        global_issues = [
            issue for issue in parse_result.issues if issue.question_no is None
        ]
        if global_issues:
            details = [_issue_detail(issue) for issue in global_issues]
            answers.append(ExtractedAnswer(
                no=0,
                issues=[detail["message"] for detail in details],
                issue_details=details,
            ))
    return answers


def extract_answers_with_numbers(
    text: str,
    md_path: Path,
    numbers: list[int],
    strategy,
) -> list[ExtractedAnswer]:
    """纯答案文件：用外部题号集合解析答案区，不创建题干。"""
    lines = text.splitlines()
    answer_index = next(
        (index for index, line in enumerate(lines) if is_answer_keyword(line)),
        None,
    )
    if answer_index is None:
        issue = {
            "code": "answer_region_missing",
            "severity": "error",
            "message": f"{md_path.name} 未找到参考答案段",
            "question_no": None,
            "line_start": None,
            "line_end": None,
            "excerpt": "",
        }
        return [ExtractedAnswer(
            no=0,
            issues=[issue["message"]],
            issue_details=[issue],
        )]

    questions = [
        AnswerQuestion(no=number, group_id=None)
        for number in sorted(set(numbers))
    ]
    answer_lines = [
        AnswerLine(line_no=index + 1, text=line)
        for index, line in enumerate(lines[answer_index:], start=answer_index)
    ]
    parse_result = strategy.parse_answers(
        answer_lines,
        questions,
        first_line_no=answer_index + 1,
    )
    by_no: dict[int, list] = {}
    for fragment in parse_result.fragments:
        by_no.setdefault(fragment.question_no, []).append(fragment)

    answers: list[ExtractedAnswer] = []
    for question in questions:
        fragments = by_no.get(question.no, [])
        details = [
            _issue_detail(issue)
            for issue in parse_result.issues
            if issue.question_no == question.no
        ]
        answers.append(ExtractedAnswer(
            no=question.no,
            answer="\n".join(
                fragment.text for fragment in fragments if fragment.text
            ).strip(),
            approach="\n\n".join(
                fragment.approach for fragment in fragments if fragment.approach
            ).strip(),
            explanation="\n\n".join(
                fragment.explanation for fragment in fragments
                if fragment.explanation
            ).strip(),
            issues=[detail["message"] for detail in details],
            issue_details=details,
        ))

    global_issues = [
        issue for issue in parse_result.issues if issue.question_no is None
    ]
    if global_issues:
        details = [_issue_detail(issue) for issue in global_issues]
        answers.append(ExtractedAnswer(
            no=0,
            issues=[detail["message"] for detail in details],
            issue_details=details,
        ))
    return answers


class BlockAnswerMixin:
    """generic 答案链：答案区统一走块解析。"""

    def parse_answers(
        self,
        answer_lines: list[AnswerLine],
        questions: list[AnswerQuestion],
        *,
        first_line_no: int,
        allow_group_headers: bool = True,
    ) -> AnswerParseResult:
        from answer_region import parse_answer_region

        return parse_answer_region(
            answer_lines, questions, first_line_no=first_line_no,
            allow_group_headers=allow_group_headers,
        )

    def extract_answers_with_numbers(
        self,
        text: str,
        md_path: Path,
        numbers: list[int],
    ) -> list[ExtractedAnswer]:
        return extract_answers_with_numbers(text, md_path, numbers, self)


class GenericStrategy(BlockAnswerMixin):
    code = "generic"
    supports_global_stem_chain = False

    def is_stem(self, line: str) -> tuple[bool, int | None]:
        return is_main_stem(line)

    def split_options(self, content: str) -> tuple[str, list[dict] | None]:
        return split_options(content)

    def split_bounds(self) -> tuple[int, int]:
        return (4, 4)

    def choice_bounds(self) -> tuple[int, int]:
        return (4, 4)

    def material_policy(self) -> MaterialPolicy:
        return NO_MATERIAL

    def split_material(self, content: str) -> tuple[str | None, str]:
        """题内材料切分：默认不切（数学/语文/英语/道法都无此形态）。2026-11-02。"""
        return (None, content)

    def extract_answers(self, text: str, md_path: Path) -> list[ExtractedAnswer]:
        return extract_generic_answers(text, md_path, strategy=self)


class NaturalScienceStrategy(BlockAnswerMixin):
    """数学/物理/化学/道法的默认行为：A–D 四项、无材料归属、答案走 generic。

    各科文件继承本类并指定 `code` —— 学科差异写在子类里（覆盖 `answers` 或
    `extract_answers`），没有差异就只声明归属，不复制逻辑。
    """

    code: str = ""
    supports_global_stem_chain = False
    answers = staticmethod(extract_generic_answers)

    def is_stem(self, line: str) -> tuple[bool, int | None]:
        return is_main_stem(line)

    def split_options(self, content: str) -> tuple[str, list[dict] | None]:
        return split_options(content)

    def split_bounds(self) -> tuple[int, int]:
        return (4, 4)

    def choice_bounds(self) -> tuple[int, int]:
        return (4, 4)

    def material_policy(self) -> MaterialPolicy:
        return NO_MATERIAL

    def split_material(self, content: str) -> tuple[str | None, str]:
        """题内材料切分：默认不切；物理/化学在各自文件覆盖。2026-11-02。"""
        return (None, content)

    def extract_answers(self, text: str, md_path: Path) -> list[ExtractedAnswer]:
        # 把 self 当 strategy 传回去：子类若覆盖 split_options / material_policy，
        # 答案与题干才会按同一套规则切开（`answers` 仍是可覆盖的 staticmethod）。
        return self.answers(text, md_path, strategy=self)
