"""模型套餐/渠道（llm_plans + llm_plan_models）：解析本地配置、同步入库、按模型名解析。

设计参考 LiteLLM / New API 的「渠道（凭据+协议+地址）与模型目录分离」：
- llm_plans 一行 = 一个套餐产品（如阿里 Token Plan、火山 Coding Plan、DeepSeek、Kimi Code、本地），
  一行一个主协议（protocol）+ base_url + 一把加密 api_key；同时支持 OpenAI/Anthropic 时取 OpenAI 地址。
- llm_plan_models 是这家的可用模型列表（一家里有多种模型）；用户输入模型名 → 查表找到该家的接口与 key。
- 同一套餐产品在本地有多份配置/多把 key 时只合并成一行（key 取最新修改的配置），不按本地文件名拆行。
- api_key 明文只在内存里出现，落库前经 api_key_crypto.encrypt_api_key（与服务端同款 AES-GCM）。

来源：
- ~/.claude/settings.json + settings.json.*（Claude Code 配置：ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN / 模型）
- ~/.codex/config.toml + backup-*/config.toml（Codex 配置：model_providers.*.base_url / bearer token / 模型目录）
- 既有 llm_models 表（把旧配置并入同一套目录；密码需先解密）
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from api_key_crypto import decrypt_api_key, encrypt_api_key

# 明显不是聊天模型的 id（生图/音视频/向量/3D 等）
_NON_CHAT_RE = re.compile(
    r"(image|audio|video|tts|asr|embed|rerank|seedream|seedance|"
    r"character|translation|realtime|voice|music|happyhorse|happywan|"
    r"(?:^|[-_.])wan\d|seed3d|coze|decision-model|omni)",
    re.IGNORECASE,
)
_CONTEXT_SUFFIX_RE = re.compile(r"\[[^\]]+\]\s*$")
_CLAUDE_MODEL_ALIASES = {"sonnet", "opus", "haiku"}


@dataclass
class PlanSpec:
    """一个套餐产品（一家/一项）；同步时落成 llm_plans 一行（单主协议）并挂多个模型。"""
    vendor: str
    plan_type: str
    display_name: str
    api_key: str
    key_digest: str
    openai_base: str | None = None
    anthropic_base: str | None = None
    openai_provider: str = "openai"
    priority: int = 100
    models: dict[str, str | None] = field(default_factory=dict)  # model_id -> 可选别名
    sources: set[str] = field(default_factory=set)
    key_source: str = ""
    source_mtime: float = 0.0
    notes: str | None = None
    plan_key_base: str | None = None  # 本地端点等特殊场景可固定

    def merge(self, other: "PlanSpec") -> None:
        self.openai_base = self.openai_base or other.openai_base
        self.anthropic_base = self.anthropic_base or other.anthropic_base
        self.sources |= other.sources
        for model_id, alias in other.models.items():
            if model_id not in self.models or (self.models[model_id] is None and alias):
                self.models[model_id] = alias
        self.priority = max(self.priority, other.priority)
        # 同一套餐产品有多份本地配置/多把 key 时：保留最新配置的那把 key
        if other.source_mtime > self.source_mtime and other.api_key:
            self.api_key = other.api_key
            self.key_digest = other.key_digest
            self.source_mtime = other.source_mtime
            self.key_source = other.key_source
        if other.notes and not self.notes:
            self.notes = other.notes


def normalize_model_name(raw: str | None) -> str | None:
    """去掉 Claude Code 的上下文后缀（如 qwen3.8-max[1m]）并跳过别名/空值。"""
    if not isinstance(raw, str):
        return None
    name = _CONTEXT_SUFFIX_RE.sub("", raw.strip()).strip()
    if not name or name in _CLAUDE_MODEL_ALIASES:
        return None
    return name


def filter_chat_models(model_ids: list[str]) -> list[str]:
    """从 /models 返回值里筛出疑似聊天模型，去掉明显媒体/向量模型。"""
    result = sorted({
        m for m in (normalize_model_name(x) for x in model_ids)
        if m and not _NON_CHAT_RE.search(m)
    })
    return result


def _key_digest(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:8]


def _gateway_from_base(base_url: str, *, from_anthropic: bool) -> dict[str, Any]:
    """按已知 Base URL 识别厂商/套餐/两种协议的 Base URL。"""
    base = base_url.rstrip("/")
    if "token-plan.cn-beijing.maas.aliyuncs.com" in base:
        return dict(
            vendor="ali", display="阿里云百炼 Token Plan", plan_type="token_plan",
            openai_base="https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            anthropic_base="https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic",
            openai_provider="qwen", priority=100,
        )
    if "dashscope.aliyuncs.com" in base:
        return dict(
            vendor="ali", display="阿里云百炼 API（按量）", plan_type="payg",
            openai_base="https://dashscope.aliyuncs.com/compatible-mode/v1",
            anthropic_base=None, openai_provider="qwen", priority=50,
        )
    if "ark.cn-beijing.volces.com" in base and "/api/coding" in base:
        return dict(
            vendor="volc", display="火山方舟 Coding Plan", plan_type="coding_plan",
            openai_base="https://ark.cn-beijing.volces.com/api/coding/v3",
            anthropic_base="https://ark.cn-beijing.volces.com/api/coding",
            openai_provider="openai", priority=100,
        )
    if "ark.cn-beijing.volces.com" in base and "/api/plan" in base:
        return dict(
            vendor="volc", display="火山方舟 AgentPlan", plan_type="agent_plan",
            openai_base="https://ark.cn-beijing.volces.com/api/plan/v3",
            anthropic_base="https://ark.cn-beijing.volces.com/api/plan",
            openai_provider="openai", priority=50,
        )
    if "api.deepseek.com" in base:
        return dict(
            vendor="deepseek", display="DeepSeek 官方 API", plan_type="payg",
            openai_base="https://api.deepseek.com/v1",
            anthropic_base="https://api.deepseek.com/anthropic",
            openai_provider="deepseek", priority=100,
        )
    if "api.kimi.com/coding" in base:
        return dict(
            vendor="kimi", display="Kimi Code 编程套餐", plan_type="coding_plan",
            openai_base="https://api.kimi.com/coding/v1",
            anthropic_base="https://api.kimi.com/coding/",
            openai_provider="kimi", priority=100,
        )
    if "apicursor.com" in base:
        return dict(
            vendor="apicursor", display="Apicursor 代理", plan_type="proxy",
            openai_base="https://apicursor.com/v1",
            anthropic_base="https://apicursor.com/",
            openai_provider="openai", priority=100,
        )
    if any(h in base for h in ("://192.168.", "://10.", "://127.0.0.1", "://localhost")):
        return dict(
            vendor="local", display="本地 llama.cpp", plan_type="local",
            openai_base=base, anthropic_base=None,
            openai_provider="local", priority=100,
        )
    return dict(
        vendor="custom", display="自定义网关", plan_type="payg",
        openai_base=None if from_anthropic else base,
        anthropic_base=base if from_anthropic else None,
        openai_provider="openai", priority=100,
    )


def _make_spec(base_url: str, api_key: str, *, from_anthropic: bool,
               priority: int | None = None) -> PlanSpec:
    gw = _gateway_from_base(base_url, from_anthropic=from_anthropic)
    vendor = gw["vendor"]
    plan_type = gw["plan_type"]
    digest = _key_digest(api_key)
    if vendor == "local":
        # 本地服务不校验 key，统一固定为 local；不同配置里的 key 可能只是顺手填的
        api_key = "local"
    # 「每家/每个套餐产品一项」：plan_key 只由 vendor + plan_type 决定，不按本地文件名或 key 拆行
    plan_key_base = "local-llama" if vendor == "local" else f"{vendor}-{plan_type.replace('_', '-')}"
    return PlanSpec(
        vendor=vendor, plan_type=plan_type,
        display_name=f"{gw['display']}", api_key=api_key, key_digest=digest,
        openai_base=gw["openai_base"], anthropic_base=gw["anthropic_base"],
        openai_provider=gw["openai_provider"],
        priority=priority if priority is not None else gw["priority"],
        plan_key_base=plan_key_base,
    )


def _add_spec(specs: dict[str, PlanSpec], spec: PlanSpec,
              models: list[tuple[str, str | None]], source: str,
              mtime: float = 0.0) -> None:
    ident = spec.plan_key_base or f"{spec.vendor}|{spec.plan_type}"
    spec.key_source = source
    spec.source_mtime = mtime
    if ident in specs:
        existing = specs[ident]
        # merge 内用 mtime 决定是否用新配置的 key
        existing.merge(spec)
        existing.sources.add(source)
    else:
        spec.sources.add(source)
        specs[ident] = spec
    target = specs[ident]
    for raw_model, alias in models:
        name = normalize_model_name(raw_model)
        if name:
            if name not in target.models or (target.models[name] is None and alias):
                target.models[name] = alias


def parse_claude_profiles(home: Path) -> list[tuple[str, str, str, list[str], float]]:
    """~/.claude/settings.json* -> [(profile, base_url, api_key, models, mtime)]。"""
    claude_dir = home / ".claude"
    paths = sorted(claude_dir.glob("settings.json*"))
    result: list[tuple[str, str, str, list[str], float]] = []
    for path in paths:
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        env = data.get("env") if isinstance(data, dict) else None
        if not isinstance(env, dict):
            continue
        base_url = env.get("ANTHROPIC_BASE_URL")
        api_key = env.get("ANTHROPIC_AUTH_TOKEN") or env.get("ANTHROPIC_API_KEY")
        if not isinstance(base_url, str) or not base_url.strip():
            continue
        if not isinstance(api_key, str) or not api_key.strip():
            continue
        models: list[str] = []
        for key, value in env.items():
            if key.endswith("_MODEL") and isinstance(value, str):
                models.append(value)
        top_model = data.get("model")
        if isinstance(top_model, str):
            models.append(top_model)
        try:
            mtime = path.stat().st_mtime
        except OSError:
            mtime = 0.0
        result.append((
            f"claude:{path.name}", base_url.strip(), api_key.strip(),
            [m for m in (normalize_model_name(x) for x in models) if m],
            mtime,
        ))
    return result


def _parse_codex_toml(path: Path) -> tuple[str | None, str | None, list[dict[str, str]]]:
    """极简 TOML 读取：顶层的 model / model_catalog_json + 各 model_providers 块。"""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None, None, []
    top_model = None
    catalog_path = None
    providers: list[dict[str, str]] = []
    current: dict[str, str] | None = None
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^\[(.+?)\]\s*$", line)
        if m:
            header = m.group(1).strip()
            if header.startswith("model_providers."):
                current = {"name": header.split(".", 1)[1].strip('"')}
                providers.append(current)
            else:
                current = None
            continue
        km = re.match(r'^([A-Za-z0-9_\-]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$', line)
        if not km:
            continue
        key, value = km.group(1), km.group(2)
        if current is not None:
            current[key] = value
        elif key == "model":
            top_model = value
        elif key == "model_catalog_json":
            catalog_path = value
    return top_model, catalog_path, providers


def parse_codex_configs(home: Path) -> list[tuple[str, str, str, list[str], int, float]]:
    """~/.codex/config.toml(+ backups) -> [(source, base_url, api_key, models, priority, mtime)]。"""
    codex_dir = home / ".codex"
    configs: list[tuple[Path, str, int]] = []
    main_cfg = codex_dir / "config.toml"
    if main_cfg.is_file():
        configs.append((main_cfg, "codex:config.toml", 100))
    for backup in sorted(codex_dir.glob("backup-*/config.toml")):
        configs.append((backup, f"codex:{backup.parent.name}", 50))
    result = []
    for path, label, priority in configs:
        top_model, catalog_path, providers = _parse_codex_toml(path)
        catalog_models: list[str] = []
        if catalog_path:
            try:
                catalog_file = Path(os.path.expanduser(catalog_path))
                cat = json.loads(catalog_file.read_text(encoding="utf-8"))
                for item in cat.get("models", []) if isinstance(cat, dict) else []:
                    slug = item.get("slug") if isinstance(item, dict) else None
                    if isinstance(slug, str):
                        catalog_models.append(slug)
            except (OSError, json.JSONDecodeError):
                pass
        for provider in providers:
            base_url = provider.get("base_url")
            api_key = provider.get("experimental_bearer_token")
            if not api_key and provider.get("env_key"):
                api_key = os.getenv(provider["env_key"])
            if not base_url or not api_key:
                continue
            models = [*catalog_models, *([top_model] if top_model else [])]
            models = [m for m in (normalize_model_name(x) for x in models) if m]
            models = list(dict.fromkeys(models))
            try:
                mtime = path.stat().st_mtime
            except OSError:
                mtime = 0.0
            result.append((label, base_url, api_key, models, priority, mtime))
    return result


def collect_local_specs(home: Path, *, include_legacy: Callable[[], list[tuple[str, str, str, str]]] | None = None) -> list[PlanSpec]:
    """从 ~/.claude / ~/.codex（以及可选 legacy llm_models）汇总 PlanSpec。"""
    specs: dict[str, PlanSpec] = {}

    for profile, base_url, api_key, models, mtime in parse_claude_profiles(home):
        spec = _make_spec(base_url, api_key, from_anthropic=True)
        _add_spec(specs, spec, [(m, None) for m in models], profile, mtime=mtime)

    for label, base_url, api_key, models, priority, mtime in parse_codex_configs(home):
        spec = _make_spec(base_url, api_key, from_anthropic=False, priority=priority)
        _add_spec(specs, spec, [(m, None) for m in models], label, mtime=mtime)

    for source, base_url, api_key, models in (include_legacy() if include_legacy else []):
        if not api_key:
            continue
        spec = _make_spec(base_url, api_key, from_anthropic=False,
                          priority=50 if "dashscope" in base_url else None)
        # legacy llm_models 视为最旧来源（mtime=0）：同套餐已有本地配置时以配置里的 key 为准
        _add_spec(specs, spec, list(models), source, mtime=0.0)

    return list(specs.values())


def collect_legacy_from_db(conn) -> list[tuple[str, str, str, list[tuple[str, str | None]]]]:
    """旧 llm_models 表 -> [(source, base_url, plain_key, [(model_id, alias)])]（解密后）。

    model_key 与 model_id 不同时（如 local / Qwen3.8-27B），model_key 作为别名挂到该模型上，
    不能当成另一个上游模型名（否则会拿别名去请求上游）。
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT model_key, model_id, base_url, api_key FROM llm_models "
            "WHERE is_enabled=1 ORDER BY id"
        )
        rows = cur.fetchall()
    result = []
    for model_key, model_id, base_url, encrypted in rows:
        try:
            plain = decrypt_api_key(encrypted)
        except ValueError:
            continue
        if not plain:
            continue
        upstream = model_id or model_key
        alias = model_key if model_key and model_key != upstream else None
        result.append((f"llm_models:{model_key}", base_url, plain, [(upstream, alias)]))
    return result


def discover_openai_models(base_url: str, api_key: str, timeout: float = 5.0) -> list[str]:
    """GET {base_url}/models 取可用模型并过滤出聊天模型；网络错误返回空列表。"""
    url = base_url.rstrip("/") + "/models"
    headers = {"Authorization": f"Bearer {api_key}"}
    if api_key == "local":
        headers["Authorization"] = "Bearer local_key"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001 - 发现失败不影响同步
        return []
    items = data.get("data") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return []
    ids = [m.get("id") for m in items if isinstance(m, dict) and isinstance(m.get("id"), str)]
    return filter_chat_models(ids)


def sync_specs(conn, specs: list[PlanSpec], *, discover: bool = False,
               discover_fn: Callable[[str, str], list[str]] = discover_openai_models,
               log: Callable[[str], None] = print) -> dict[str, int]:
    """把 PlanSpec 写入 llm_plans / llm_plan_models（按 plan_key upsert，幂等）。"""
    stats = {"plans": 0, "models": 0, "discovered": 0}
    try:
        for spec in specs:
            models: dict[str, str | None] = dict(spec.models)
            if discover and spec.openai_base:
                found = discover_fn(spec.openai_base, spec.api_key)
                new = [m for m in found if m not in models]
                if new:
                    stats["discovered"] += len(new)
                    log(f"[discover] {spec.display_name}: +{len(new)} 模型")
                for m in found:
                    models.setdefault(m, None)
            encrypted = encrypt_api_key(spec.api_key)
            plan_key = (spec.plan_key_base
                        or f"{spec.vendor}-{spec.plan_type.replace('_', '-')}")[:64]
            source = (spec.key_source or (sorted(spec.sources)[0] if spec.sources else "manual"))[:120]
            display = spec.display_name
            if spec.key_source:
                if spec.key_source.startswith("llm_models:"):
                    tag = "旧 llm_models"
                else:
                    tag = spec.key_source.split(":", 1)[-1]
                display = f"{display}（{tag}）"[:120]
            # 每家/每个套餐产品只落一行：OpenAI 与 Anthropic 两套地址时用 OpenAI 主协议
            if spec.openai_base:
                protocol, provider_type, base_url = "openai", spec.openai_provider, spec.openai_base
            elif spec.anthropic_base:
                protocol, provider_type, base_url = "anthropic", "anthropic", spec.anthropic_base
            else:
                continue
            with conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO llm_plans "
                    "(plan_key, vendor, display_name, plan_type, protocol, provider_type, "
                    " base_url, api_key, priority, source, notes) "
                    "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) "
                    "ON DUPLICATE KEY UPDATE vendor=VALUES(vendor), display_name=VALUES(display_name), "
                    " plan_type=VALUES(plan_type), protocol=VALUES(protocol), "
                    " provider_type=VALUES(provider_type), base_url=VALUES(base_url), "
                    " api_key=VALUES(api_key), priority=VALUES(priority), "
                    " source=VALUES(source), notes=VALUES(notes)",
                    (plan_key, spec.vendor, display, spec.plan_type, protocol,
                     provider_type, base_url, encrypted, spec.priority, source,
                     spec.notes),
                )
                cur.execute("SELECT id FROM llm_plans WHERE plan_key=%s", (plan_key,))
                plan_id = cur.fetchone()[0]
                for model_id, alias in models.items():
                    cur.execute(
                        "INSERT INTO llm_plan_models (plan_id, model_id, model_key) "
                        "VALUES (%s,%s,%s) "
                        "ON DUPLICATE KEY UPDATE model_key=COALESCE(VALUES(model_key), model_key)",
                        (plan_id, model_id, alias),
                    )
            stats["plans"] += 1
            stats["models"] += len(models)
        # 清掉旧版按 profile/key/协议拆出来的自动导入行（manual 手工新增的保留）
        synced_keys = {
            (s.plan_key_base or f"{s.vendor}-{s.plan_type.replace('_', '-')}")[:64]
            for s in specs
        }
        with conn.cursor() as cur:
            cur.execute(
                "SELECT plan_key FROM llm_plans WHERE source IS NOT NULL "
                "AND (source LIKE 'claude:%' OR source LIKE 'codex:%' OR source LIKE 'llm_models:%')"
            )
            stale = [row[0] for row in cur.fetchall() if row[0] not in synced_keys]
            for key in stale:
                cur.execute("DELETE FROM llm_plans WHERE plan_key=%s", (key,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return stats


def _row_to_model_config(row) -> dict[str, Any]:
    plan_key, protocol, provider_type, model_id, base_url, encrypted = row
    return {
        "plan_key": plan_key, "protocol": protocol, "provider_type": provider_type,
        "model_id": model_id, "base_url": base_url,
        "api_key": decrypt_api_key(encrypted),
    }


def resolve_model_plan(conn, model_name: str) -> dict[str, Any] | None:
    """按模型名（model_id 或别名 model_key）找渠道。

    优先级：后台标记的同名模型默认渠道（is_default）> OpenAI 协议 > priority 降序 > id。
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT p.plan_key, p.protocol, p.provider_type, pm.model_id, p.base_url, p.api_key "
            "FROM llm_plan_models pm JOIN llm_plans p ON p.id = pm.plan_id "
            "WHERE pm.is_enabled=1 AND p.is_enabled=1 "
            "  AND (pm.model_id=%s OR pm.model_key=%s) "
            "ORDER BY pm.is_default DESC, "
            "         CASE p.protocol WHEN 'openai' THEN 0 WHEN 'openai_compatible' THEN 0 "
            "         WHEN 'anthropic' THEN 1 ELSE 2 END, "
            "         p.priority DESC, p.id ASC, pm.id ASC LIMIT 1",
            (model_name, model_name),
        )
        row = cur.fetchone()
    return _row_to_model_config(row) if row else None


def resolve_label_default_model(conn) -> dict[str, Any] | None:
    """后台「设为打标默认」的模型（is_label_default=1）；未设置返回 None。"""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT p.plan_key, p.protocol, p.provider_type, pm.model_id, p.base_url, p.api_key "
            "FROM llm_plan_models pm JOIN llm_plans p ON p.id = pm.plan_id "
            "WHERE pm.is_enabled=1 AND p.is_enabled=1 AND pm.is_label_default=1 "
            "ORDER BY p.priority DESC, p.id ASC, pm.id ASC LIMIT 1"
        )
        row = cur.fetchone()
    return _row_to_model_config(row) if row else None


def fetch_available_models(conn) -> list[dict[str, Any]]:
    """启用套餐下的启用模型（带默认/健康标记），供 CLI/脚本展示。"""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT p.plan_key, p.display_name, p.protocol, p.provider_type, "
            "       pm.id, pm.model_id, pm.model_key, pm.is_default, pm.is_label_default, "
            "       pm.last_test_ok, pm.last_test_message "
            "FROM llm_plan_models pm JOIN llm_plans p ON p.id = pm.plan_id "
            "WHERE pm.is_enabled=1 AND p.is_enabled=1 "
            "ORDER BY p.priority DESC, p.vendor, p.plan_key, pm.model_id"
        )
        rows = cur.fetchall()
    plans: list[dict[str, Any]] = []
    by_key: dict[str, dict[str, Any]] = {}
    for row in rows:
        (plan_key, display_name, protocol, provider_type, model_row_id,
         model_id, model_key, is_default, is_label_default,
         last_test_ok, last_test_message) = row
        plan = by_key.get(plan_key)
        if plan is None:
            plan = {"plan_key": plan_key, "display_name": display_name,
                    "protocol": protocol, "provider_type": provider_type,
                    "models": []}
            by_key[plan_key] = plan
            plans.append(plan)
        plan["models"].append({
            "id": model_row_id, "model_id": model_id, "model_key": model_key,
            "is_default": bool(is_default), "is_label_default": bool(is_label_default),
            "last_test_ok": None if last_test_ok is None else bool(last_test_ok),
            "last_test_message": last_test_message,
        })
    return plans


def print_available_models(conn, out=print) -> None:
    """打印「可选哪些模型、默认用哪个、最近测试是否可用」——一条命令给用户看。"""
    plans = fetch_available_models(conn)
    if not plans:
        out("[models] 暂无启用套餐/模型；先运行 python3 src/llm_plans_cli.py sync")
        return
    out("[models] 标记：[打标默认]=label_model_tags.py 不传 --model 时使用；"
        "[默认渠道]=同名模型默认渠道；状态为后台最近一次可用性测试结果")
    for plan in plans:
        out(f"{plan['plan_key']}  {plan['display_name']}  "
            f"协议={plan['protocol']}  适配器={plan['provider_type']}")
        for m in plan["models"]:
            flags = []
            if m["is_label_default"]:
                flags.append("[打标默认]")
            if m["is_default"]:
                flags.append("[默认渠道]")
            if m["last_test_ok"] is None:
                status = "[未测试]"
            elif m["last_test_ok"]:
                detail = f": {m['last_test_message']}" if m["last_test_message"] else ""
                status = f"[可用{detail}]"
            else:
                status = f"[不可用: {m['last_test_message'] or ''}]"
            name = m["model_id"] + (f" = {m['model_key']}" if m["model_key"] else "")
            out("  - " + name + "  " + " ".join([*flags, status]))


def list_plan_models(conn, model_name: str) -> list[str]:
    """列出含该模型名的启用渠道（报错提示用）。"""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT DISTINCT p.plan_key FROM llm_plan_models pm "
            "JOIN llm_plans p ON p.id = pm.plan_id "
            "WHERE pm.is_enabled=1 AND p.is_enabled=1 "
            "  AND (pm.model_id=%s OR pm.model_key=%s) ORDER BY p.plan_key",
            (model_name, model_name),
        )
        return [r[0] for r in cur.fetchall()]


def list_available_model_names(conn) -> list[str]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT DISTINCT pm.model_id FROM llm_plan_models pm "
            "JOIN llm_plans p ON p.id = pm.plan_id "
            "WHERE pm.is_enabled=1 AND p.is_enabled=1 ORDER BY pm.model_id"
        )
        return [r[0] for r in cur.fetchall()]
