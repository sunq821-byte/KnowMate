import Database from 'better-sqlite3'

const db = new Database(':memory:')
db.exec(`CREATE VIRTUAL TABLE chunks_fts USING fts5(chunk_id UNINDEXED, text, tokenize='unicode61')`)
db.prepare('INSERT INTO chunks_fts(chunk_id,text) VALUES(?,?)').run('a', '牛顿 顿第')
const rows = db.prepare(`SELECT chunk_id FROM chunks_fts f WHERE f MATCH ?`).all('"牛顿"')
console.log('alias ok', rows)
const rows2 = db
  .prepare(
    `SELECT c.chunk_id FROM chunks_fts f JOIN (SELECT 'a' AS id) c ON c.id = f.chunk_id WHERE f MATCH ?`
  )
  .all('"牛顿"')
console.log('join ok', rows2)