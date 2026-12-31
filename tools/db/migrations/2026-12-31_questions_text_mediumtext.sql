-- 2026-12-31 教研端题目五字段长度上限 20000 → 50000 字符：
-- questions.content / answer / explanation / approach / material_text 由 TEXT
-- 扩为 MEDIUMTEXT（TEXT 上限 65535 字节 ≈ 2 万汉字，放不下 5 万汉字）。
-- 幂等：仅当列仍为 text 时才 MODIFY。

SET @need_alter := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'questions'
    AND COLUMN_NAME IN ('content', 'answer', 'explanation', 'approach', 'material_text')
    AND DATA_TYPE IN ('tinytext', 'text')
);
SET @ddl := IF(
  @need_alter > 0,
  'ALTER TABLE questions
     MODIFY COLUMN content MEDIUMTEXT NOT NULL,
     MODIFY COLUMN answer MEDIUMTEXT NOT NULL,
     MODIFY COLUMN explanation MEDIUMTEXT DEFAULT NULL,
     MODIFY COLUMN approach MEDIUMTEXT DEFAULT NULL,
     MODIFY COLUMN material_text MEDIUMTEXT DEFAULT NULL',
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
