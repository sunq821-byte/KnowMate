import type {
  CitationDto,
  CitationValidity,
  ConversationListMessagesInput,
  LearningMode,
  MessageDto,
  MessageResultType,
  SelfExplainFeedbackDto,
  WebReferenceDto
} from '../../shared/ipc'
import { SELF_EXPLAIN_DISCLAIMER, WEB_REFERENCE_LABEL } from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'

/** PRD FR-REC-001 / TC-EX-11：本地落库失败时对用户可见，不得伪装成发送成功 */
export const REPLY_SAVE_FAILED_CODE = 'E_REPLY_SAVE_FAILED'
export const REPLY_SAVE_FAILED_MESSAGE = '这次对话可能没有保存'

function replySaveFailedError(): Error {
  const err = new Error(REPLY_SAVE_FAILED_MESSAGE) as Error & { code: string }
  err.code = REPLY_SAVE_FAILED_CODE
  return err
}

function requireDb() {
  try {
    return getDb()
  } catch {
    throw replySaveFailedError()
  }
}

interface MessageRow {
  id: string
  conversation_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  learning_mode: LearningMode | null
  result_type: MessageResultType | null
  request_id: string | null
  error_code: string | null
  retrieval_expanded: number
  skill_session_id: string | null
  self_explain_feedback: string | null
  created_at: string
  updated_at: string
}

interface CitationRow {
  id: string
  message_id: string
  chunk_id: string | null
  document_id: string | null
  document_filename_snapshot: string
  chapter_title_snapshot: string | null
  page_start: number | null
  page_end: number | null
  snippet_text_snapshot: string
  validity: CitationValidity
  sort_order: number
  created_at: string
}

export interface CitationInsert {
  chunkId: string | null
  documentId: string | null
  documentFilename: string
  chapterTitle: string | null
  pageStart: number | null
  pageEnd: number | null
  snippetText: string
  validity: CitationValidity
  sortOrder: number
}

export interface WebReferenceInsert {
  url: string
  title: string | null
  sortOrder: number
}

interface WebRefRow {
  id: string
  message_id: string
  url: string
  title: string | null
  sort_order: number
  created_at: string
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function recomputeValidity(row: CitationRow): CitationValidity {
  if (!row.document_id) return 'document_deleted'
  const doc = getDb().prepare(`SELECT id FROM documents WHERE id = ?`).get(row.document_id) as
    { id: string } | undefined
  if (!doc) return 'document_deleted'

  if (!row.chunk_id) return 'chunk_missing'
  const chunk = getDb()
    .prepare(
      `SELECT c.id FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.id = ?
         AND c.document_id = ?
         AND c.published = 1
         AND c.index_generation = d.active_generation`
    )
    .get(row.chunk_id, row.document_id) as { id: string } | undefined
  if (!chunk) return 'chunk_missing'
  return 'valid'
}

function mapCitation(row: CitationRow, refresh: boolean): CitationDto {
  const validity = refresh ? recomputeValidity(row) : row.validity
  if (refresh && validity !== row.validity) {
    getDb().prepare(`UPDATE citations SET validity = ? WHERE id = ?`).run(validity, row.id)
  }
  return {
    id: row.id,
    messageId: row.message_id,
    chunkId: row.chunk_id,
    documentId: row.document_id,
    documentFilename: row.document_filename_snapshot,
    chapterTitle: row.chapter_title_snapshot,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    snippetText: row.snippet_text_snapshot,
    validity,
    sortOrder: row.sort_order
  }
}

function loadCitations(messageId: string, refresh: boolean): CitationDto[] {
  const rows = getDb()
    .prepare(`SELECT * FROM citations WHERE message_id = ? ORDER BY sort_order ASC, created_at ASC`)
    .all(messageId) as CitationRow[]
  return rows.map((r) => mapCitation(r, refresh))
}

function loadWebReferences(messageId: string): WebReferenceDto[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM web_references WHERE message_id = ? ORDER BY sort_order ASC, created_at ASC`
    )
    .all(messageId) as WebRefRow[]
  return rows.map((r) => ({
    id: r.id,
    messageId: r.message_id,
    url: r.url,
    title: r.title,
    label: WEB_REFERENCE_LABEL,
    sortOrder: r.sort_order
  }))
}

function parseSelfExplainFeedback(raw: string | null): SelfExplainFeedbackDto | null {
  if (!raw) return null
  try {
    const obj = JSON.parse(raw) as Partial<SelfExplainFeedbackDto>
    if (!obj || typeof obj !== 'object') return null
    const mapItems = (
      list: unknown
    ): { text: string; citationIds: string[] }[] => {
      if (!Array.isArray(list)) return []
      const out: { text: string; citationIds: string[] }[] = []
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const text = (item as { text?: unknown }).text
        if (typeof text !== 'string' || !text.trim()) continue
        const idsRaw =
          (item as { citationIds?: unknown }).citationIds ??
          (item as { citation_ids?: unknown }).citation_ids
        const citationIds: string[] = []
        if (Array.isArray(idsRaw)) {
          for (const id of idsRaw) {
            if (typeof id === 'string' && id.trim()) citationIds.push(id.trim())
          }
        }
        out.push({ text: text.trim(), citationIds })
      }
      return out
    }
    const short =
      obj.shortInput === true ||
      (obj as { short_input?: unknown }).short_input === true
    return {
      covered: mapItems(obj.covered),
      missing: mapItems(obj.missing),
      confused: mapItems(obj.confused),
      disclaimer: SELF_EXPLAIN_DISCLAIMER,
      ...(short ? { shortInput: true } : {})
    }
  } catch {
    return null
  }
}

function serializeSelfExplainFeedback(fb: SelfExplainFeedbackDto): string {
  return JSON.stringify({
    covered: fb.covered.map((i) => ({ text: i.text, citation_ids: i.citationIds })),
    missing: fb.missing.map((i) => ({ text: i.text, citation_ids: i.citationIds })),
    confused: fb.confused.map((i) => ({ text: i.text, citation_ids: i.citationIds })),
    disclaimer: SELF_EXPLAIN_DISCLAIMER,
    ...(fb.shortInput ? { short_input: true } : {})
  })
}

function mapMessage(row: MessageRow, refreshCitations: boolean): MessageDto {
  const isAssistant = row.role === 'assistant'
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    learningMode: row.learning_mode,
    resultType: row.result_type,
    requestId: row.request_id,
    errorCode: row.error_code,
    retrievalExpanded: row.retrieval_expanded === 1,
    skillSessionId: row.skill_session_id ?? null,
    selfExplainFeedback: isAssistant ? parseSelfExplainFeedback(row.self_explain_feedback) : null,
    citations: isAssistant ? loadCitations(row.id, refreshCitations) : [],
    webReferences: isAssistant ? loadWebReferences(row.id) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function insertUserMessage(input: {
  conversationId: string
  content: string
  learningMode: LearningMode
  requestId: string
  skillSessionId?: string | null
}): MessageDto {
  const db = requireDb()
  const exists = db
    .prepare(`SELECT id, title FROM conversations WHERE id = ?`)
    .get(input.conversationId) as { id: string; title: string | null } | undefined
  if (!exists) throw notFoundError('对话不存在')

  const id = newId()
  const ts = nowIso()
  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO messages (
           id, conversation_id, role, content, learning_mode, result_type,
           request_id, error_code, retrieval_expanded, skill_session_id,
           self_explain_feedback, created_at, updated_at
         ) VALUES (?, ?, 'user', ?, ?, NULL, ?, NULL, 0, ?, NULL, ?, ?)`
      ).run(
        id,
        input.conversationId,
        input.content,
        input.learningMode,
        input.requestId,
        input.skillSessionId ?? null,
        ts,
        ts
      )

      if (!exists.title) {
        const title = input.content.trim().slice(0, 20)
        db.prepare(
          `UPDATE conversations SET title = ?, updated_at = ?, last_opened_at = ? WHERE id = ?`
        ).run(title || '新对话', ts, ts, input.conversationId)
      } else {
        db.prepare(`UPDATE conversations SET updated_at = ?, last_opened_at = ? WHERE id = ?`).run(
          ts,
          ts,
          input.conversationId
        )
      }
    })()
  } catch (err) {
    if ((err as { code?: string }).code?.startsWith('E_')) throw err
    throw replySaveFailedError()
  }

  const row = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as MessageRow
  return mapMessage(row, false)
}

export function insertAssistantMessage(input: {
  conversationId: string
  content: string
  learningMode: LearningMode
  resultType: MessageResultType
  requestId: string
  errorCode?: string | null
  retrievalExpanded?: boolean
  skillSessionId?: string | null
  selfExplainFeedback?: SelfExplainFeedbackDto | null
  citations?: CitationInsert[]
  webReferences?: WebReferenceInsert[]
}): MessageDto {
  const db = requireDb()
  const id = newId()
  const ts = nowIso()
  const citations = input.citations ?? []
  const webReferences = input.webReferences ?? []
  const feedbackJson = input.selfExplainFeedback
    ? serializeSelfExplainFeedback(input.selfExplainFeedback)
    : null

  try {
    db.transaction(() => {
      db.prepare(
        `INSERT INTO messages (
           id, conversation_id, role, content, learning_mode, result_type,
           request_id, error_code, retrieval_expanded, skill_session_id,
           self_explain_feedback, created_at, updated_at
         ) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.conversationId,
        input.content,
        input.learningMode,
        input.resultType,
        input.requestId,
        input.errorCode ?? null,
        input.retrievalExpanded ? 1 : 0,
        input.skillSessionId ?? null,
        feedbackJson,
        ts,
        ts
      )

      const insertCite = db.prepare(
        `INSERT INTO citations (
           id, message_id, chunk_id, document_id, document_filename_snapshot,
           chapter_title_snapshot, page_start, page_end, snippet_text_snapshot,
           validity, sort_order, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const c of citations) {
        insertCite.run(
          newId(),
          id,
          c.chunkId,
          c.documentId,
          c.documentFilename,
          c.chapterTitle,
          c.pageStart,
          c.pageEnd,
          c.snippetText,
          c.validity,
          c.sortOrder,
          ts
        )
      }

      const insertWeb = db.prepare(
        `INSERT INTO web_references (id, message_id, url, title, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      for (const w of webReferences) {
        insertWeb.run(newId(), id, w.url, w.title, w.sortOrder, ts)
      }

      db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(ts, input.conversationId)
    })()
  } catch (err) {
    if ((err as { code?: string }).code?.startsWith('E_')) throw err
    throw replySaveFailedError()
  }

  const row = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as MessageRow
  return mapMessage(row, false)
}

/** 本对话最近一条助手消息（按 created_at） */
export function getLastAssistantMessage(conversationId: string): MessageDto | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND role = 'assistant'
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(conversationId) as MessageRow | undefined
  return row ? mapMessage(row, false) : null
}

export function listMessages(input: ConversationListMessagesInput): MessageDto[] {
  if (!input?.conversationId) throw validationError('conversationId 必填')
  const exists = getDb()
    .prepare(`SELECT id FROM conversations WHERE id = ?`)
    .get(input.conversationId)
  if (!exists) throw notFoundError('对话不存在')

  const limit =
    typeof input.limit === 'number' && input.limit > 0 ? Math.min(input.limit, 500) : 500
  let sql = `SELECT * FROM messages WHERE conversation_id = ?`
  const bind: unknown[] = [input.conversationId]
  if (input.beforeCreatedAt) {
    sql += ` AND created_at < ?`
    bind.push(input.beforeCreatedAt)
  }
  sql += ` ORDER BY created_at ASC LIMIT ?`
  bind.push(limit)

  const rows = getDb()
    .prepare(sql)
    .all(...bind) as MessageRow[]
  return rows.map((r) => mapMessage(r, true))
}

export function getCitationsForMessage(messageId: string): CitationDto[] {
  if (!messageId) throw validationError('messageId 必填')
  const msg = getDb().prepare(`SELECT id FROM messages WHERE id = ?`).get(messageId)
  if (!msg) throw notFoundError('消息不存在')
  return loadCitations(messageId, true)
}

/**
 * 启动修复：尾部 user 无同 request_id 的 assistant → 补 failed + E_REPLY_INTERRUPTED
 */
export function repairOrphanUserMessages(): number {
  const db = getDb()
  const orphans = db
    .prepare(
      `SELECT m.*
       FROM messages m
       WHERE m.role = 'user'
         AND m.request_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM messages a
           WHERE a.conversation_id = m.conversation_id
             AND a.role = 'assistant'
             AND a.request_id = m.request_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM messages n
           WHERE n.conversation_id = m.conversation_id
             AND n.created_at > m.created_at
         )`
    )
    .all() as MessageRow[]

  let n = 0
  for (const row of orphans) {
    insertAssistantMessage({
      conversationId: row.conversation_id,
      content: '上次回复未完成（应用在生成过程中退出）。请重新发送问题。',
      learningMode: row.learning_mode ?? 'direct',
      resultType: 'failed',
      requestId: row.request_id!,
      errorCode: 'E_REPLY_INTERRUPTED',
      retrievalExpanded: false,
      citations: []
    })
    n += 1
  }
  return n
}

/** 删除资料后：把仍指向该 document 的 citation 标为 document_deleted */
export function markCitationsDocumentDeleted(documentId: string): void {
  getDb()
    .prepare(
      `UPDATE citations
       SET validity = 'document_deleted', chunk_id = NULL
       WHERE document_id = ? AND validity != 'document_deleted'`
    )
    .run(documentId)
}
