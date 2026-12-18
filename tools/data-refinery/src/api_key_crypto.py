"""LLM API Key 加解密：与 apps/server/src/common/utils/api-key-crypto.ts 完全兼容。

密文格式（base64）：iv[12] + authTag[16] + ciphertext；算法 AES-256-GCM。
密钥来自 LLM_CONFIG_ENC_KEY（64 位 hex）；未设置时依次回看 apps/server/.env，
最后回落到服务端同一枚 dev key（仅本机开发）。
"""

from __future__ import annotations

import base64
import os
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

DEV_KEY_HEX = "6b31325f6465765f6b65795f666f725f6c6f63616c5f74657374735f6f6e6c79"  # dev only

_REPO_ROOT = Path(__file__).resolve().parents[3]
_SERVER_ENV = _REPO_ROOT / "apps" / "server" / ".env"


def _key_hex_from_env_file() -> str | None:
    try:
        for line in _SERVER_ENV.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("LLM_CONFIG_ENC_KEY="):
                value = line.split("=", 1)[1].strip().strip('"').strip("'")
                return value or None
    except OSError:
        return None
    return None


def _load_key() -> bytes:
    hex_key = os.getenv("LLM_CONFIG_ENC_KEY") or _key_hex_from_env_file() or DEV_KEY_HEX
    key = bytes.fromhex(hex_key)
    if len(key) != 32:
        raise ValueError("LLM_CONFIG_ENC_KEY 必须是 64 个 hex 字符（32 字节）")
    return key


def encrypt_api_key(plain: str) -> str:
    iv = os.urandom(12)
    sealed = AESGCM(_load_key()).encrypt(iv, plain.encode("utf-8"), None)
    ct, tag = sealed[:-16], sealed[-16:]
    return base64.b64encode(iv + tag + ct).decode("ascii")


def decrypt_api_key(cipher_text: str) -> str:
    try:
        raw = base64.b64decode(cipher_text, validate=True)
        if len(raw) < 28:
            raise ValueError("ciphertext too short")
        iv, tag, ct = raw[:12], raw[12:28], raw[28:]
        return AESGCM(_load_key()).decrypt(iv, ct + tag, None).decode("utf-8")
    except Exception as exc:  # noqa: BLE001 - 统一转成可读错误
        raise ValueError(
            "API Key 解密失败：请确认 LLM_CONFIG_ENC_KEY 与加密时一致（或数据为同款 AES-GCM 密文）"
        ) from exc


def mask_api_key(plain: str) -> str:
    if not plain:
        return ""
    if len(plain) <= 8:
        return "***"
    return f"{plain[:4]}...{plain[-4:]}"
