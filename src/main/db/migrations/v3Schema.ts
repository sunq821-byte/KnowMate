/** DATABASE §9.1 — messages + citations；user_version 2 → 3 */
export const V3_MESSAGES_CITATIONS_SQL = `
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL DEFAULT '',
  learning_mode TEXT CHECK (
    learning_mode IS NULL OR learning_mode IN ('direct', 'feynman', 'simon', 'review')
  ),
  result_type TEXT CHECK (
    result_type IS NULL OR result_type IN (
      'answered', 'insufficient', 'general_knowledge', 'stopped', 'failed'
    )
  ),
  request_id TEXT,
  error_code TEXT,
  retrieval_expanded INTEGER NOT NULL DEFAULT 0
    CHECK (retrieval_expanded IN (0, 1)),
  skill_session_id TEXT,
  self_explain_feedback TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_request ON messages(request_id);

CREATE TABLE IF NOT EXISTS citations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  chunk_id TEXT,
  document_id TEXT,
  document_filename_snapshot TEXT NOT NULL,
  chapter_title_snapshot TEXT,
  page_start INTEGER,
  page_end INTEGER,
  snippet_text_snapshot TEXT NOT NULL,
  validity TEXT NOT NULL CHECK (
    validity IN ('valid', 'chunk_missing', 'document_deleted')
  ),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_citations_message ON citations(message_id, sort_order);
`
