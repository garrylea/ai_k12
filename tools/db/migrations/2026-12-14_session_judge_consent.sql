-- 2026-12-14 云端判题同意由「按学生存储」改为「会话级随请求携带」。
-- 1) exam_sessions 新增 judge_consent：本次考试的云端判题选择，NULL = 未选择。
-- 2) 删除 student_settings.cloud_judge_consent（旧的一次性按学生同意，已废弃）。
-- 幂等：列已存在/不存在时分别跳过对应 DDL。

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND COLUMN_NAME = 'judge_consent'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE exam_sessions ADD COLUMN judge_consent VARCHAR(10) DEFAULT NULL COMMENT 'allowed|denied；本次考试云端判题选择；NULL=未选择' AFTER subject_id",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_old_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'student_settings'
    AND COLUMN_NAME = 'cloud_judge_consent'
);
SET @ddl := IF(
  @has_old_col = 1,
  'ALTER TABLE student_settings DROP COLUMN cloud_judge_consent',
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;