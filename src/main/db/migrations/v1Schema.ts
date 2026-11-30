/** DATABASE.md §8 — 与 001_v1.sql 保持同步；运行时由此模块加载，避免 asar/.sql 路径问题 */
export const V1_SCHEMA_SQL = `
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  content_hash TEXT,
  byte_size INTEGER,
  page_count INTEGER,
  status TEXT NOT NULL,
  warning TEXT,
  active_generation INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX ix_documents_hash
  ON documents(content_hash)
  WHERE content_hash IS NOT NULL;

CREATE TABLE parse_tasks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  target_generation INTEGER NOT NULL,
  error_code TEXT,
  success_pages TEXT,
  failed_pages TEXT,
  started_at TEXT,
  ended_at TEXT
);

CREATE INDEX ix_parse_tasks_document ON parse_tasks(document_id);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  index_generation INTEGER NOT NULL,
  parent_id TEXT,
  title TEXT NOT NULL,
  level INTEGER,
  page_start INTEGER,
  page_end INTEGER,
  source_type TEXT NOT NULL CHECK (source_type IN ('toc','inferred','full','manual'))
);

CREATE INDEX ix_chapters_doc_gen ON chapters(document_id, index_generation);

CREATE TABLE chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  index_generation INTEGER NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  text TEXT NOT NULL,
  published INTEGER NOT NULL CHECK (published IN (0,1)),
  created_at TEXT NOT NULL
);

CREATE INDEX ix_chunks_recall
  ON chunks(document_id, chapter_id, index_generation, published);

CREATE INDEX ix_chunks_published_gen
  ON chunks(published, index_generation);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  audience TEXT CHECK (
    audience IS NULL OR audience IN ('student','self','exam','professional')
  ),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('library','documents','chapters')),
  last_opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE conversation_scopes (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (conversation_id, document_id, chapter_id)
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`
