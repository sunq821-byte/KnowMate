/** DATABASE §9.2 — practice_sets / questions / attempts；user_version 6 → 7 */
export const V7_PRACTICE_SQL = `
CREATE TABLE IF NOT EXISTS practice_sets (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  knowledge_point TEXT,
  requested_count INTEGER NOT NULL CHECK (requested_count IN (3, 5, 8)),
  actual_count INTEGER NOT NULL DEFAULT 0 CHECK (actual_count >= 0),
  status TEXT NOT NULL CHECK (
    status IN (
      'generating', 'ready', 'in_progress', 'completed', 'failed', 'abandoned'
    )
  ),
  count_note TEXT,
  fail_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_practice_sets_conversation
  ON practice_sets(conversation_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_practice_sets_document
  ON practice_sets(document_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS practice_questions (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES practice_sets(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  stem TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('single', 'short')),
  options_json TEXT,
  correct_index INTEGER,
  explanation TEXT,
  knowledge_point TEXT,
  chunk_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  file_name TEXT NOT NULL,
  chapter_title TEXT,
  check_status TEXT NOT NULL CHECK (check_status IN ('shown', 'discarded')),
  discard_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_practice_questions_set
  ON practice_questions(set_id, sort_order);

CREATE TABLE IF NOT EXISTS practice_attempts (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES practice_questions(id) ON DELETE CASCADE,
  answer_payload TEXT NOT NULL,
  result TEXT NOT NULL CHECK (
    result IN ('correct', 'wrong', 'received_feedback')
  ),
  feedback_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (question_id)
);

CREATE INDEX IF NOT EXISTS idx_practice_attempts_question
  ON practice_attempts(question_id);
`
