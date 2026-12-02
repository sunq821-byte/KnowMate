/** DATABASE §9.1 — web_references；user_version 3 → 4 */
export const V4_WEB_REFERENCES_SQL = `
CREATE TABLE IF NOT EXISTS web_references (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_web_references_message
  ON web_references(message_id, sort_order);
`
