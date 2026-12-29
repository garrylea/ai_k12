-- 2026-12-29 试卷分段练习按组限时。
-- 每个原卷题号组（每次下发 1/2/3 题）独立计时：
--   paper_group_question_ids: 当前组全部题目 ID（按 ID 升序逗号拼接），未开始/已确认清空为 NULL
--   paper_group_deadline_at: 当前组截止时间（开始本组时写入）
--   paper_group_timed_out_at: 当前组因超时自动交组的时刻（非 NULL 表示结果页按超时展示）
-- 幂等：列存在则跳过。

SET @has_group_question_ids := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_group_question_ids'
);
SET @ddl := IF(
  @has_group_question_ids = 0,
  "ALTER TABLE special_practice_sessions ADD COLUMN paper_group_question_ids VARCHAR(512) DEFAULT NULL COMMENT '分段练习当前组题目ID（升序逗号拼接）；NULL=尚未开始或已结束本组' AFTER paper_batch_size",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_group_deadline := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_group_deadline_at'
);
SET @ddl := IF(
  @has_group_deadline = 0,
  "ALTER TABLE special_practice_sessions ADD COLUMN paper_group_deadline_at DATETIME(3) DEFAULT NULL COMMENT '分段练习当前组截止时间' AFTER paper_group_question_ids",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_group_timed_out := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'special_practice_sessions'
    AND COLUMN_NAME = 'paper_group_timed_out_at'
);
SET @ddl := IF(
  @has_group_timed_out = 0,
  "ALTER TABLE special_practice_sessions ADD COLUMN paper_group_timed_out_at DATETIME(3) DEFAULT NULL COMMENT '分段练习当前组超时自动交组时刻；NULL=非超时' AFTER paper_group_deadline_at",
  'SELECT 1'
);
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
