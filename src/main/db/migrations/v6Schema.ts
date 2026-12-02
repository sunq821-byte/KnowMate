/** DATABASE §9.4 — need_review；user_version 5 → 6 */
export const V6_NEED_REVIEW_SQL = `
CREATE TABLE IF NOT EXISTS need_review (
  id TEXT PRIMARY KEY,
  knowledge_point TEXT NOT NULL,
  document_id TEXT,
  chapter_id TEXT,
  conversation_id TEXT,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('self_explain', 'feynman', 'quiz', 'other')
  ),
  note TEXT,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  last_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  removed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_need_review_active_last
  ON need_review(last_at DESC)
  WHERE removed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_need_review_upsert_key
  ON need_review(knowledge_point, document_id, chapter_id);
`
