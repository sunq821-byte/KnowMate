import type { Audience } from '../../shared/ipc'
import { getDb } from '../db/connection'

const AUDIENCES: ReadonlySet<string> = new Set(['student', 'self', 'exam', 'professional'])

export function isAudience(value: unknown): value is Audience {
  return typeof value === 'string' && AUDIENCES.has(value)
}

export function getSetting(key: string): string | null {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(key, value)
}

export function clearSetting(key: string): void {
  getDb().prepare(`DELETE FROM app_settings WHERE key = ?`).run(key)
}

export function getDefaultAudience(): Audience {
  const raw = getSetting('default_audience')
  if (isAudience(raw)) return raw
  setSetting('default_audience', 'self')
  return 'self'
}

export function setDefaultAudience(audience: Audience): Audience {
  if (!isAudience(audience)) {
    throw Object.assign(new Error('audience 无效'), { code: 'E_VALIDATION' })
  }
  setSetting('default_audience', audience)
  return audience
}

export function getLastConversationId(): string | null {
  return getSetting('last_conversation_id')
}

export function setLastConversationId(id: string): void {
  setSetting('last_conversation_id', id)
}

export function clearLastConversationId(): void {
  clearSetting('last_conversation_id')
}
