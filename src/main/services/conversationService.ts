import type {
  Audience,
  ConversationCreateInput,
  ConversationDto,
  ConversationRemoveInput,
  ConversationRenameInput,
  ConversationScope,
  ConversationSetAudienceInput,
  ConversationSetScopeInput
} from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'
import {
  clearLastConversationId,
  getLastConversationId,
  isAudience,
  setLastConversationId
} from './appSettingsService'

interface ConversationRow {
  id: string
  title: string | null
  audience: string | null
  scope_kind: 'library' | 'documents' | 'chapters'
  last_opened_at: string | null
  created_at: string
  updated_at: string
}

interface ScopeRow {
  document_id: string
  chapter_id: string
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function dbError(message: string, cause?: unknown): Error {
  return Object.assign(new Error(message), { code: 'E_DB_ERROR', cause })
}

function loadScope(conversationId: string, scopeKind: ConversationRow['scope_kind']): ConversationScope {
  const rows = getDb()
    .prepare(
      `SELECT document_id, chapter_id FROM conversation_scopes
       WHERE conversation_id = ?
       ORDER BY document_id, chapter_id`
    )
    .all(conversationId) as ScopeRow[]

  if (scopeKind === 'library') {
    return { kind: 'library' }
  }
  if (scopeKind === 'documents') {
    return {
      kind: 'documents',
      documentIds: rows.map((r) => r.document_id)
    }
  }
  return {
    kind: 'chapters',
    items: rows.map((r) => ({
      documentId: r.document_id,
      chapterId: r.chapter_id
    }))
  }
}

function toDto(row: ConversationRow): ConversationDto {
  const audience =
    row.audience && isAudience(row.audience) ? (row.audience as Audience) : null
  return {
    id: row.id,
    title: row.title,
    audience,
    scope: loadScope(row.id, row.scope_kind),
    lastOpenedAt: row.last_opened_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function getRow(id: string): ConversationRow | undefined {
  return getDb().prepare(`SELECT * FROM conversations WHERE id = ?`).get(id) as
    | ConversationRow
    | undefined
}

function assertScope(scope: ConversationScope): void {
  if (scope.kind === 'library') return

  if (scope.kind === 'documents') {
    if (!Array.isArray(scope.documentIds) || scope.documentIds.length === 0) {
      throw validationError('documents 范围不能为空')
    }
    const uniq = new Set(scope.documentIds)
    if (uniq.size !== scope.documentIds.length) {
      throw validationError('documents 范围含重复 id')
    }
    for (const documentId of scope.documentIds) {
      const doc = getDb()
        .prepare(`SELECT id FROM documents WHERE id = ?`)
        .get(documentId)
      if (!doc) throw validationError(`资料不存在: ${documentId}`)
    }
    return
  }

  if (scope.kind === 'chapters') {
    if (!Array.isArray(scope.items) || scope.items.length === 0) {
      throw validationError('chapters 范围不能为空')
    }
    for (const item of scope.items) {
      const doc = getDb()
        .prepare(`SELECT id, active_generation FROM documents WHERE id = ?`)
        .get(item.documentId) as { id: string; active_generation: number } | undefined
      if (!doc) throw validationError(`资料不存在: ${item.documentId}`)
      const chapter = getDb()
        .prepare(
          `SELECT id FROM chapters
           WHERE id = ? AND document_id = ? AND index_generation = ?`
        )
        .get(item.chapterId, item.documentId, doc.active_generation)
      if (!chapter) {
        throw validationError(`章节不存在或不属于该教材当前 generation: ${item.chapterId}`)
      }
    }
  }
}

function replaceScopeRows(conversationId: string, scope: ConversationScope): void {
  const db = getDb()
  db.prepare(`DELETE FROM conversation_scopes WHERE conversation_id = ?`).run(conversationId)

  if (scope.kind === 'library') return

  const insert = db.prepare(
    `INSERT INTO conversation_scopes (conversation_id, document_id, chapter_id)
     VALUES (?, ?, ?)`
  )

  if (scope.kind === 'documents') {
    for (const documentId of scope.documentIds) {
      insert.run(conversationId, documentId, '')
    }
    return
  }

  for (const item of scope.items) {
    insert.run(conversationId, item.documentId, item.chapterId)
  }
}

export function listConversations(): ConversationDto[] {
  try {
    const rows = getDb()
      .prepare(`SELECT * FROM conversations ORDER BY updated_at DESC`)
      .all() as ConversationRow[]
    return rows.map(toDto)
  } catch (err) {
    throw dbError('读取对话列表失败', err)
  }
}

export function searchConversations(query: string): ConversationDto[] {
  const trimmed = query.trim()
  if (trimmed.length < 1 || trimmed.length > 200) {
    throw validationError('搜索词长度须为 1～200')
  }
  try {
    const lower = trimmed.toLowerCase()
    const rows = getDb()
      .prepare(
        `SELECT * FROM conversations
         WHERE title IS NOT NULL
         ORDER BY updated_at DESC`
      )
      .all() as ConversationRow[]
    // 阶段 1：标题子串、大小写不敏感；空标题不命中
    return rows
      .filter((r) => (r.title ?? '').toLowerCase().includes(lower))
      .map(toDto)
  } catch (err) {
    throw dbError('搜索对话失败', err)
  }
}

export function createConversation(input: ConversationCreateInput = {}): ConversationDto {
  const scope: ConversationScope = input.scope ?? { kind: 'library' }
  assertScope(scope)

  let audience: Audience | null = null
  if (input.audience !== undefined) {
    if (input.audience !== null && !isAudience(input.audience)) {
      throw validationError('audience 无效')
    }
    audience = input.audience
  }

  const id = newId()
  const ts = nowIso()
  const scopeKind = scope.kind

  try {
    const db = getDb()
    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO conversations
          (id, title, audience, scope_kind, last_opened_at, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?)`
      ).run(id, audience, scopeKind, ts, ts, ts)
      replaceScopeRows(id, scope)
      setLastConversationId(id)
    })
    tx()
    return toDto(getRow(id)!)
  } catch (err) {
    if ((err as { code?: string }).code === 'E_VALIDATION') throw err
    throw dbError('创建对话失败', err)
  }
}

export function openConversation(id: string): ConversationDto {
  const row = getRow(id)
  if (!row) throw notFoundError('对话不存在')

  const ts = nowIso()
  try {
    const db = getDb()
    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE conversations
         SET last_opened_at = ?
         WHERE id = ?`
      ).run(ts, id)
      setLastConversationId(id)
    })
    tx()
    return toDto(getRow(id)!)
  } catch (err) {
    throw dbError('打开对话失败', err)
  }
}

export function setConversationScope(input: ConversationSetScopeInput): ConversationDto {
  const row = getRow(input.conversationId)
  if (!row) throw notFoundError('对话不存在')
  assertScope(input.scope)

  const ts = nowIso()
  try {
    const db = getDb()
    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE conversations
         SET scope_kind = ?, updated_at = ?
         WHERE id = ?`
      ).run(input.scope.kind, ts, input.conversationId)
      replaceScopeRows(input.conversationId, input.scope)
    })
    tx()
    return toDto(getRow(input.conversationId)!)
  } catch (err) {
    if ((err as { code?: string }).code === 'E_VALIDATION') throw err
    throw dbError('设置对话范围失败', err)
  }
}

export function setConversationAudience(input: ConversationSetAudienceInput): ConversationDto {
  const row = getRow(input.conversationId)
  if (!row) throw notFoundError('对话不存在')
  if (input.audience !== null && !isAudience(input.audience)) {
    throw validationError('audience 无效')
  }

  const ts = nowIso()
  try {
    getDb()
      .prepare(
        `UPDATE conversations
         SET audience = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(input.audience, ts, input.conversationId)
    return toDto(getRow(input.conversationId)!)
  } catch (err) {
    throw dbError('设置对话人群失败', err)
  }
}

export function renameConversation(input: ConversationRenameInput): ConversationDto {
  const row = getRow(input.conversationId)
  if (!row) throw notFoundError('对话不存在')
  if (typeof input.title !== 'string') {
    throw validationError('title 必填')
  }
  const title = input.title.trim()
  if (title.length < 1 || title.length > 40) {
    throw validationError('标题长度须为 1～40')
  }

  const ts = nowIso()
  try {
    getDb()
      .prepare(
        `UPDATE conversations
         SET title = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(title, ts, input.conversationId)
    return toDto(getRow(input.conversationId)!)
  } catch (err) {
    throw dbError('重命名对话失败', err)
  }
}

export function removeConversation(input: ConversationRemoveInput): { removedId: string } {
  const row = getRow(input.conversationId)
  if (!row) throw notFoundError('对话不存在')

  try {
    const db = getDb()
    const tx = db.transaction(() => {
      db.prepare(`DELETE FROM conversations WHERE id = ?`).run(input.conversationId)
      if (getLastConversationId() === input.conversationId) {
        clearLastConversationId()
      }
    })
    tx()
    return { removedId: input.conversationId }
  } catch (err) {
    throw dbError('删除对话失败', err)
  }
}

/** 读 last_conversation_id；目标已不存在则清键并返回 null */
export function resolveLastConversationId(): string | null {
  const id = getLastConversationId()
  if (!id) return null
  const row = getRow(id)
  if (!row) {
    clearLastConversationId()
    return null
  }
  return id
}
