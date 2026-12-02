/**
 * 需要再看（DATABASE §9.4 / FR-REC-002 自述侧）
 */
import type {
  NeedReviewItemDto,
  NeedReviewListInput,
  NeedReviewSourceType
} from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'
import { KNOWLEDGE_POINT_SNIPPET_CHARS } from '../ai/prompts/selfExplain'

interface NeedReviewRow {
  id: string
  knowledge_point: string
  document_id: string | null
  chapter_id: string | null
  conversation_id: string | null
  source_type: NeedReviewSourceType
  note: string | null
  hit_count: number
  last_at: string
  created_at: string
  removed_at: string | null
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function mapRow(row: NeedReviewRow): NeedReviewItemDto {
  return {
    id: row.id,
    knowledgePoint: row.knowledge_point,
    documentId: row.document_id,
    chapterId: row.chapter_id,
    conversationId: row.conversation_id,
    sourceType: row.source_type,
    note: row.note,
    hitCount: row.hit_count,
    lastAt: row.last_at,
    createdAt: row.created_at
  }
}

/** DATABASE §9.4.2：会话知识点 → scope 章名 → 自述前 N 字 → 占位 */
export function resolveNeedReviewKnowledgePoint(input: {
  sessionKnowledgePoint?: string | null
  scopeChapterTitle?: string | null
  userContent: string
}): string {
  const fromSession = input.sessionKnowledgePoint?.trim()
  if (fromSession) return fromSession.slice(0, 120)
  const fromChapter = input.scopeChapterTitle?.trim()
  if (fromChapter) return fromChapter.slice(0, 120)
  const snippet = input.userContent.trim().slice(0, KNOWLEDGE_POINT_SNIPPET_CHARS)
  if (snippet) return snippet
  return '（未命名知识点）'
}

export function getScopeChapterTitle(conversationId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT ch.title AS title
       FROM conversation_scopes cs
       JOIN chapters ch ON ch.id = cs.chapter_id AND ch.document_id = cs.document_id
       WHERE cs.conversation_id = ? AND cs.chapter_id != ''
       ORDER BY cs.document_id, cs.chapter_id
       LIMIT 1`
    )
    .get(conversationId) as { title: string } | undefined
  return row?.title?.trim() || null
}

export function getScopeDocumentChapterIds(conversationId: string): {
  documentId: string | null
  chapterId: string | null
} {
  const row = getDb()
    .prepare(
      `SELECT document_id, chapter_id
       FROM conversation_scopes
       WHERE conversation_id = ?
       ORDER BY document_id, chapter_id
       LIMIT 1`
    )
    .get(conversationId) as { document_id: string; chapter_id: string } | undefined
  if (!row) return { documentId: null, chapterId: null }
  return {
    documentId: row.document_id || null,
    chapterId: row.chapter_id && row.chapter_id !== '' ? row.chapter_id : null
  }
}

export function upsertNeedReview(input: {
  knowledgePoint: string
  documentId?: string | null
  chapterId?: string | null
  conversationId?: string | null
  sourceType: NeedReviewSourceType
  note?: string | null
}): NeedReviewItemDto {
  const kp = input.knowledgePoint.trim() || '（未命名知识点）'
  const documentId = input.documentId ?? null
  const chapterId = input.chapterId ?? null
  const db = getDb()
  const ts = nowIso()

  const existing = db
    .prepare(
      `SELECT * FROM need_review
       WHERE knowledge_point = ?
         AND ((document_id IS NULL AND ? IS NULL) OR document_id = ?)
         AND ((chapter_id IS NULL AND ? IS NULL) OR chapter_id = ?)
       LIMIT 1`
    )
    .get(kp, documentId, documentId, chapterId, chapterId) as NeedReviewRow | undefined

  if (existing) {
    const nextHit = existing.hit_count + 1
    db.prepare(
      `UPDATE need_review SET
         hit_count = ?,
         last_at = ?,
         note = ?,
         source_type = ?,
         conversation_id = ?,
         removed_at = NULL
       WHERE id = ?`
    ).run(
      nextHit,
      ts,
      input.note ?? existing.note,
      input.sourceType,
      input.conversationId ?? existing.conversation_id,
      existing.id
    )
    const row = db.prepare(`SELECT * FROM need_review WHERE id = ?`).get(existing.id) as NeedReviewRow
    return mapRow(row)
  }

  const id = newId()
  db.prepare(
    `INSERT INTO need_review (
       id, knowledge_point, document_id, chapter_id, conversation_id,
       source_type, note, hit_count, last_at, created_at, removed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`
  ).run(
    id,
    kp,
    documentId,
    chapterId,
    input.conversationId ?? null,
    input.sourceType,
    input.note ?? null,
    ts,
    ts
  )
  const row = db.prepare(`SELECT * FROM need_review WHERE id = ?`).get(id) as NeedReviewRow
  return mapRow(row)
}

export function listNeedReview(input?: NeedReviewListInput): NeedReviewItemDto[] {
  const includeRemoved = input?.includeRemoved === true
  const sql = includeRemoved
    ? `SELECT * FROM need_review ORDER BY last_at DESC`
    : `SELECT * FROM need_review WHERE removed_at IS NULL ORDER BY last_at DESC`
  const rows = getDb().prepare(sql).all() as NeedReviewRow[]
  return rows.map(mapRow)
}

export function getNeedReviewById(id: string): NeedReviewItemDto | null {
  if (!id || typeof id !== 'string') throw validationError('id 必填')
  const row = getDb().prepare(`SELECT * FROM need_review WHERE id = ?`).get(id) as
    | NeedReviewRow
    | undefined
  if (!row || row.removed_at) return null
  return mapRow(row)
}

export function removeNeedReview(id: string): { removedId: string } {
  if (!id || typeof id !== 'string') throw validationError('id 必填')
  const db = getDb()
  const row = db.prepare(`SELECT id, removed_at FROM need_review WHERE id = ?`).get(id) as
    | { id: string; removed_at: string | null }
    | undefined
  if (!row) throw notFoundError('需要再看条目不存在')
  if (!row.removed_at) {
    db.prepare(`UPDATE need_review SET removed_at = ? WHERE id = ?`).run(nowIso(), id)
  }
  return { removedId: id }
}
