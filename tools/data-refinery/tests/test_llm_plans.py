# -*- coding: utf-8 -*-
"""llm_plans：本地配置解析、渠道路由与同步纯函数测试。"""

import json
from pathlib import Path
from types import SimpleNamespace

from api_key_crypto import encrypt_api_key
from llm_plans import (
    PlanSpec, collect_local_specs, fetch_available_models, filter_chat_models,
    normalize_model_name, parse_claude_profiles, parse_codex_configs,
    print_available_models, resolve_label_default_model, resolve_model_plan,
    sync_specs,
)


def _write_claude(home: Path, name: str, *, base: str, key: str, models: dict[str, str], top: str = "sonnet"):
    d = home / ".claude"
    d.mkdir(parents=True, exist_ok=True)
    env = {"ANTHROPIC_BASE_URL": base, "ANTHROPIC_AUTH_TOKEN": key, **models}
    (d / name).write_text(json.dumps({"env": env, "model": top}), encoding="utf-8")


def test_normalize_model_name_strips_context_suffix_and_alias():
    assert normalize_model_name("qwen3.8-max[1m]") == "qwen3.8-max"
    assert normalize_model_name("deepseek-v4.1-flash-1017[200k]") == "deepseek-v4.1-flash-1017"
    assert normalize_model_name("sonnet") is None
    assert normalize_model_name("") is None


def test_filter_chat_models_excludes_media():
    ids = [
        "qwen3.8-max", "qwen4-max", "wan2.7-image", "qwen-audio-3.0-tts-plus",
        "qwen-image-3.0-pro", "wan3.0-video", "happywan", "coze-2-2-turbo",
        "deepseek-v4.1-flash", "decision-model", "glm-5.4",
    ]
    assert filter_chat_models(ids) == [
        "deepseek-v4.1-flash", "glm-5.4", "qwen3.8-max", "qwen4-max",
    ]


def test_parse_claude_profiles_reads_models_and_skips_missing(tmp_path):
    _write_claude(tmp_path, "settings.json.ali", base="https://x/anthropic",
                  key="sk-a", models={
                      "ANTHROPIC_DEFAULT_HAIKU_MODEL": "deepseek-v4.1-flash-1017[1m]",
                      "ANTHROPIC_DEFAULT_SONNET_MODEL": "qwen3.8-max[200k]",
                      "ANTHROPIC_DEFAULT_OPUS_MODEL": "qwen4-max[1m]",
                  })
    _write_claude(tmp_path, "settings.json.empty", base="", key="", models={})
    profiles = parse_claude_profiles(tmp_path)
    assert len(profiles) == 1
    name, base, key, models, mtime = profiles[0]
    assert name == "claude:settings.json.ali"
    assert base == "https://x/anthropic"
    assert key == "sk-a"
    assert models == ["deepseek-v4.1-flash-1017", "qwen3.8-max", "qwen4-max"]
    assert mtime > 0


def test_parse_codex_configs_with_catalog_and_backup(tmp_path):
    codex = tmp_path / ".codex"
    codex.mkdir()
    (codex / "models.json").write_text(json.dumps({
        "models": [{"slug": "deepseek-flash"}, {"slug": "deepseek-v4-pro"}]
    }), encoding="utf-8")
    (codex / "config.toml").write_text(
        'model = "deepseek-flash"\n'
        'model_catalog_json = "~/.codex/models.json"\n'
        '[model_providers.deepseek]\n'
        'name = "deepseek"\n'
        'base_url = "https://api.deepseek.com/"\n'
        'experimental_bearer_token = "sk-codex-key"\n',
        encoding="utf-8",
    )
    backup = codex / "backup-deepseek"
    backup.mkdir()
    (backup / "config.toml").write_text(
        'model = "deepseek-flash"\n'
        '[model_providers.deepseek]\n'
        'base_url = "https://api.deepseek.com/"\n'
        'experimental_bearer_token = "sk-backup-key"\n',
        encoding="utf-8",
    )
    # catalog_path 里 ~ 指向真实家目录，测试改为写绝对路径
    cfg = (codex / "config.toml").read_text().replace(
        "~/.codex/models.json", str(codex / "models.json"))
    (codex / "config.toml").write_text(cfg, encoding="utf-8")
    parsed = parse_codex_configs(tmp_path)
    main = [p for p in parsed if p[0] == "codex:config.toml"][0]
    assert main[1] == "https://api.deepseek.com/"
    assert main[2] == "sk-codex-key"
    assert main[3] == ["deepseek-flash", "deepseek-v4-pro"]
    assert main[4] == 100
    assert main[5] > 0
    backup_row = [p for p in parsed if p[0] == "codex:backup-deepseek"][0]
    assert backup_row[4] == 50


def test_collect_local_specs_merges_protocols_and_models(tmp_path):
    # 同 key 的两个 Claude profile 合并成一个渠道
    for name, sonnet in [("settings.json", "qwen3.8-max[1m]"), ("settings.json.ali", "qwen4-max[1m]")]:
        _write_claude(tmp_path, name,
                      base="https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
                      key="sk-sp-same-key",
                      models={"ANTHROPIC_DEFAULT_SONNET_MODEL": sonnet})
    # 本地模型渠道固定 local-llama，key 统一 local
    _write_claude(tmp_path, "settings.json.local",
                  base="http://192.168.1.8:12345", key="any-key",
                  models={"ANTHROPIC_DEFAULT_SONNET_MODEL": "gemma-4-26B.gguf"})
    specs = collect_local_specs(tmp_path)
    by_key = {s.plan_key_base: s for s in specs}
    # 一「家」一项：同一套餐产品的两个 profile 合并为 ali-token-plan，不再按 key 哈希/文件拆行
    ali = by_key["ali-token-plan"]
    assert ali.openai_base == "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
    assert ali.anthropic_base == "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic"
    assert ali.openai_provider == "qwen"
    assert set(ali.models) == {"qwen3.8-max", "qwen4-max"}
    assert ali.sources == {"claude:settings.json", "claude:settings.json.ali"}

    local = by_key["local-llama"]
    assert local.api_key == "local"
    assert local.openai_base == "http://192.168.1.8:12345"
    assert set(local.models) == {"gemma-4-26B.gguf"}


def test_collect_local_specs_merges_legacy_into_same_plan(tmp_path):
    _write_claude(tmp_path, "settings.json.deepseek",
                  base="https://api.deepseek.com/anthropic", key="sk-same",
                  models={"ANTHROPIC_DEFAULT_SONNET_MODEL": "deepseek-v4-pro[1m]"})
    legacy = [("llm_models:deepseek-flash", "https://api.deepseek.com", "sk-same", [("deepseek-flash", None)])]
    specs = collect_local_specs(tmp_path, include_legacy=lambda: legacy)
    assert len(specs) == 1
    spec = specs[0]
    assert set(spec.models) == {"deepseek-v4-pro", "deepseek-flash"}
    assert spec.openai_base == "https://api.deepseek.com/v1"
    assert spec.anthropic_base == "https://api.deepseek.com/anthropic"
    assert "llm_models:deepseek-flash" in spec.sources


class _Cursor:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append((sql, params))

    def fetchone(self):
        return self.conn.rows.pop(0) if self.conn.rows else None

    def fetchall(self):
        return list(self.conn.rows)


class _Conn:
    def __init__(self, rows):
        self.rows = list(rows)
        self.sqls = []

    def cursor(self):
        return _Cursor(self)


def test_resolve_model_plan_prefers_openai_and_decrypts_key():
    enc = encrypt_api_key("sk-sp-secret")
    conn = _Conn([(
        "ali-token-plan-abc-openai", "openai", "qwen", "qwen4-max",
        "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", enc,
    )])
    found = resolve_model_plan(conn, "qwen4-max")
    assert found["plan_key"] == "ali-token-plan-abc-openai"
    assert found["protocol"] == "openai"
    assert found["api_key"] == "sk-sp-secret"
    sql, params = conn.sqls[0]
    assert "pm.model_id=%s OR pm.model_key=%s" in sql
    assert "ORDER BY pm.is_default DESC" in sql
    assert "WHEN 'anthropic' THEN 1" in sql
    assert params == ("qwen4-max", "qwen4-max")


def test_resolve_model_plan_returns_none_when_missing():
    conn = _Conn([None])
    assert resolve_model_plan(conn, "nope") is None


def test_legacy_local_alias_keeps_upstream_model_id():
    # local 行：model_key='local'，model_id='Qwen3.8-27B' → local 是别名，不是上游模型名
    legacy = [("llm_models:local", "http://192.168.1.8:12345", "local",
               [("Qwen3.8-27B", "local")])]
    specs = collect_local_specs(Path("/nonexistent-home"), include_legacy=lambda: legacy)
    assert len(specs) == 1
    assert specs[0].models == {"Qwen3.8-27B": "local"}


def test_same_plan_multiple_profiles_keeps_latest_key(tmp_path):
    # 同一套餐产品有多份 profile / 多把 key：合并为一行，key 取 mtime 最新的那一份
    import os
    _write_claude(tmp_path, "settings.json.oldvolc",
                  base="https://ark.cn-beijing.volces.com/api/coding", key="ark-old",
                  models={"ANTHROPIC_DEFAULT_SONNET_MODEL": "kimi-k2.7-code[1m]"})
    _write_claude(tmp_path, "settings.json.newvolc",
                  base="https://ark.cn-beijing.volces.com/api/coding", key="ark-new",
                  models={"ANTHROPIC_DEFAULT_SONNET_MODEL": "glm-5.2[1m]"})
    old_p = tmp_path / ".claude" / "settings.json.oldvolc"
    new_p = tmp_path / ".claude" / "settings.json.newvolc"
    os.utime(old_p, (1000, 1000))
    os.utime(new_p, (2000, 2000))
    specs = collect_local_specs(tmp_path)
    assert len(specs) == 1
    spec = specs[0]
    assert spec.plan_key_base == "volc-coding-plan"
    assert spec.api_key == "ark-new"
    assert spec.key_source == "claude:settings.json.newvolc"
    assert spec.sources == {"claude:settings.json.oldvolc", "claude:settings.json.newvolc"}
    assert set(spec.models) == {"kimi-k2.7-code", "glm-5.2"}


class _SyncCursor:
    def __init__(self, conn):
        self.conn = conn
        self._last = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append((sql, params))
        self._last = None
        if sql.startswith("SELECT id FROM llm_plans"):
            self._last = [(1,)]
        elif "SELECT plan_key FROM llm_plans" in sql:
            self._last = [("old-profile-hash-openai",), ("ali-token-plan",)]

    def fetchone(self):
        return self._last[0] if self._last else None

    def fetchall(self):
        return list(self._last or [])


class _SyncConn:
    def __init__(self):
        self.sqls = []
        self.committed = 0
        self.rolled_back = 0

    def cursor(self):
        return _SyncCursor(self)

    def commit(self):
        self.committed += 1

    def rollback(self):
        self.rolled_back += 1


def test_sync_writes_one_plan_row_per_product_and_prunes_stale():
    spec = PlanSpec(
        vendor="ali", plan_type="token_plan", display_name="阿里云百炼 Token Plan",
        api_key="sk-sp-test", key_digest="abcd1234",
        openai_base="https://token-plan.example/compatible-mode/v1",
        anthropic_base="https://token-plan.example/apps/anthropic",
        openai_provider="qwen", plan_key_base="ali-token-plan",
        models={"qwen4-max": None, "qwen3.8-max": None},
        key_source="claude:settings.json",
    )
    conn = _SyncConn()
    stats = sync_specs(conn, [spec], discover=False, log=lambda _m: None)
    assert stats["plans"] == 1
    assert stats["models"] == 2
    assert conn.committed == 1 and conn.rolled_back == 0

    plan_inserts = [(sql, p) for sql, p in conn.sqls if sql.startswith("INSERT INTO llm_plans")]
    assert len(plan_inserts) == 1  # 一家/一套餐一行，不再按协议拆成两行
    _, params = plan_inserts[0]
    assert params[0] == "ali-token-plan"
    assert params[4] == "openai"  # 同时有 openai/anthropic 时取 OpenAI 主协议
    assert params[6] == "https://token-plan.example/compatible-mode/v1"
    assert params[9] == "claude:settings.json"

    model_inserts = [p for sql, p in conn.sqls if sql.startswith("INSERT INTO llm_plan_models")]
    assert sorted(p[1] for p in model_inserts) == ["qwen3.8-max", "qwen4-max"]

    deletes = [p for sql, p in conn.sqls if sql.startswith("DELETE FROM llm_plans")]
    assert deletes == [("old-profile-hash-openai",)]  # 清理旧版拆行，保留当前套餐


def test_resolve_label_default_model_only_returns_marked_row():
    enc = encrypt_api_key("sk-default")
    conn = _Conn([(
        "ali-token-plan", "openai", "qwen", "qwen3.8-max",
        "https://token-plan.example/v1", enc,
    )])
    found = resolve_label_default_model(conn)
    assert found["plan_key"] == "ali-token-plan"
    assert found["api_key"] == "sk-default"
    sql, params = conn.sqls[0]
    assert "pm.is_label_default=1" in sql
    assert params is None


def test_print_available_models_lists_names_default_and_health():
    rows = [
        ("ali-token-plan", "阿里云百炼 Token Plan", "openai", "qwen", 1,
         "qwen3.8-max", None, 0, 1, 1, "2"),
        ("ali-token-plan", "阿里云百炼 Token Plan", "openai", "qwen", 2,
         "qwen4-max", None, 1, 0, 0, "HTTP 401: bad key"),
        ("deepseek-payg", "DeepSeek 官方 API", "openai", "deepseek", 3,
         "deepseek-flash", None, 1, 0, None, None),
    ]
    conn = _Conn([])
    # 复用 _Cursor：execute 后 fetchall 返回当前 rows，这里用一次性 row 列表
    original_execute = _Cursor.execute

    def execute(self, sql, params=None):
        self.conn.sqls.append((sql, params))
        self.conn.rows = list(rows)

    _Cursor.execute = execute
    lines = []
    try:
        print_available_models(conn, out=lines.append)
    finally:
        _Cursor.execute = original_execute
    text = "\n".join(lines)
    assert "qwen3.8-max" in text and "[打标默认]" in text and "[可用: 2]" in text
    assert "qwen4-max" in text and "[默认渠道]" in text and "不可用: HTTP 401" in text
    assert "deepseek-payg" in text and "deepseek-flash" in text and "[未测试]" in text
