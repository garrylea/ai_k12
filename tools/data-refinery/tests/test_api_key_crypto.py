# -*- coding: utf-8 -*-
"""api_key_crypto：与服务端 AES-256-GCM 密文格式兼容。"""

import base64

import pytest

from api_key_crypto import decrypt_api_key, encrypt_api_key, mask_api_key


def test_roundtrip_and_format():
    plain = "sk-test-1234567890abcdef"
    enc = encrypt_api_key(plain)
    raw = base64.b64decode(enc)
    # iv[12] + tag[16] + ciphertext
    assert len(raw) == 28 + len(plain)
    assert decrypt_api_key(enc) == plain


def test_tampered_ciphertext_fails():
    enc = encrypt_api_key("sk-secret-value-12345")
    with pytest.raises(ValueError, match="解密失败"):
        decrypt_api_key(enc[:-4] + "AAAA")


def test_mask_api_key():
    assert mask_api_key("").__eq__("")
    assert mask_api_key("short") == "***"
    assert mask_api_key("sk-1234567890") == "sk-1...7890"
