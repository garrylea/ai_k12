"""答案缺口裁决：只补空、证据必须来自原文、LLM 失败不阻塞。"""

import json
from types import SimpleNamespace

import answer_gap_arbiter as arb
from subject_strategies.types import ExtractedAnswer

REGION = (
    "# 参考答案\n\n"
    "<table><tr><td>题号</td><td>1</td><td>2</td></tr>"
    "<tr><td>答案</td><td>C</td><td>D</td></tr></table>"
)
EVIDENCE = "题号 1 2 答案 C D"


class FakeLLM:
    def __init__(self, payload):
        self.payload = payload
        self.calls = 0

    def complete(self, _system, _user):
        self.calls += 1
        return SimpleNamespace(content=json.dumps(self.payload, ensure_ascii=False))


def _targets(*numbers):
    return [ExtractedAnswer(no=number) for number in numbers]


def test_answer_region_text_stops_at_answer_heading():
    text = "1. 题干\n\n# 参考答案\n\n1. C\n"
    assert arb.answer_region_text(text).startswith("# 参考答案")


def test_answer_region_text_empty_without_heading():
    assert arb.answer_region_text("1. 题干\n2. 题干\n") == ""


def test_validate_accepts_table_answer_with_verbatim_evidence():
    payload = {"answers": [
        {"question_no": 1, "answer": "C", "evidence": EVIDENCE},
        {"question_no": 2, "answer": "D", "evidence": EVIDENCE},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1, 2), REGION)
    assert result.resolved == {1: "C", 2: "D"}
    assert all(issue["code"] == "answer_llm_resolved" for issue in result.issues)


def test_validate_rejects_evidence_not_in_region():
    payload = {"answers": [
        {"question_no": 1, "answer": "C", "evidence": "1. C"},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1), REGION)
    assert result.resolved == {}
    assert any(issue["code"] == "answer_llm_invalid" for issue in result.issues)


def test_validate_rejects_evidence_without_question_number():
    payload = {"answers": [
        {"question_no": 1, "answer": "C", "evidence": "答案 C D"},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1), REGION)
    assert result.resolved == {}
    assert "未包含本题号" in result.issues[0]["message"]


def test_validate_rejects_answer_not_in_evidence():
    payload = {"answers": [
        {"question_no": 1, "answer": "A", "evidence": EVIDENCE},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1), REGION)
    assert result.resolved == {}
    assert "不是证据的子串" in result.issues[0]["message"]


def test_validate_rejects_out_of_target_and_duplicate():
    payload = {"answers": [
        {"question_no": 9, "answer": "C", "evidence": EVIDENCE},
        {"question_no": 1, "answer": "C", "evidence": EVIDENCE},
        {"question_no": 1, "answer": "D", "evidence": EVIDENCE},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1), REGION)
    assert result.resolved == {1: "C"}
    messages = [issue["message"] for issue in result.issues]
    assert any("不在待补题号内" in message for message in messages)
    assert any("重复返回" in message for message in messages)


def test_validate_compacts_multi_choice_letters():
    region = "# 参考答案\n<table><tr><td>题号</td><td>1</td></tr>" \
             "<tr><td>答案</td><td>B D</td></tr></table>"
    payload = {"answers": [
        {"question_no": 1, "answer": "B D", "evidence": "题号 1 答案 B D"},
    ]}
    result = arb.validate_gap_payload(payload, _targets(1), region)
    assert result.resolved == {1: "BD"}


def test_apply_only_fills_empty_and_drops_missing_issue():
    existing = ExtractedAnswer(
        no=1,
        issues=["第 1 题没有解析出答案"],
        issue_details=[{"code": "answer_missing", "question_no": 1}],
    )
    kept = ExtractedAnswer(no=2, answer="D")
    result = arb.GapArbitrationResult(
        resolved={1: "C"},
        issues=[{
            "code": "answer_llm_resolved",
            "severity": "info",
            "message": "第 1 题由本地 LLM 从答案区补齐（原文证据已校验）",
            "question_no": 1,
            "excerpt": EVIDENCE,
        }],
    )
    refined = arb.apply_gap_arbitration([existing, kept], result)
    assert refined[0].answer == "C"
    assert refined[1].answer == "D"
    assert not any(
        detail.get("code") == "answer_missing"
        for detail in refined[0].issue_details
    )
    assert any(
        detail.get("code") == "answer_llm_resolved"
        for detail in refined[0].issue_details
    )
    assert "第 1 题没有解析出答案" not in refined[0].issues


def test_apply_removes_zero_assignment_sentinel_when_filled():
    sentinel = ExtractedAnswer(
        no=0,
        issues=["答案区存在但未解析出任何答案"],
        issue_details=[{
            "code": "answer_region_no_assignments",
            "severity": "error",
        }],
    )
    refined = arb.apply_gap_arbitration(
        [sentinel, ExtractedAnswer(no=1)],
        arb.GapArbitrationResult(resolved={1: "C"}),
    )
    assert [item.no for item in refined] == [1]


def test_arbitrate_returns_error_instead_of_raising():
    class BrokenLLM:
        def complete(self, *_args):
            raise TimeoutError("boom")

    result = arb.arbitrate_answer_gaps(BrokenLLM(), _targets(1), REGION)
    assert result.resolved == {}
    assert "boom" in result.error


def test_refine_skips_when_provider_is_not_local(monkeypatch):
    def fail_if_called(**_kwargs):
        raise AssertionError("非本地 provider 不应创建客户端")

    monkeypatch.setattr(arb, "create_llm_client", fail_if_called)
    cfg = SimpleNamespace(llm_provider="qwen", llm_model="qwen-max")
    answers = [ExtractedAnswer(no=1)]
    refined, stats = arb.refine_answers_with_local_llm(
        answers, REGION, paper_title="卷", cfg=cfg,
    )
    assert refined == answers
    assert stats.skipped == "非本地模型"


def test_refine_skips_without_answer_region(monkeypatch):
    monkeypatch.setattr(
        arb, "create_llm_client",
        lambda **_kwargs: (_ for _ in ()).throw(AssertionError("不应创建客户端")),
    )
    cfg = SimpleNamespace(llm_provider="local", llm_model="Qwen")
    answers = [ExtractedAnswer(no=1)]
    refined, stats = arb.refine_answers_with_local_llm(
        answers, "1. 题干\n", paper_title="卷", cfg=cfg,
    )
    assert refined == answers
    assert stats.skipped == "无答案区"


def test_refine_fills_gap_via_fake_local_llm(monkeypatch):
    fake = FakeLLM({"answers": [
        {"question_no": 1, "answer": "C", "evidence": EVIDENCE},
    ]})
    monkeypatch.setattr(arb, "create_llm_client", lambda **_kwargs: fake)
    cfg = SimpleNamespace(
        llm_provider="local", llm_model="Qwen", llm_api_key="",
        llm_base_url="http://127.0.0.1:12345/v1",
        llm_timeout=10, llm_max_tokens=1024,
    )
    answers = [ExtractedAnswer(no=1), ExtractedAnswer(no=2, answer="D")]
    refined, stats = arb.refine_answers_with_local_llm(
        answers, REGION, paper_title="卷", cfg=cfg,
    )
    assert fake.calls == 1
    assert stats.resolved == 1
    assert refined[0].answer == "C"
    assert refined[1].answer == "D"
