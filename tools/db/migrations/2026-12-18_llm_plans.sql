-- 2026-12-18 模型套餐/渠道管理：llm_plans（一行 = 一个套餐产品：主协议地址 + 一个 key + 多个模型）
-- + llm_plan_models（该渠道可用模型目录）。
-- 目的：coding plan / token plan / 按量 API / 本地 llama.cpp 统一管理；
-- 用户按模型名选模型时，能找到对应的 base_url / protocol / api_key。
-- api_key 与 llm_models.api_key 同款 AES-256-GCM 加密（app/server 的 api-key-crypto.ts，
-- 密钥 .env 的 LLM_CONFIG_ENC_KEY，未设用 dev key）。
-- 幂等：CREATE TABLE IF NOT EXISTS，可重复执行。

CREATE TABLE IF NOT EXISTS llm_plans (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  plan_key VARCHAR(64) NOT NULL COMMENT '套餐键：vendor-plan_type，如 ali-token-plan / volc-coding-plan / deepseek-payg',
  vendor VARCHAR(32) NOT NULL COMMENT '厂商：alibaba/volcengine/deepseek/moonshot/local/apicursor 等',
  display_name VARCHAR(120) NOT NULL COMMENT '展示名，如 阿里云百炼 Token Plan',
  plan_type VARCHAR(20) NOT NULL DEFAULT 'payg' COMMENT '套餐类型：token_plan/coding_plan/agent_plan/payg/local/proxy',
  protocol VARCHAR(20) NOT NULL DEFAULT 'openai' COMMENT '接口协议：openai（OpenAI 兼容）/anthropic/custom',
  provider_type VARCHAR(24) NOT NULL DEFAULT 'openai' COMMENT '客户端适配器：openai/qwen/kimi/deepseek/local/anthropic',
  base_url VARCHAR(255) NOT NULL COMMENT '该协议对应的 API Base URL',
  api_key VARCHAR(500) NOT NULL COMMENT '加密存储的 API Key（与 llm_models 同款密文格式）',
  priority INT NOT NULL DEFAULT 100 COMMENT '同模型多渠道路由时的优先级，越大越优先',
  is_enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '渠道启停',
  source VARCHAR(120) DEFAULT NULL COMMENT '来源，如 claude:settings.json.ali / codex:config.toml / llm_models / manual',
  notes VARCHAR(255) DEFAULT NULL COMMENT '备注（探测状态等）',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uniq_llm_plans_key (plan_key),
  KEY idx_llm_plans_vendor (vendor, is_enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS llm_plan_models (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  plan_id BIGINT NOT NULL COMMENT 'llm_plans.id',
  model_id VARCHAR(120) NOT NULL COMMENT '请求上游时传的模型名，如 qwen3.8-max / deepseek-flash',
  model_key VARCHAR(120) DEFAULT NULL COMMENT '可选别名，如 local 指向 Qwen3.8-27B',
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uniq_llm_plan_models (plan_id, model_id),
  KEY idx_lpm_model_id (model_id),
  KEY idx_lpm_model_key (model_key),
  CONSTRAINT fk_lpm_plan FOREIGN KEY (plan_id) REFERENCES llm_plans (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
