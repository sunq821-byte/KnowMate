import type {
  ConversationScope,
  RetrievalExpansionChapter,
  RetrievalHitDto,
  RetrievalSearchResult
} from '../../shared/ipc'
import { getDb } from '../db/connection'
import { queryToMatch, queryToMatchRelaxed } from './cjkBigram'

export const RETRIEVAL_MAX_HITS = 6

/** FR-IDX-002：低于此命中数视为「不足」，可触发最多一次扩大（待验证阈值） */
export const RETRIEVAL_EXPAND_MIN_HITS = 1

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function retrievalError(message: string, cause?: unknown): Error {
  return Object.assign(new Error(message), { code: 'E_RETRIEVAL_FAILED', cause })
}

function loadScopeFromConversation(conversationId: string): ConversationScope {
  const row = getDb()
    .prepare(`SELECT scope_kind FROM conversations WHERE id = ?`)
    .get(conversationId) as { scope_kind: string } | undefined
  if (!row) throw notFoundError('对话不存在')

  const scopes = getDb()
    .prepare(
      `SELECT document_id, chapter_id FROM conversation_scopes
       WHERE conversation_id = ?
       ORDER BY document_id, chapter_id`
    )
    .all(conversationId) as Array<{ document_id: string; chapter_id: string }>

  if (row.scope_kind === 'library') return { kind: 'library' }
  if (row.scope_kind === 'documents') {
    return {
      kind: 'documents',
      documentIds: scopes.map((s) => s.document_id)
    }
  }
  return {
    kind: 'chapters',
    items: scopes.map((s) => ({
      documentId: s.document_id,
      chapterId: s.chapter_id
    }))
  }
}

interface HitRow {
  chunk_id: string
  document_id: string
  chapter_id: string | null
  page_start: number | null
  page_end: number | null
  text: string
  file_name: string
}

interface ChapterRow {
  id: string
  parent_id: string | null
  title: string
  page_start: number | null
}

function loadActiveChapters(documentId: string): ChapterRow[] {
  return getDb()
    .prepare(
      `SELECT c.id, c.parent_id, c.title, c.page_start
       FROM chapters c
       JOIN documents d ON d.id = c.document_id
       WHERE c.document_id = ?
         AND c.index_generation = d.active_generation
       ORDER BY c.page_start ASC, c.title ASC`
    )
    .all(documentId) as ChapterRow[]
}

/** 同教材：父章 + 排序邻章（FR-IDX-002 / DATABASE §11） */
function expandChapterIds(documentId: string, chapterId: string): ChapterRow[] {
  const chapters = loadActiveChapters(documentId)
  const target = chapters.find((c) => c.id === chapterId)
  if (!target) return []

  const picked = new Map<string, ChapterRow>()
  const add = (ch: ChapterRow | undefined): void => {
    if (ch) picked.set(ch.id, ch)
  }
  add(target)

  if (target.parent_id) {
    add(chapters.find((c) => c.id === target.parent_id))
  }

  const parentKey = target.parent_id ?? '__root__'
  const siblings = chapters.filter((c) => (c.parent_id ?? '__root__') === parentKey)
  const sIdx = siblings.findIndex((c) => c.id === chapterId)
  if (sIdx > 0) add(siblings[sIdx - 1])
  if (sIdx >= 0 && sIdx < siblings.length - 1) add(siblings[sIdx + 1])

  return [...picked.values()]
}

function hitsFromRows(rows: HitRow[]): RetrievalHitDto[] {
  return rows.map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    chapterId: r.chapter_id,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    text: r.text,
    fileName: r.file_name
  }))
}

function runFtsSearch(params: {
  match: string
  scope: ConversationScope
  chapterFilter?: Array<{ documentId: string; chapterId: string }>
}): RetrievalHitDto[] {
  const db = getDb()
  let sql = `
    SELECT c.id AS chunk_id, c.document_id, c.chapter_id,
           c.page_start, c.page_end, c.text, d.file_name
    FROM chunks_fts
    JOIN chunks c ON c.id = chunks_fts.chunk_id
    JOIN documents d ON d.id = c.document_id
    WHERE chunks_fts MATCH ?
      AND c.published = 1
      AND c.index_generation = d.active_generation
      AND d.active_generation > 0
  `
  const bind: unknown[] = [params.match]

  if (params.scope.kind === 'documents') {
    const placeholders = params.scope.documentIds.map(() => '?').join(',')
    sql += ` AND c.document_id IN (${placeholders})`
    bind.push(...params.scope.documentIds)
  } else if (params.scope.kind === 'library') {
    /* 全库 */
  } else if (params.chapterFilter?.length) {
    const parts = params.chapterFilter
      .map(() => '(c.document_id = ? AND c.chapter_id = ?)')
      .join(' OR ')
    sql += ` AND (${parts})`
    for (const item of params.chapterFilter) {
      bind.push(item.documentId, item.chapterId)
    }
  }

  sql += ` LIMIT ?`
  bind.push(RETRIEVAL_MAX_HITS)

  const rows = db.prepare(sql).all(...bind) as HitRow[]
  return hitsFromRows(rows)
}

function isInsufficient(hits: RetrievalHitDto[]): boolean {
  return hits.length < RETRIEVAL_EXPAND_MIN_HITS
}

/**
 * 按 scope 召回已发布 active 代片段；library 不扩大；documents/chapters 最多扩大一次。
 */
export function searchRetrieval(input: {
  query: string
  scope?: ConversationScope
  conversationId?: string
}): RetrievalSearchResult {
  const q = (input.query ?? '').trim()
  if (!q) throw validationError('query 不能为空')

  let scope: ConversationScope
  if (input.scope) {
    scope = input.scope
  } else if (input.conversationId) {
    scope = loadScopeFromConversation(input.conversationId)
  } else {
    scope = { kind: 'library' }
  }

  if (scope.kind === 'documents' && (!scope.documentIds || scope.documentIds.length === 0)) {
    return { hits: [], expanded: false }
  }
  if (scope.kind === 'chapters' && (!scope.items || scope.items.length === 0)) {
    return { hits: [], expanded: false }
  }

  const match = queryToMatch(q)
  if (!match) throw validationError('query 无有效检索词')

  try {
    let expanded = false
    let expandedTo: RetrievalExpansionChapter[] | undefined
    let expansionNote: string | undefined
    let hits: RetrievalHitDto[]

    if (scope.kind === 'library') {
      hits = runFtsSearch({ match, scope })
      // 与 documents 相同：命中不足时在全库内放宽为 OR 再检索一次（不扩大资料范围）
      if (isInsufficient(hits)) {
        const relaxed = queryToMatchRelaxed(q)
        if (relaxed && relaxed !== match) {
          const retry = runFtsSearch({ match: relaxed, scope })
          if (retry.length > hits.length) {
            hits = retry
            return {
              hits,
              expanded: true,
              expansionNote: '全库关键词匹配不足，已放宽为任一关键词命中并再检索一次（仍仅限已发布片段）。'
            }
          }
        }
      }
      return { hits, expanded: false }
    }

    if (scope.kind === 'documents') {
      hits = runFtsSearch({ match, scope })
      if (isInsufficient(hits)) {
        const relaxed = queryToMatchRelaxed(q)
        if (relaxed && relaxed !== match) {
          const retry = runFtsSearch({ match: relaxed, scope })
          if (retry.length > hits.length) {
            hits = retry
            expanded = true
            expansionNote = '当前范围在所选教材内命中不足，已放宽关键词匹配并再检索一次（仍仅限这些教材）。'
          }
        }
      }
      return { hits, expanded, expansionNote }
    }

    // chapters
    const strictFilter = scope.items.map((i) => ({
      documentId: i.documentId,
      chapterId: i.chapterId
    }))
    hits = runFtsSearch({ match, scope, chapterFilter: strictFilter })

    if (isInsufficient(hits)) {
      const byDoc = new Map<string, ChapterRow[]>()
      for (const item of scope.items) {
        for (const ch of expandChapterIds(item.documentId, item.chapterId)) {
          const list = byDoc.get(item.documentId) ?? []
          if (!list.some((c) => c.id === ch.id)) list.push(ch)
          byDoc.set(item.documentId, list)
        }
      }
      const wideFilter: Array<{ documentId: string; chapterId: string }> = []
      for (const [documentId, rows] of byDoc) {
        for (const ch of rows) {
          wideFilter.push({ documentId, chapterId: ch.id })
        }
      }

      const onlyStrict = new Set(strictFilter.map((f) => `${f.documentId}:${f.chapterId}`))
      const hasWider = wideFilter.some((f) => !onlyStrict.has(`${f.documentId}:${f.chapterId}`))
      if (hasWider) {
        const retry = runFtsSearch({ match, scope, chapterFilter: wideFilter })
        if (retry.length > hits.length) {
          hits = retry
          expanded = true
          expandedTo = []
          for (const [documentId, rows] of byDoc) {
            for (const ch of rows) {
              if (!onlyStrict.has(`${documentId}:${ch.id}`)) {
                expandedTo.push({ documentId, chapterId: ch.id, title: ch.title })
              }
            }
          }
          const titles =
            expandedTo.length > 0
              ? expandedTo.map((e) => e.title).join('、')
              : '相邻或父章节'
          expansionNote = `检索范围已扩大到同一教材内的相邻或父章节：${titles}`
        }
      }
    }

    return { hits, expanded, expandedTo, expansionNote }
  } catch (err) {
    if ((err as { code?: string }).code === 'E_VALIDATION') throw err
    throw retrievalError('检索失败', err)
  }
}