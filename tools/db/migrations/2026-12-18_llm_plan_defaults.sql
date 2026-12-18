-- 2026-12-18 llm_plan_models 增加 is_default：同名模型被多个渠道提供时标记默认渠道
-- （label_model_tags.py 解析模型名时优先命中 is_default=1 的行，再按 OpenAI 协议优先 / priority DESC）。
-- 同一 model_id 全局至多一行为默认，由后台 setDefault 事务维护（先清同名再置位）。
-- 幂等：列已存在时跳过 ADD COLUMN，可重复执行。

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'llm_plan_models'
    AND COLUMN_NAME = 'is_default'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE llm_plan_models ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0 COMMENT '同名模型默认渠道标记（全局至多一行为 1）' AFTER model_key",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
