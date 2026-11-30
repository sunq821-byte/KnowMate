import type Database from 'better-sqlite3'
import { cjkBigram } from '../services/cjkBigram'

export interface FtsChunkRow {
  id: string
  document_id: string
  chapter_id: string | null
  index_generation: number
  text: string
}

/** 须在调用方事务内：幂等写入 FTS */
export function upsertChunkFts(db: Database.Database, chunk: FtsChunkRow): void {
  db.prepare(`DELETE FROM chunks_fts WHERE chunk_id = ?`).run(chunk.id)
  db.prepare(
    `INSERT INTO chunks_fts (chunk_id, document_id, chapter_id, index_generation, text)
     VALUES (?, ?, ?, ?, ?)`
  ).run(
    chunk.id,
    chunk.document_id,
    chunk.chapter_id ?? '',
    chunk.index_generation,
    cjkBigram(chunk.text)
  )
}

export function deleteChunkFts(db: Database.Database, chunkId: string): void {
  db.prepare(`DELETE FROM chunks_fts WHERE chunk_id = ?`).run(chunkId)
}

export function deleteFtsByDocument(db: Database.Database, documentId: string): void {
  db.prepare(`DELETE FROM chunks_fts WHERE document_id = ?`).run(documentId)
}

export function deleteFtsByDocumentGeneration(
  db: Database.Database,
  documentId: string,
  generation: number
): void {
  db.prepare(`DELETE FROM chunks_fts WHERE document_id = ? AND index_generation = ?`).run(
    documentId,
    generation
  )
}

export function backfillPublishedActiveFts(db: Database.Database): { inserted: number } {
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, c.chapter_id, c.index_generation, c.text
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.published = 1 AND c.index_generation = d.active_generation`
    )
    .all() as FtsChunkRow[]

  const tx = db.transaction(() => {
    for (const row of rows) {
      upsertChunkFts(db, row)
    }
  })
  tx()
  return { inserted: rows.length }
}

export interface FtsIntegrityReport {
  ok: boolean
  publishedActiveCount: number
  ftsCount: number
  missingInFts: string[]
  extraInFts: string[]
}

export function checkFtsIntegrity(db: Database.Database): FtsIntegrityReport {
  const published = db
    .prepare(
      `SELECT c.id AS id
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.published = 1 AND c.index_generation = d.active_generation`
    )
    .all() as Array<{ id: string }>

  const fts = db.prepare(`SELECT chunk_id AS id FROM chunks_fts`).all() as Array<{
    id: string
  }>

  const pubSet = new Set(published.map((r) => r.id))
  const ftsSet = new Set(fts.map((r) => r.id))

  const missingInFts: string[] = []
  const extraInFts: string[] = []
  for (const id of pubSet) {
    if (!ftsSet.has(id)) missingInFts.push(id)
  }
  for (const id of ftsSet) {
    if (!pubSet.has(id)) extraInFts.push(id)
  }

  return {
    ok: missingInFts.length === 0 && extraInFts.length === 0,
    publishedActiveCount: pubSet.size,
    ftsCount: ftsSet.size,
    missingInFts,
    extraInFts
  }
}
