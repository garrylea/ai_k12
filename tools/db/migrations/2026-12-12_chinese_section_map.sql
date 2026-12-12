-- 语文「按板块」专项：三张专属映射表（不动 questions 共享表）
-- 幂等：CREATE TABLE IF NOT EXISTS，可重跑。
CREATE TABLE IF NOT EXISTS paper_section_map (
  paper_id BIGINT NOT NULL,
  group_id VARCHAR(50) NOT NULL COMMENT '大题序号（一/二/三/四/五），来自 paper_questions.group_id',
  category VARCHAR(20) NOT NULL COMMENT 'basic/classical/famous_works/reading/writing',
  title VARCHAR(200) DEFAULT NULL COMMENT '大题原标题（证据留存）',
  PRIMARY KEY (paper_id, group_id),
  CONSTRAINT fk_psm_paper FOREIGN KEY (paper_id) REFERENCES exam_papers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS passage_genre (
  material_url VARCHAR(300) NOT NULL COMMENT '文章身份 = questions.material_url',
  genre VARCHAR(20) NOT NULL COMMENT 'non_continuous/narrative/argumentative',
  PRIMARY KEY (material_url)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS question_section_override (
  question_id BIGINT NOT NULL,
  category VARCHAR(20) NOT NULL COMMENT '与 map 同词表：basic/classical/famous_works/reading/writing',
  PRIMARY KEY (question_id),
  CONSTRAINT fk_qso_question FOREIGN KEY (question_id) REFERENCES questions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;