import type { Audience, SkillSessionItemDto, SkillSessionSummaryDto } from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'

export type SkillKind = 'feynman' | 'simon' | 'review'
export type SessionStatus = 'active' | 'completed' | 'abandoned' | 'switched'
export type ItemSourceType = 'material' | 'ai_organized'
export type ItemStatus = 'pending' | 'active' | 'recalled' | 'skipped'

export interface SkillSessionRow {
  id: string
  conversation_id: string
  skill: SkillKind
  status: SessionStatus
  audience: Audience
  document_id: string | null
  chapter_id: string | null
  knowledge_point: string | null
  current_step: string
  used_audience_default: number
  created_at: string
  updated_at: string
}

export interface SkillSessionItemRow {
  id: string
  session_id: string
  sort_order: number
  title: string
  source_type: ItemSourceType
  item_status: ItemStatus
  payload_json: string | null
  created_at: string
  updated_at: string
}

function mapItem(row: SkillSessionItemRow): SkillSessionItemDto {
  return {
    id: row.id,
    sortOrder: row.sort_order,
    title: row.title,
    sourceType: row.source_type,
    itemStatus: row.item_status
  }
}

export function toSummary(session: SkillSessionRow): SkillSessionSummaryDto {
  return {
    id: session.id,
    skill: session.skill,
    status: session.status,
    currentStep: session.current_step,
    knowledgePoint: session.knowledge_point,
    usedAudienceDefault: session.used_audience_default === 1,
    items: listItems(session.id)
  }
}

export function getActiveSession(conversationId: string): SkillSessionRow | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM skill_sessions
       WHERE conversation_id = ? AND status = 'active'
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(conversationId) as SkillSessionRow | undefined
  return row ?? null
}

export function getSessionById(id: string): SkillSessionRow | null {
  const row = getDb().prepare(`SELECT * FROM skill_sessions WHERE id = ?`).get(id) as
    SkillSessionRow | undefined
  return row ?? null
}

export function listItems(sessionId: string): SkillSessionItemDto[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM skill_session_items WHERE session_id = ? ORDER BY sort_order ASC, created_at ASC`
    )
    .all(sessionId) as SkillSessionItemRow[]
  return rows.map(mapItem)
}

export function createSession(input: {
  conversationId: string
  skill: SkillKind
  audience: Audience
  currentStep: string
  usedAudienceDefault: boolean
  knowledgePoint?: string | null
  documentId?: string | null
  chapterId?: string | null
}): SkillSessionRow {
  const db = getDb()
  const id = newId()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO skill_sessions (
       id, conversation_id, skill, status, audience,
       document_id, chapter_id, knowledge_point, current_step,
       used_audience_default, created_at, updated_at
     ) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.conversationId,
    input.skill,
    input.audience,
    input.documentId ?? null,
    input.chapterId ?? null,
    input.knowledgePoint ?? null,
    input.currentStep,
    input.usedAudienceDefault ? 1 : 0,
    ts,
    ts
  )
  return getSessionById(id)!
}

export function updateSession(
  id: string,
  patch: {
    currentStep?: string
    status?: SessionStatus
    knowledgePoint?: string | null
  }
): SkillSessionRow {
  const ts = nowIso()
  const cur = getSessionById(id)
  if (!cur) throw Object.assign(new Error('技能会话不存在'), { code: 'E_NOT_FOUND' })
  getDb()
    .prepare(
      `UPDATE skill_sessions SET
         current_step = ?,
         status = ?,
         knowledge_point = ?,
         updated_at = ?
       WHERE id = ?`
    )
    .run(
      patch.currentStep ?? cur.current_step,
      patch.status ?? cur.status,
      patch.knowledgePoint !== undefined ? patch.knowledgePoint : cur.knowledge_point,
      ts,
      id
    )
  return getSessionById(id)!
}

export function markSessionSwitched(conversationId: string): void {
  const active = getActiveSession(conversationId)
  if (!active) return
  updateSession(active.id, { status: 'switched' })
}

export function replaceSimonPoints(
  sessionId: string,
  points: Array<{ title: string; sourceType: ItemSourceType }>
): SkillSessionItemDto[] {
  const db = getDb()
  const ts = nowIso()
  db.transaction(() => {
    db.prepare(`DELETE FROM skill_session_items WHERE session_id = ?`).run(sessionId)
    const insert = db.prepare(
      `INSERT INTO skill_session_items (
         id, session_id, sort_order, title, source_type, item_status, payload_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    )
    let firstMaterial = -1
    points.forEach((p, i) => {
      if (firstMaterial < 0 && p.sourceType === 'material') firstMaterial = i
    })
    if (firstMaterial < 0 && points.length > 0) firstMaterial = 0
    points.forEach((p, i) => {
      const status: ItemStatus =
        i === firstMaterial ? 'active' : i < firstMaterial ? 'skipped' : 'pending'
      insert.run(newId(), sessionId, i, p.title, p.sourceType, status, ts, ts)
    })
  })()
  return listItems(sessionId)
}

export function addFeynmanStuckItems(
  sessionId: string,
  stuck: Array<{ title: string; note?: string }>
): void {
  if (stuck.length === 0) return
  const db = getDb()
  const ts = nowIso()
  const maxOrder = (
    db
      .prepare(
        `SELECT COALESCE(MAX(sort_order), -1) AS m FROM skill_session_items WHERE session_id = ?`
      )
      .get(sessionId) as { m: number }
  ).m
  const insert = db.prepare(
    `INSERT INTO skill_session_items (
       id, session_id, sort_order, title, source_type, item_status, payload_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'ai_organized', 'pending', ?, ?, ?)`
  )
  stuck.forEach((s, i) => {
    insert.run(
      newId(),
      sessionId,
      maxOrder + 1 + i,
      s.title,
      JSON.stringify({ kind: 'feynman_stuck', note: s.note ?? null }),
      ts,
      ts
    )
  })
}

export function confirmActivePoint(sessionId: string): {
  done: boolean
  nextTitle: string | null
} {
  const db = getDb()
  const items = db
    .prepare(`SELECT * FROM skill_session_items WHERE session_id = ? ORDER BY sort_order ASC`)
    .all(sessionId) as SkillSessionItemRow[]
  const active = items.find((i) => i.item_status === 'active')
  const ts = nowIso()
  if (active) {
    db.prepare(
      `UPDATE skill_session_items SET item_status = 'recalled', updated_at = ? WHERE id = ?`
    ).run(ts, active.id)
  }
  const pending = (
    db
      .prepare(
        `SELECT * FROM skill_session_items
         WHERE session_id = ? AND item_status = 'pending'
         ORDER BY sort_order ASC LIMIT 1`
      )
      .all(sessionId) as SkillSessionItemRow[]
  )[0]
  if (!pending) {
    return { done: true, nextTitle: null }
  }
  db.prepare(
    `UPDATE skill_session_items SET item_status = 'active', updated_at = ? WHERE id = ?`
  ).run(ts, pending.id)
  return { done: false, nextTitle: pending.title }
}

export function getActiveItemTitle(sessionId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT title FROM skill_session_items
       WHERE session_id = ? AND item_status = 'active'
       ORDER BY sort_order ASC LIMIT 1`
    )
    .get(sessionId) as { title: string } | undefined
  return row?.title ?? null
}
