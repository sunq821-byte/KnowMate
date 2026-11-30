import type Database from 'better-sqlite3'
import { backfillPublishedActiveFts } from './ftsSync'
import { V1_SCHEMA_SQL } from './migrations/v1Schema'
import { V2_CHUNKS_FTS_SQL } from './migrations/v2Schema'
import { V3_MESSAGES_CITATIONS_SQL } from './migrations/v3Schema'

const TARGET_VERSION = 3

function nowIso(): string {
  return new Date().toISOString()
}

function seedAppSettings(db: Database.Database): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO app_settings (key, value) VALUES (@key, @value)`)
  insert.run({ key: 'library_created_at', value: nowIso() })
  insert.run({ key: 'default_audience', value: 'self' })
}

/**
 * 按 PRAGMA user_version 迁移。
 * v1 = DATABASE §8；v2 = chunks_fts（切片 5）；v3 = messages + citations（阶段 2 直接解答）。
 */
export function migrate(db: Database.Database): void {
  const row = db.pragma('user_version', { simple: true }) as number
  const current = typeof row === 'number' ? row : 0

  if (current > TARGET_VERSION) {
    throw new Error(`Database user_version ${current} is newer than supported ${TARGET_VERSION}`)
  }

  if (current < 1) {
    db.exec(V1_SCHEMA_SQL)
    seedAppSettings(db)
    db.pragma(`user_version = 1`)
  }

  if ((db.pragma('user_version', { simple: true }) as number) < 2) {
    db.exec(V2_CHUNKS_FTS_SQL)
    db.pragma(`user_version = 2`)
  }

  if ((db.pragma('user_version', { simple: true }) as number) < 3) {
    db.exec(V3_MESSAGES_CITATIONS_SQL)
    db.pragma(`user_version = 3`)
  }

  backfillPublishedActiveFts(db)
}
