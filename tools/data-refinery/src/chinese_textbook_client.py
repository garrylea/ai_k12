"""deepseek-flash 客户端封装（课本图片提取专用）。

环境变量 FLASH_LLM_* 优先，缺省回落到 refinery 现有 LLM_FALLBACK_* （当前 = deepseek /
deepseek-flash）；temperature 固定 0.0（线上实测可消除生僻字/异体字漂移）。
"""

from __future__ import annotations

import base64
import io
import json
import os
import re

from PIL import Image

from config import RefineryConfig
from llm import create_llm_client

_FENCE_RE = re.compile(r"^\s*```[a-zA-Z0-9_-]*\s*\n(.*?)\n?\s*```\s*$", re.DOTALL)


def build_flash_client(config: RefineryConfig):
    provider = os.getenv("FLASH_LLM_PROVIDER") or config.llm_fallback_provider or "deepseek"
    model = os.getenv("FLASH_LLM_MODEL") or config.llm_fallback_model or "deepseek-flash"
    api_key = os.getenv("FLASH_LLM_API_KEY") or config.llm_fallback_api_key or ""
    base_url = os.getenv("FLASH_LLM_BASE_URL") or config.llm_fallback_base_url or None
    return create_llm_client(
        provider=provider, api_key=api_key, model=model, base_url=base_url,
        timeout=config.llm_timeout, max_tokens=config.llm_max_tokens,
        max_retries=config.llm_max_retries, thinking=False, temperature=0.0,
    )


def _red_png_data_url() -> str:
    buf = io.BytesIO()
    Image.new("RGB", (32, 32), (255, 0, 0)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def preflight_flash(client, attempts: int = 3) -> None:
    """启动预检：用红色小图确认 deepseek-flash 能真正看到图片。

    小尺寸纯色图偶发被误判（线上出现过一次返回「白色」），单次判定会误拦整本
    导入，故允许重试几次；连续多次都识别不出才拒绝。
    """
    last = ""
    for _ in range(attempts):
        try:
            resp = client.complete_with_images(
                "你是图片识别助手。",
                '这张图是什么颜色？只输出 JSON：{"color":"..."}',
                [_red_png_data_url()],
            )
        except Exception as exc:
            raise RuntimeError(f"deepseek-flash 预检失败：{exc}") from exc
        last = (resp.content or "").lower()
        if any(k in last for k in ("红", "red", "255")):
            return
    raise RuntimeError(
        f"deepseek-flash 多模态预检失败：连续 {attempts} 次没识别出红色（最后：{last!r}）")


def parse_json_object(raw: str) -> dict:
    text = (raw or "").strip()
    m = _FENCE_RE.match(text)
    if m:
        text = m.group(1).strip()
    try:
        data = json.loads(text)
    except Exception as exc:
        raise ValueError(f"模型输出不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("模型输出顶层不是 JSON 对象")
    return data
