CREATE TABLE IF NOT EXISTS paper_practice_batch_records (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  session_id     BIGINT       NOT NULL,
  student_id     BIGINT       NOT NULL,
  subject_id     BIGINT       NOT NULL,
  paper_id       BIGINT       NOT NULL COMMENT 'exam_papers.id；有意不建外键，试卷重灌不删历史',
  batch_key      VARCHAR(255) NOT NULL COMMENT '按 question_ids 升序逗号拼接，同会话内幂等',
  title          VARCHAR(120) NOT NULL,
  question_ids   JSON         NOT NULL,
  total_count    SMALLINT     NOT NULL DEFAULT 0 COMMENT '原卷题号组数，不是小问行数',
  correct_count  SMALLINT     NOT NULL DEFAULT 0,
  unscored_count SMALLINT     NOT NULL DEFAULT 0,
  completed_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uniq_ppbr_session_batch (session_id, batch_key),
  KEY idx_ppbr_student_time (student_id, completed_at),
  KEY idx_ppbr_student_subject_time (student_id, subject_id, completed_at),
  CONSTRAINT fk_ppbr_session
    FOREIGN KEY (session_id) REFERENCES special_practice_sessions (id) ON DELETE CASCADE,
  CONSTRAINT fk_ppbr_student
    FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
