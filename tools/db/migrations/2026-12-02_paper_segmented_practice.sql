-- 数学 / 物理真题卷分段练习（2026-12-02）
-- 一次完整分段练习复用 special_practice_sessions 一行；paper_id 有意不建外键，
-- 避免试卷内容重灌/删除时卡住历史练习记录。

SET @has_paper_id := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_id'
);
SET @sql := IF(@has_paper_id = 0,
  'ALTER TABLE special_practice_sessions ADD COLUMN paper_id BIGINT DEFAULT NULL AFTER question_count',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_paper_batch_size := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_batch_size'
);
SET @sql := IF(@has_paper_batch_size = 0,
  'ALTER TABLE special_practice_sessions ADD COLUMN paper_batch_size TINYINT DEFAULT NULL AFTER paper_id',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 稳定 UID 含学生、试卷和尝试序号；BIGINT 极值组合会超过原 CHAR(36)。
SET @uid_type := (
  SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'session_uid'
  LIMIT 1
);
SET @sql := IF(@uid_type <> 'varchar',
  'ALTER TABLE special_practice_sessions MODIFY session_uid VARCHAR(64) NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'special_practice_sessions'
    AND INDEX_NAME = 'idx_sps_student_paper'
);
SET @sql := IF(@has_idx = 0,
  'ALTER TABLE special_practice_sessions ADD KEY idx_sps_student_paper (student_id, paper_id, started_at)',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
