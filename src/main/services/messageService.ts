import type {
  CitationDto,
  CitationValidity,
  ConversationListMessagesInput,
  LearningMode,
  MessageDto,
  MessageResultType
} from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'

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

function mapMessage(row: MessageRow, refreshCitations: boolean): MessageDto {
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
    citations: row.role === 'assistant' ? loadCitations(row.id, refreshCitations) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function insertUserMessage(input: {
  conversationId: string
  content: string
  learningMode: LearningMode
  requestId: string
}): MessageDto {
  const db = getDb()
  const exists = db
    .prepare(`SELECT id, title FROM conversations WHERE id = ?`)
    .get(input.conversationId) as { id: string; title: string | null } | undefined
  if (!exists) throw notFoundError('对话不存在')

  const id = newId()
  const ts = nowIso()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO messages (
         id, conversation_id, role, content, learning_mode, result_type,
         request_id, error_code, retrieval_expanded, skill_session_id,
         self_explain_feedback, created_at, updated_at
       ) VALUES (?, ?, 'user', ?, ?, NULL, ?, NULL, 0, NULL, NULL, ?, ?)`
    ).run(id, input.conversationId, input.content, input.learningMode, input.requestId, ts, ts)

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
  citations?: CitationInsert[]
}): MessageDto {
  const db = getDb()
  const id = newId()
  const ts = nowIso()
  const citations = input.citations ?? []

  db.transaction(() => {
    db.prepare(
      `INSERT INTO messages (
         id, conversation_id, role, content, learning_mode, result_type,
         request_id, error_code, retrieval_expanded, skill_session_id,
         self_explain_feedback, created_at, updated_at
       ) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
    ).run(
      id,
      input.conversationId,
      input.content,
      input.learningMode,
      input.resultType,
      input.requestId,
      input.errorCode ?? null,
      input.retrievalExpanded ? 1 : 0,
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

    db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ?`).run(ts, input.conversationId)
  })()

  const row = db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as MessageRow
  return mapMessage(row, false)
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
