-- 2026-12-17 教研人工修改模型标签后，自动打标不得覆盖：
-- questions.model_tag_source 记录 model_tagged_at 来源（llm=自动脚本，manual=教研人工）。
-- 幂等：列已存在时跳过 ADD COLUMN；存量已打标时间戳回填 'llm'（只写 NULL 行，可重复执行）。

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'questions'
    AND COLUMN_NAME = 'model_tag_source'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE questions ADD COLUMN model_tag_source VARCHAR(10) DEFAULT NULL COMMENT 'llm|manual：model_tagged_at 来源；manual=人工改过，自动打标不得覆盖' AFTER model_tagged_at",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE questions q
   SET q.model_tag_source = 'llm',
       q.updated_at = q.updated_at
 WHERE q.model_tag_source IS NULL
   AND q.model_tagged_at IS NOT NULL;
