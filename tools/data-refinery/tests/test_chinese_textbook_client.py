import io
import json
from types import SimpleNamespace

import pytest

import chinese_textbook_client as mod


class _FakeClient:
    def __init__(self, content=None, exc=None):
        self.content = content
        self.exc = exc
        self.calls = []

    def complete_with_images(self, system, user, urls):
        self.calls.append((system, user, urls))
        if self.exc:
            raise self.exc
        return SimpleNamespace(content=self.content)


def test_build_flash_client_uses_fallback_config_and_temperature(monkeypatch):
    captured = {}

    def fake_factory(**kwargs):
        captured.update(kwargs)
        return _FakeClient()

    monkeypatch.setattr(mod, "create_llm_client", fake_factory)
    monkeypatch.delenv("FLASH_LLM_PROVIDER", raising=False)
    monkeypatch.delenv("FLASH_LLM_MODEL", raising=False)
    monkeypatch.delenv("FLASH_LLM_BASE_URL", raising=False)
    monkeypatch.delenv("FLASH_LLM_API_KEY", raising=False)
    cfg = SimpleNamespace(
        llm_fallback_provider="deepseek", llm_fallback_model="deepseek-flash",
        llm_fallback_base_url="https://api.deepseek.com",
        llm_fallback_api_key="sk-test", llm_timeout=600,
        llm_max_tokens=16384, llm_max_retries=2,
    )
    mod.build_flash_client(cfg)
    assert captured["provider"] == "deepseek"
    assert captured["model"] == "deepseek-flash"
    assert captured["base_url"] == "https://api.deepseek.com"
    assert captured["api_key"] == "sk-test"
    assert captured["temperature"] == 0.0
    assert captured["thinking"] is False


def test_preflight_passes_when_model_sees_red():
    client = _FakeClient(content='{"color":"红色"}')
    mod.preflight_flash(client)
    _, user, urls = client.calls[0]
    assert "JSON" in user and urls[0].startswith("data:image/png;base64,")


def test_preflight_raises_when_model_misses_red():
    client = _FakeClient(content='{"color":"白色"}')
    with pytest.raises(RuntimeError, match="多模态|预检|红色"):
        mod.preflight_flash(client)
    assert len(client.calls) == 3  # 连续多次误判才拒绝，避免单次抖动误拦导入


def test_preflight_retries_transient_miss():
    class _FlakyClient(_FakeClient):
        def __init__(self):
            super().__init__()
            self.contents = ['{"color":"白色"}', '{"color":"红色"}']

        def complete_with_images(self, system, user, urls):
            self.calls.append((system, user, urls))
            return SimpleNamespace(content=self.contents.pop(0))

    client = _FlakyClient()
    mod.preflight_flash(client)  # 第一次误判、第二次识别成功 -> 不抛
    assert len(client.calls) == 2


def test_preflight_wraps_exception():
    client = _FakeClient(exc=RuntimeError("boom"))
    with pytest.raises(RuntimeError, match="deepseek-flash 预检失败"):
        mod.preflight_flash(client)


def test_parse_json_object_strips_code_fence():
    assert mod.parse_json_object('```json\n{"a":1}\n```') == {"a": 1}


def test_parse_json_object_rejects_non_object():
    with pytest.raises(ValueError, match="JSON 对象"):
        mod.parse_json_object("[1,2]")
