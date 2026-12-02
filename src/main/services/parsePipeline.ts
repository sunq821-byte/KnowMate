import { app, BrowserWindow } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'
import type { ParseProgressEvent } from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'
import { deleteFtsByDocumentGeneration, upsertChunkFts } from '../db/ftsSync'
import { extractPdfFromPath, type OutlineNode } from './pdfExtract'

/** 切块参数（待验证，可调） */
export const CHUNK_MAX_CHARS = 1200
export const CHUNK_OVERLAP = 100
/** 全书可用字符低于此值 → no_text */
export const MIN_USABLE_CHARS = 20

const IN_PROGRESS = new Set(['queued', 'parsing', 'indexing'])

interface TaskRow {
  id: string
  document_id: string
  status: string
  target_generation: number
}

interface DocRow {
  id: string
  storage_path: string
  status: string
  active_generation: number
  warning: string | null
  page_count: number | null
}

interface BuiltChapter {
  id: string
  parentId: string | null
  title: string
  level: number
  pageStart: number | null
  pageEnd: number | null
  sourceType: 'toc' | 'inferred' | 'full'
}

interface BuiltChunk {
  id: string
  chapterId: string | null
  pageStart: number
  pageEnd: number
  text: string
}

interface ActiveRun {
  documentId: string
  taskId: string
  cancelRequested: boolean
}

let pumping = false
let activeRun: ActiveRun | null = null
/** wipeAll：阻止再 kick 新任务 */
let haltedForWipe = false

function emitProgress(event: ParseProgressEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('knowmate:parse:progress', event)
    }
  }
}

function userDataRoot(): string {
  return app.getPath('userData')
}

function resolveStorageAbs(storagePath: string): string {
  if (storagePath.includes(':') || storagePath.startsWith('/') || storagePath.startsWith('\\')) {
    return storagePath
  }
  return join(userDataRoot(), storagePath)
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function updateDocStatus(
  documentId: string,
  status: string,
  extra?: { warning?: string | null; pageCount?: number | null; activeGeneration?: number }
): void {
  const ts = nowIso()
  const db = getDb()
  const row = db
    .prepare(`SELECT warning, page_count, active_generation FROM documents WHERE id = ?`)
    .get(documentId) as
    { warning: string | null; page_count: number | null; active_generation: number } | undefined
  if (!row) return

  const warning = extra && 'warning' in extra ? (extra.warning ?? null) : row.warning
  const pageCount = extra && extra.pageCount != null ? extra.pageCount : row.page_count
  const activeGeneration =
    extra?.activeGeneration != null ? extra.activeGeneration : row.active_generation

  db.prepare(
    `UPDATE documents
     SET status = ?, warning = ?, page_count = ?, active_generation = ?, updated_at = ?
     WHERE id = ?`
  ).run(status, warning, pageCount, activeGeneration, ts, documentId)
}

function updateTask(
  taskId: string,
  patch: {
    status: string
    errorCode?: string | null
    successPages?: string | null
    failedPages?: string | null
    startedAt?: string | null
    endedAt?: string | null
  }
): void {
  getDb()
    .prepare(
      `UPDATE parse_tasks
       SET status = ?,
           error_code = COALESCE(?, error_code),
           success_pages = COALESCE(?, success_pages),
           failed_pages = COALESCE(?, failed_pages),
           started_at = COALESCE(?, started_at),
           ended_at = COALESCE(?, ended_at)
       WHERE id = ?`
    )
    .run(
      patch.status,
      patch.errorCode ?? null,
      patch.successPages ?? null,
      patch.failedPages ?? null,
      patch.startedAt ?? null,
      patch.endedAt ?? null,
      taskId
    )
}

/**
 * 旧索引仍发布时文档应回到的状态：上次成功发布该代的任务结果（ready / partial）。
 * 不能用 documents.status：reparse 入队时已改成 queued。
 */
function publishedStatus(documentId: string, generation: number): 'ready' | 'partial' {
  const row = getDb()
    .prepare(
      `SELECT status FROM parse_tasks
       WHERE document_id = ? AND target_generation = ? AND status IN ('ready','partial')
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(documentId, generation) as { status: string } | undefined
  return row?.status === 'partial' ? 'partial' : 'ready'
}

function deleteGenerationData(documentId: string, generation: number): void {
  const db = getDb()
  // FTS 无 FK CASCADE：先清 FTS 再删业务行
  deleteFtsByDocumentGeneration(db, documentId, generation)
  db.prepare(`DELETE FROM chunks WHERE document_id = ? AND index_generation = ?`).run(
    documentId,
    generation
  )
  db.prepare(`DELETE FROM chapters WHERE document_id = ? AND index_generation = ?`).run(
    documentId,
    generation
  )
}

function splitTextToChunks(text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.length <= CHUNK_MAX_CHARS) return [trimmed]
  const parts: string[] = []
  let start = 0
  while (start < trimmed.length) {
    const end = Math.min(start + CHUNK_MAX_CHARS, trimmed.length)
    parts.push(trimmed.slice(start, end))
    if (end >= trimmed.length) break
    start = Math.max(end - CHUNK_OVERLAP, start + 1)
  }
  return parts
}

function flattenOutlinePages(
  nodes: OutlineNode[],
  pageCount: number
): Array<{ title: string; pageStart: number; pageEnd: number; level: number }> {
  const rows: Array<{ title: string; pageStart: number; level: number }> = []

  const walk = (list: OutlineNode[], level: number): void => {
    for (const n of list) {
      const pageStart = n.pageStart != null && n.pageStart >= 1 ? n.pageStart : 1
      rows.push({ title: n.title, pageStart, level })
      if (n.children.length) walk(n.children, level + 1)
    }
  }
  walk(nodes, 1)

  return rows.map((r, i) => {
    let pageEnd = pageCount
    for (let j = i + 1; j < rows.length; j++) {
      if (rows[j]!.level <= r.level) {
        pageEnd = Math.max(r.pageStart, rows[j]!.pageStart - 1)
        break
      }
    }
    return { title: r.title, pageStart: r.pageStart, pageEnd, level: r.level }
  })
}

function buildChaptersFromOutline(
  outline: OutlineNode[],
  pageCount: number
): BuiltChapter[] | null {
  if (!outline.length) return null
  const builtFlat = flattenOutlinePages(outline, pageCount)
  if (!builtFlat.length) return null

  const idByIndex: string[] = builtFlat.map(() => newId())
  const chapters: BuiltChapter[] = []

  for (let i = 0; i < builtFlat.length; i++) {
    const row = builtFlat[i]!
    let parentId: string | null = null
    if (row.level > 1) {
      for (let j = i - 1; j >= 0; j--) {
        if (builtFlat[j]!.level === row.level - 1) {
          parentId = idByIndex[j]!
          break
        }
      }
    }
    chapters.push({
      id: idByIndex[i]!,
      parentId,
      title: row.title,
      level: row.level,
      pageStart: row.pageStart,
      pageEnd: row.pageEnd,
      sourceType: 'toc'
    })
  }
  return chapters
}

function buildChaptersInferred(
  pages: Array<{ pageNumber: number; text: string }>
): BuiltChapter[] | null {
  const headingRe =
    /^(第[\d一二三四五六七八九十百千]+[章节篇回部]|Chapter\s+\d+|CHAPTER\s+\d+|\d+(\.\d+)*\s+\S.{0,40})$/i
  const found: Array<{ title: string; pageStart: number }> = []

  for (const p of pages) {
    const lines = p.text
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
    for (const line of lines.slice(0, 8)) {
      const compact = line.replace(/\s+/g, ' ')
      if (compact.length < 2 || compact.length > 60) continue
      if (headingRe.test(compact)) {
        found.push({ title: compact, pageStart: p.pageNumber })
        break
      }
    }
  }

  if (found.length < 1) return null

  const pageCount = pages.reduce((m, p) => Math.max(m, p.pageNumber), 1)
  return found.map((f, i) => {
    const next = found[i + 1]
    return {
      id: newId(),
      parentId: null,
      title: f.title,
      level: 1,
      pageStart: f.pageStart,
      pageEnd: next ? Math.max(f.pageStart, next.pageStart - 1) : pageCount,
      sourceType: 'inferred' as const
    }
  })
}

function buildFullChapter(pageCount: number): BuiltChapter[] {
  return [
    {
      id: newId(),
      parentId: null,
      title: '全文',
      level: 1,
      pageStart: 1,
      pageEnd: Math.max(1, pageCount),
      sourceType: 'full'
    }
  ]
}

function assignChapterId(chapters: BuiltChapter[], pageNumber: number): string | null {
  for (const ch of chapters) {
    const start = ch.pageStart ?? 1
    const end = ch.pageEnd ?? start
    if (pageNumber >= start && pageNumber <= end) return ch.id
  }
  return chapters[0]?.id ?? null
}

function buildChunks(
  pages: Array<{ pageNumber: number; text: string }>,
  chapters: BuiltChapter[]
): BuiltChunk[] {
  const chunks: BuiltChunk[] = []
  for (const p of pages) {
    const parts = splitTextToChunks(p.text)
    const chapterId = assignChapterId(chapters, p.pageNumber)
    for (const text of parts) {
      chunks.push({
        id: newId(),
        chapterId,
        pageStart: p.pageNumber,
        pageEnd: p.pageNumber,
        text
      })
    }
  }
  return chunks
}

function remapChapterScopes(documentId: string, oldGen: number, newChapters: BuiltChapter[]): void {
  const db = getDb()
  const scopeRows = db
    .prepare(
      `SELECT conversation_id, chapter_id FROM conversation_scopes
       WHERE document_id = ? AND chapter_id != ''`
    )
    .all(documentId) as Array<{ conversation_id: string; chapter_id: string }>

  if (!scopeRows.length) return

  const oldChapters = db
    .prepare(
      `SELECT id, title, page_start, page_end FROM chapters
       WHERE document_id = ? AND index_generation = ?`
    )
    .all(documentId, oldGen) as Array<{
    id: string
    title: string
    page_start: number | null
    page_end: number | null
  }>

  const oldById = new Map(oldChapters.map((c) => [c.id, c]))

  for (const row of scopeRows) {
    const old = oldById.get(row.chapter_id)
    if (!old) {
      db.prepare(
        `DELETE FROM conversation_scopes
         WHERE conversation_id = ? AND document_id = ? AND chapter_id = ?`
      ).run(row.conversation_id, documentId, row.chapter_id)
      continue
    }
    const match = newChapters.find(
      (n) => n.title === old.title && n.pageStart === old.page_start && n.pageEnd === old.page_end
    )
    if (match) {
      db.prepare(
        `UPDATE conversation_scopes SET chapter_id = ?
         WHERE conversation_id = ? AND document_id = ? AND chapter_id = ?`
      ).run(match.id, row.conversation_id, documentId, row.chapter_id)
    } else {
      db.prepare(
        `DELETE FROM conversation_scopes
         WHERE conversation_id = ? AND document_id = ? AND chapter_id = ?`
      ).run(row.conversation_id, documentId, row.chapter_id)
    }
  }
}

function publishGeneration(params: {
  documentId: string
  taskId: string
  targetGeneration: number
  previousActive: number
  chapters: BuiltChapter[]
  chunks: BuiltChunk[]
  status: 'ready' | 'partial'
  successPages: number[]
  failedPages: number[]
  warning: string | null
  pageCount: number
}): void {
  const db = getDb()
  const ended = nowIso()
  const tx = db.transaction(() => {
    deleteGenerationData(params.documentId, params.targetGeneration)

    const insertCh = db.prepare(
      `INSERT INTO chapters (
         id, document_id, index_generation, parent_id, title, level,
         page_start, page_end, source_type
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const ch of params.chapters) {
      insertCh.run(
        ch.id,
        params.documentId,
        params.targetGeneration,
        ch.parentId,
        ch.title,
        ch.level,
        ch.pageStart,
        ch.pageEnd,
        ch.sourceType
      )
    }

    const insertCk = db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, index_generation,
         page_start, page_end, text, published, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
    )
    for (const ck of params.chunks) {
      insertCk.run(
        ck.id,
        params.documentId,
        ck.chapterId,
        params.targetGeneration,
        ck.pageStart,
        ck.pageEnd,
        ck.text,
        ended
      )
      upsertChunkFts(db, {
        id: ck.id,
        document_id: params.documentId,
        chapter_id: ck.chapterId,
        index_generation: params.targetGeneration,
        text: ck.text
      })
    }

    if (params.previousActive > 0 && params.previousActive !== params.targetGeneration) {
      remapChapterScopes(params.documentId, params.previousActive, params.chapters)
      deleteGenerationData(params.documentId, params.previousActive)
    }

    db.prepare(
      `UPDATE documents
       SET status = ?, warning = ?, page_count = ?, active_generation = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      params.status,
      params.warning,
      params.pageCount,
      params.targetGeneration,
      ended,
      params.documentId
    )

    updateTask(params.taskId, {
      status: params.status,
      errorCode: params.status === 'partial' ? 'E_PARSE_PARTIAL' : null,
      successPages: JSON.stringify(params.successPages),
      failedPages: JSON.stringify(params.failedPages),
      endedAt: ended
    })
  })
  tx()
}

async function runOneTask(task: TaskRow): Promise<void> {
  const doc = getDb().prepare(`SELECT * FROM documents WHERE id = ?`).get(task.document_id) as
    DocRow | undefined
  if (!doc) {
    updateTask(task.id, {
      status: 'failed',
      errorCode: 'E_NOT_FOUND',
      endedAt: nowIso()
    })
    return
  }

  activeRun = { documentId: doc.id, taskId: task.id, cancelRequested: false }
  const started = nowIso()
  updateTask(task.id, { status: 'parsing', startedAt: started })
  updateDocStatus(doc.id, 'parsing')
  emitProgress({
    documentId: doc.id,
    taskId: task.id,
    status: 'parsing',
    targetGeneration: task.target_generation,
    message: '正在提取文本'
  })

  const absPath = resolveStorageAbs(doc.storage_path)
  if (!existsSync(absPath)) {
    const ended = nowIso()
    updateTask(task.id, {
      status: 'failed',
      errorCode: 'E_PARSE_FAILED',
      endedAt: ended
    })
    // 若已有旧发布，保持 ready/partial；否则 failed
    if (doc.active_generation > 0) {
      updateDocStatus(doc.id, publishedStatus(doc.id, doc.active_generation), {
        warning: '重新解析失败：原文件不在，仍使用上次结果'
      })
    } else {
      updateDocStatus(doc.id, 'failed', { warning: '原文件不在，请移除后重新导入' })
    }
    emitProgress({
      documentId: doc.id,
      taskId: task.id,
      status: 'failed',
      targetGeneration: task.target_generation,
      errorCode: 'E_PARSE_FAILED',
      message: '原文件不在'
    })
    activeRun = null
    return
  }

  const shouldCancel = (): boolean => Boolean(activeRun?.cancelRequested)

  let extract
  try {
    extract = await extractPdfFromPath(absPath, {
      shouldCancel,
      onPage: async (done, total) => {
        emitProgress({
          documentId: doc.id,
          taskId: task.id,
          status: 'parsing',
          targetGeneration: task.target_generation,
          pagesDone: done,
          pagesTotal: total,
          message: `正在提取文本（${done}/${total}）`
        })
        // 让出事件循环，便于取消与 UI
        await new Promise((r) => setImmediate(r))
      }
    })
  } catch (err) {
    const ended = nowIso()
    updateTask(task.id, {
      status: 'failed',
      errorCode: 'E_PARSE_FAILED',
      endedAt: ended
    })
    if (doc.active_generation > 0) {
      updateDocStatus(doc.id, publishedStatus(doc.id, doc.active_generation), {
        warning: '重新解析失败，仍使用上次结果'
      })
    } else {
      updateDocStatus(doc.id, 'failed', {
        warning: err instanceof Error ? err.message : '解析失败'
      })
    }
    emitProgress({
      documentId: doc.id,
      taskId: task.id,
      status: 'failed',
      targetGeneration: task.target_generation,
      errorCode: 'E_PARSE_FAILED',
      message: err instanceof Error ? err.message : '解析失败'
    })
    activeRun = null
    return
  }

  if (shouldCancel()) {
    finishCancelled(doc.id, task.id, task.target_generation)
    return
  }

  const successPages = extract.pages.filter((p) => p.ok).map((p) => p.pageNumber)
  const failedPages = extract.pages.filter((p) => !p.ok).map((p) => p.pageNumber)
  const usablePages = extract.pages.filter((p) => p.ok && p.text.trim().length > 0)
  const usableChars = usablePages.reduce((n, p) => n + p.text.trim().length, 0)

  if (usableChars < MIN_USABLE_CHARS) {
    const ended = nowIso()
    deleteGenerationData(doc.id, task.target_generation)
    updateTask(task.id, {
      status: 'no_text',
      errorCode: 'E_PARSE_NO_TEXT',
      successPages: JSON.stringify(successPages),
      failedPages: JSON.stringify(failedPages),
      endedAt: ended
    })
    if (doc.active_generation > 0) {
      // 不撤旧发布；任务记 no_text，文档保持旧状态并提示
      updateDocStatus(doc.id, publishedStatus(doc.id, doc.active_generation), {
        warning: '重新解析未能提取文本，仍使用上次结果'
      })
    } else {
      updateDocStatus(doc.id, 'no_text', {
        warning: '无法提取文字。首版不能识别扫描件或图片型 PDF，V2.0 再做 OCR。',
        pageCount: extract.pageCount
      })
    }
    emitProgress({
      documentId: doc.id,
      taskId: task.id,
      status: 'no_text',
      targetGeneration: task.target_generation,
      errorCode: 'E_PARSE_NO_TEXT',
      message: '无法提取文本',
      pagesDone: extract.pageCount,
      pagesTotal: extract.pageCount
    })
    activeRun = null
    return
  }

  // indexing 短阶段：整理章节与切块（本轮无 FTS）
  updateTask(task.id, { status: 'indexing' })
  updateDocStatus(doc.id, 'indexing', { pageCount: extract.pageCount })
  emitProgress({
    documentId: doc.id,
    taskId: task.id,
    status: 'indexing',
    targetGeneration: task.target_generation,
    pagesDone: extract.pageCount,
    pagesTotal: extract.pageCount,
    message: '正在整理章节'
  })

  if (shouldCancel()) {
    finishCancelled(doc.id, task.id, task.target_generation)
    return
  }

  const pagesForChapters = usablePages.map((p) => ({
    pageNumber: p.pageNumber,
    text: p.text
  }))

  let chapters =
    buildChaptersFromOutline(extract.outline, extract.pageCount) ??
    buildChaptersInferred(pagesForChapters) ??
    buildFullChapter(extract.pageCount)

  // outline 若全部无页码，退回推断/全文
  if (chapters.every((c) => c.sourceType === 'toc') && chapters.every((c) => c.pageStart == null)) {
    chapters = buildChaptersInferred(pagesForChapters) ?? buildFullChapter(extract.pageCount)
  }

  const chunks = buildChunks(pagesForChapters, chapters)
  if (!chunks.length) {
    const ended = nowIso()
    deleteGenerationData(doc.id, task.target_generation)
    updateTask(task.id, {
      status: 'no_text',
      errorCode: 'E_PARSE_NO_TEXT',
      endedAt: ended
    })
    updateDocStatus(
      doc.id,
      doc.active_generation > 0 ? publishedStatus(doc.id, doc.active_generation) : 'no_text',
      { warning: '切块后无可用文本' }
    )
    emitProgress({
      documentId: doc.id,
      taskId: task.id,
      status: 'no_text',
      targetGeneration: task.target_generation,
      errorCode: 'E_PARSE_NO_TEXT'
    })
    activeRun = null
    return
  }

  if (shouldCancel()) {
    finishCancelled(doc.id, task.id, task.target_generation)
    return
  }

  const finalStatus: 'ready' | 'partial' =
    failedPages.length > 0 && usablePages.length > 0 ? 'partial' : 'ready'
  const warning =
    finalStatus === 'partial'
      ? `有 ${failedPages.length} 页未能提取，仅成功页可学习`
      : chapters.some((c) => c.sourceType === 'inferred')
        ? '推断目录，可能不准确'
        : chapters.some((c) => c.sourceType === 'full')
          ? '未能识别目录，已生成全文节点'
          : null

  try {
    publishGeneration({
      documentId: doc.id,
      taskId: task.id,
      targetGeneration: task.target_generation,
      previousActive: doc.active_generation,
      chapters,
      chunks,
      status: finalStatus,
      successPages,
      failedPages,
      warning,
      pageCount: extract.pageCount
    })
  } catch (err) {
    deleteGenerationData(doc.id, task.target_generation)
    updateTask(task.id, {
      status: 'index_failed',
      errorCode: 'E_INDEX_FAILED',
      endedAt: nowIso()
    })
    if (doc.active_generation > 0) {
      updateDocStatus(doc.id, publishedStatus(doc.id, doc.active_generation), {
        warning: '索引失败，仍使用上次结果'
      })
    } else {
      updateDocStatus(doc.id, 'index_failed', {
        warning: err instanceof Error ? err.message : '索引失败'
      })
    }
    emitProgress({
      documentId: doc.id,
      taskId: task.id,
      status: 'index_failed',
      targetGeneration: task.target_generation,
      errorCode: 'E_INDEX_FAILED'
    })
    activeRun = null
    return
  }

  emitProgress({
    documentId: doc.id,
    taskId: task.id,
    status: finalStatus,
    targetGeneration: task.target_generation,
    pagesDone: extract.pageCount,
    pagesTotal: extract.pageCount,
    message: finalStatus === 'partial' ? '部分可学习' : '可学习',
    errorCode: finalStatus === 'partial' ? 'E_PARSE_PARTIAL' : undefined
  })
  activeRun = null
}

function finishCancelled(documentId: string, taskId: string, targetGeneration: number): void {
  deleteGenerationData(documentId, targetGeneration)
  const ended = nowIso()
  updateTask(taskId, { status: 'cancelled', endedAt: ended, errorCode: 'E_CANCELLED' })

  const doc = getDb()
    .prepare(`SELECT active_generation, status FROM documents WHERE id = ?`)
    .get(documentId) as { active_generation: number; status: string } | undefined

  if (doc && doc.active_generation > 0) {
    updateDocStatus(documentId, publishedStatus(documentId, doc.active_generation), {
      warning: '解析已取消；仍使用上次已发布结果'
    })
  } else {
    updateDocStatus(documentId, 'cancelled')
  }

  emitProgress({
    documentId,
    taskId,
    status: 'cancelled',
    targetGeneration,
    errorCode: 'E_CANCELLED',
    message: '已取消'
  })
  activeRun = null
}

async function pump(): Promise<void> {
  if (pumping || haltedForWipe) return
  pumping = true
  try {
    for (;;) {
      if (haltedForWipe) break
      const next = getDb()
        .prepare(
          `SELECT id, document_id, status, target_generation FROM parse_tasks
           WHERE status = 'queued'
           ORDER BY rowid ASC
           LIMIT 1`
        )
        .get() as TaskRow | undefined
      if (!next) break
      await runOneTask(next)
    }
  } finally {
    pumping = false
  }
}

/** 启动：未完成 → interrupted，然后消费新 queued（本会话导入） */
export function startParseService(): void {
  haltedForWipe = false
  const db = getDb()
  const ts = nowIso()
  const tx = db.transaction(() => {
    const tasks = db
      .prepare(
        `SELECT id, document_id, target_generation FROM parse_tasks
         WHERE status IN ('queued','parsing','indexing')`
      )
      .all() as Array<{ id: string; document_id: string; target_generation: number }>

    for (const t of tasks) {
      deleteGenerationData(t.document_id, t.target_generation)
      db.prepare(
        `UPDATE parse_tasks
         SET status = 'interrupted', error_code = 'E_PARSE_INTERRUPTED', ended_at = ?
         WHERE id = ?`
      ).run(ts, t.id)

      const doc = db
        .prepare(`SELECT active_generation FROM documents WHERE id = ?`)
        .get(t.document_id) as { active_generation: number } | undefined
      if (doc && doc.active_generation > 0) {
        db.prepare(`UPDATE documents SET status = ?, warning = ?, updated_at = ? WHERE id = ?`).run(
          publishedStatus(t.document_id, doc.active_generation),
          '上次解析已中断；仍使用已发布结果',
          ts,
          t.document_id
        )
      } else {
        db.prepare(`UPDATE documents SET status = 'interrupted', updated_at = ? WHERE id = ?`).run(
          ts,
          t.document_id
        )
      }
    }
  })
  tx()

  // 启动后无旧 queued 可消费；新导入会 kick
  void pump()
}

export function kickParseQueue(): void {
  if (haltedForWipe) return
  void pump()
}

/**
 * wipeAll 前：停止队列、请求取消当前任务，并等待短暂空闲。
 * 不因忙碌拒绝 wipe；超时后仍允许关库。
 */
export async function haltParsePipelineForWipe(timeoutMs = 2000): Promise<void> {
  haltedForWipe = true
  if (activeRun) activeRun.cancelRequested = true

  try {
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT document_id FROM parse_tasks
         WHERE status IN ('queued','parsing','indexing')`
      )
      .all() as Array<{ document_id: string }>
    for (const r of rows) {
      try {
        cancelParse(r.document_id)
      } catch {
        /* 已无任务或不适用 */
      }
    }
  } catch {
    /* DB 不可用时仍继续 wipe */
  }

  const t0 = Date.now()
  while (activeRun && Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 40))
  }
}

export function cancelParse(documentId: string): { taskId: string; status: 'cancelled' } {
  const db = getDb()
  const task = db
    .prepare(
      `SELECT id, document_id, status, target_generation FROM parse_tasks
       WHERE document_id = ? AND status IN ('queued','parsing','indexing')
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(documentId) as TaskRow | undefined

  if (!task) {
    throw validationError('没有进行中的解析任务，无法取消')
  }

  if (task.status === 'queued') {
    const ended = nowIso()
    updateTask(task.id, { status: 'cancelled', endedAt: ended, errorCode: 'E_CANCELLED' })
    const doc = db
      .prepare(`SELECT active_generation FROM documents WHERE id = ?`)
      .get(documentId) as { active_generation: number } | undefined
    if (doc && doc.active_generation > 0) {
      updateDocStatus(documentId, publishedStatus(documentId, doc.active_generation), {
        warning: '解析已取消；仍使用上次已发布结果'
      })
    } else {
      updateDocStatus(documentId, 'cancelled')
    }
    emitProgress({
      documentId,
      taskId: task.id,
      status: 'cancelled',
      targetGeneration: task.target_generation,
      errorCode: 'E_CANCELLED',
      message: '已取消'
    })
    return { taskId: task.id, status: 'cancelled' }
  }

  if (activeRun && activeRun.documentId === documentId && activeRun.taskId === task.id) {
    activeRun.cancelRequested = true
    return { taskId: task.id, status: 'cancelled' }
  }

  // 状态为 parsing/indexing 但非当前 active（异常）：直接标取消
  finishCancelled(documentId, task.id, task.target_generation)
  return { taskId: task.id, status: 'cancelled' }
}

export function reparseDocument(documentId: string): { taskId: string } {
  const db = getDb()
  const doc = db
    .prepare(`SELECT id, storage_path, active_generation, status FROM documents WHERE id = ?`)
    .get(documentId) as DocRow | undefined
  if (!doc) throw notFoundError('资料不存在')

  const abs = resolveStorageAbs(doc.storage_path)
  if (!existsSync(abs)) {
    throw validationError('原文件不在，请移除后重新导入')
  }

  const inProgress = db
    .prepare(
      `SELECT id FROM parse_tasks
       WHERE document_id = ? AND status IN ('queued','parsing','indexing')
       LIMIT 1`
    )
    .get(documentId) as { id: string } | undefined
  if (inProgress) {
    throw validationError('该资料已有进行中的解析任务')
  }

  const targetGeneration = doc.active_generation > 0 ? doc.active_generation + 1 : 1
  const taskId = newId()
  const ts = nowIso()

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO parse_tasks (
         id, document_id, status, target_generation,
         error_code, success_pages, failed_pages, started_at, ended_at
       ) VALUES (?, ?, 'queued', ?, NULL, NULL, NULL, NULL, NULL)`
    ).run(taskId, documentId, targetGeneration)

    db.prepare(
      `UPDATE documents SET status = 'queued', warning = NULL, updated_at = ? WHERE id = ?`
    ).run(ts, documentId)
  })
  tx()

  emitProgress({
    documentId,
    taskId,
    status: 'queued',
    targetGeneration,
    message: '等待解析'
  })

  kickParseQueue()
  return { taskId }
}

export function getActiveParseInfo(): ActiveRun | null {
  return activeRun
}

export function isParseInProgressStatus(status: string): boolean {
  return IN_PROGRESS.has(status)
}
