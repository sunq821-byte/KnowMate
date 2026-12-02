import type Database from 'better-sqlite3'
import { backfillPublishedActiveFts } from './ftsSync'
import { V1_SCHEMA_SQL } from './migrations/v1Schema'
import { V2_CHUNKS_FTS_SQL } from './migrations/v2Schema'
import { V3_MESSAGES_CITATIONS_SQL } from './migrations/v3Schema'
import { V4_WEB_REFERENCES_SQL } from './migrations/v4Schema'
import { V5_SKILL_SESSIONS_SQL } from './migrations/v5Schema'
import { V6_NEED_REVIEW_SQL } from './migrations/v6Schema'
import { V7_PRACTICE_SQL } from './migrations/v7Schema'

const TARGET_VERSION = 7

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
 * v1=§8；v2=chunks_fts；v3=messages+citations；v4=web_references；v5=skill_sessions；
 * v6=need_review；v7=practice_*。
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

  if ((db.pragma('user_version', { simple: true }) as number) < 4) {
    db.exec(V4_WEB_REFERENCES_SQL)
    db.pragma(`user_version = 4`)
  }

  if ((db.pragma('user_version', { simple: true }) as number) < 5) {
    db.exec(V5_SKILL_SESSIONS_SQL)
    db.pragma(`user_version = 5`)
  }

  if ((db.pragma('user_version', { simple: true }) as number) < 6) {
    db.exec(V6_NEED_REVIEW_SQL)
    db.pragma(`user_version = 6`)
  }

  if ((db.pragma('user_version', { simple: true }) as number) < 7) {
    db.exec(V7_PRACTICE_SQL)
    db.pragma(`user_version = 7`)
  }

  backfillPublishedActiveFts(db)
}
