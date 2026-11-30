/** DATABASE §6.1 / TECH_STACK §7.3 — chunks_fts；text 列为 CJK bigram 后串 */
export const V2_CHUNKS_FTS_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  chunk_id UNINDEXED,
  document_id UNINDEXED,
  chapter_id UNINDEXED,
  index_generation UNINDEXED,
  text,
  tokenize = 'unicode61'
);
`
