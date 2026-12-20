-- 2026-12-20 真题选题测试：给 exam_sessions 增加范围字段。
-- scope_key: full=整卷模拟；selected:<排序题号逗号拼接>=选题测试。
-- question_ids: 选题测试展开后的题目 ID 数组（排序去重）；NULL=整卷。
-- 幂等：列/索引存在则跳过。

SET @has_scope_key := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND COLUMN_NAME = 'scope_key'
);
SET @ddl := IF(
  @has_scope_key = 0,
  "ALTER TABLE exam_sessions ADD COLUMN scope_key VARCHAR(512) NOT NULL DEFAULT 'full' COMMENT 'full=整卷模拟；selected:<排序题号逗号拼接>=选题测试' AFTER subject_id",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_question_ids := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND COLUMN_NAME = 'question_ids'
);
SET @ddl := IF(
  @has_question_ids = 0,
  "ALTER TABLE exam_sessions ADD COLUMN question_ids JSON DEFAULT NULL COMMENT '选题测试展开后的题目ID数组（排序去重）；NULL=整卷' AFTER scope_key",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_idx_scope := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'exam_sessions'
    AND INDEX_NAME = 'idx_es_student_paper_scope'
);
SET @ddl := IF(
  @has_idx_scope = 0,
  'ALTER TABLE exam_sessions ADD KEY idx_es_student_paper_scope (student_id, paper_id, status, scope_key)',
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
