/** DATABASE §9.3 — skill_sessions + skill_session_items；user_version 4 → 5 */
export const V5_SKILL_SESSIONS_SQL = `
CREATE TABLE IF NOT EXISTS skill_sessions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  skill TEXT NOT NULL CHECK (skill IN ('feynman', 'simon', 'review')),
  status TEXT NOT NULL CHECK (
    status IN ('active', 'completed', 'abandoned', 'switched')
  ),
  audience TEXT NOT NULL CHECK (
    audience IN ('student', 'self', 'exam', 'professional')
  ),
  document_id TEXT,
  chapter_id TEXT,
  knowledge_point TEXT,
  current_step TEXT NOT NULL,
  used_audience_default INTEGER NOT NULL DEFAULT 0
    CHECK (used_audience_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_sessions_conversation
  ON skill_sessions(conversation_id, updated_at);

CREATE TABLE IF NOT EXISTS skill_session_items (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES skill_sessions(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('material', 'ai_organized')),
  item_status TEXT NOT NULL CHECK (
    item_status IN ('pending', 'active', 'recalled', 'skipped')
  ),
  payload_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skill_session_items_session
  ON skill_session_items(session_id, sort_order);
`
