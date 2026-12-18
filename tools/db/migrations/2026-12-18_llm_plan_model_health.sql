-- 2026-12-18 llm_plan_models 增加：打标默认模型标记 + 最近一次可用性测试结果（供后台/CLI 展示）。
-- is_label_default：label_model_tags.py 不传 --model 时使用的默认模型（全局至多一行为 1，由后台事务维护）。
-- last_test_ok：NULL=未测试，1=可用，0=不可用；last_test_message 存失败原因或成功样例（截断 500）。
-- 幂等：每列独立 information_schema 守卫，可重复执行。

SET @ddl := (
  SELECT IF(COUNT(*) = 0,
    "ALTER TABLE llm_plan_models ADD COLUMN is_label_default TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'label_model_tags.py 默认模型（全局至多一行为 1）' AFTER is_default",
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'llm_plan_models' AND COLUMN_NAME = 'is_label_default'
);
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @ddl := (
  SELECT IF(COUNT(*) = 0,
    "ALTER TABLE llm_plan_models ADD COLUMN last_test_at DATETIME(3) DEFAULT NULL COMMENT '最近一次可用性测试时间' AFTER is_enabled",
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'llm_plan_models' AND COLUMN_NAME = 'last_test_at'
);
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @ddl := (
  SELECT IF(COUNT(*) = 0,
    "ALTER TABLE llm_plan_models ADD COLUMN last_test_ok TINYINT(1) DEFAULT NULL COMMENT '最近一次可用性测试结果：NULL=未测试，1=可用，0=不可用' AFTER last_test_at",
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'llm_plan_models' AND COLUMN_NAME = 'last_test_ok'
);
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @ddl := (
  SELECT IF(COUNT(*) = 0,
    "ALTER TABLE llm_plan_models ADD COLUMN last_test_message VARCHAR(500) DEFAULT NULL COMMENT '最近一次可用性测试详情（成功样例或失败原因）' AFTER last_test_ok",
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'llm_plan_models' AND COLUMN_NAME = 'last_test_message'
);
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
