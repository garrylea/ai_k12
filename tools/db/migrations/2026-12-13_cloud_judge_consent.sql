-- 2026-12-13 云端判题一次性同意。
-- unasked=未问过；allowed=同意使用云端判题；denied=拒绝（结果页自评）。
-- 幂等：列已存在时跳过。
SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'student_settings'
    AND COLUMN_NAME = 'cloud_judge_consent'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE student_settings ADD COLUMN cloud_judge_consent VARCHAR(10) NOT NULL DEFAULT 'unasked' COMMENT 'unasked|allowed|denied：云端判题一次性同意' AFTER sound_enabled",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;