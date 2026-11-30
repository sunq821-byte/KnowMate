import { app } from 'electron'
import Database from 'better-sqlite3'
import { join } from 'path'
import { migrate } from './migrate'

let db: Database.Database | null = null

export function getDbPath(): string {
  return join(app.getPath('userData'), 'knowmate.sqlite')
}

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call openDatabase() first.')
  }
  return db
}

export function openDatabase(): Database.Database {
  if (db) return db

  const path = getDbPath()
  db = new Database(path)
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

export function closeDatabase(): void {
  if (db) {
    db.close()
    db = null
  }
}
