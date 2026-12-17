-- 2026-12-17 数学中考模型标签改为增量补齐：questions 增加已处理时间标记。
-- 含义：label_model_tags.py 成功处理（包括判定「无模型标签」的空结果）后写入；
-- NULL = 尚未处理（新导入、重灌重建、上次失败待重试）。
-- 存量已打标的题回填标记；之前空结果的题保持 NULL，下次增量运行重判一次即可。
-- 幂等：列已存在时跳过 ADD COLUMN；回填只写 NULL 行，可重复执行。

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'questions'
    AND COLUMN_NAME = 'model_tagged_at'
);
SET @ddl := IF(
  @has_col = 0,
  "ALTER TABLE questions ADD COLUMN model_tagged_at DATETIME(3) DEFAULT NULL COMMENT '数学中考模型标签已处理时间（含无标签结果）；NULL=未处理' AFTER is_active",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE questions q
   SET q.model_tagged_at = CURRENT_TIMESTAMP(3),
       q.updated_at = q.updated_at
 WHERE q.model_tagged_at IS NULL
   AND EXISTS (
     SELECT 1 FROM question_model_tags t WHERE t.question_id = q.id
   );
