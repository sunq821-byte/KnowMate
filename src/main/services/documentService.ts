import { createHash } from 'crypto'
import { app, BrowserWindow, dialog } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'fs'
import { basename, join } from 'path'
import type {
  DocumentDto,
  DocumentImportConfirmDuplicateInput,
  DocumentImportDialogInput,
  DocumentImportItemResult,
  DocumentImportResult,
  DocumentRemoveInput,
  ChapterDto
} from '../../shared/ipc'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'
import { setConversationScope } from './conversationService'
import { deleteFtsByDocument } from '../db/ftsSync'
import { cancelParse, kickParseQueue, reparseDocument } from './parsePipeline'
import { MAX_IMPORT_FILES, validatePdfBuffer } from './pdfValidate'

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function dbError(message: string, cause?: unknown): Error {
  return Object.assign(new Error(message), { code: 'E_DB_ERROR', cause })
}

function deleteFailedError(message: string, cause?: unknown): Error {
  return Object.assign(new Error(message), { code: 'E_DELETE_FAILED', cause })
}

interface DocumentRow {
  id: string
  file_name: string
  storage_path: string
  content_hash: string | null
  byte_size: number | null
  page_count: number | null
  status: string
  warning: string | null
  active_generation: number
  imported_at: string
  updated_at: string
}

interface ChapterRow {
  id: string
  document_id: string
  parent_id: string | null
  title: string
  level: number | null
  page_start: number | null
  page_end: number | null
  source_type: ChapterDto['sourceType']
}

const IN_PROGRESS_STATUSES = new Set(['queued', 'parsing', 'indexing'])

function toDocumentDto(row: DocumentRow): DocumentDto {
  return {
    id: row.id,
    fileName: row.file_name,
    byteSize: row.byte_size,
    pageCount: row.page_count,
    status: row.status,
    warning: row.warning,
    activeGeneration: row.active_generation,
    importedAt: row.imported_at,
    updatedAt: row.updated_at,
    contentHash: row.content_hash
  }
}

function toChapterDto(row: ChapterRow): ChapterDto {
  return {
    id: row.id,
    documentId: row.document_id,
    parentId: row.parent_id,
    title: row.title,
    level: row.level,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    sourceType: row.source_type
  }
}

export function listDocuments(): DocumentDto[] {
  try {
    const rows = getDb()
      .prepare(`SELECT * FROM documents ORDER BY updated_at DESC`)
      .all() as DocumentRow[]
    return rows.map(toDocumentDto)
  } catch (err) {
    throw dbError('读取知识库列表失败', err)
  }
}

export function listChapters(documentId: string): ChapterDto[] {
  const doc = getDb()
    .prepare(`SELECT id, active_generation FROM documents WHERE id = ?`)
    .get(documentId) as { id: string; active_generation: number } | undefined
  if (!doc) throw notFoundError('资料不存在')

  try {
    const rows = getDb()
      .prepare(
        `SELECT id, document_id, parent_id, title, level, page_start, page_end, source_type
         FROM chapters
         WHERE document_id = ? AND index_generation = ?
         ORDER BY page_start ASC, title ASC`
      )
      .all(documentId, doc.active_generation) as ChapterRow[]
    return rows.map(toChapterDto)
  } catch (err) {
    throw dbError('读取章节列表失败', err)
  }
}

function userDataRoot(): string {
  return app.getPath('userData')
}

function filesRoot(): string {
  return join(userDataRoot(), 'files')
}

function documentDir(documentId: string): string {
  return join(filesRoot(), documentId)
}

/** 安全化落盘文件名，保留 .pdf */
function sanitizeFileName(name: string): string {
  const raw = basename(name)
  let cleaned = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    const code = raw.charCodeAt(i)
    if (code < 32 || '<>:"/\\|?*'.includes(ch)) cleaned += '_'
    else cleaned += ch
  }
  const trimmed = cleaned.trim() || 'document.pdf'
  if (trimmed.toLowerCase().endsWith('.pdf')) return trimmed.slice(0, 180)
  return `${trimmed.slice(0, 176)}.pdf`
}

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function findDuplicateByHash(contentHash: string): { id: string; status: string } | undefined {
  return getDb()
    .prepare(
      `SELECT id, status FROM documents
       WHERE content_hash = ?
       ORDER BY imported_at ASC
       LIMIT 1`
    )
    .get(contentHash) as { id: string; status: string } | undefined
}

function conversationExists(conversationId: string): boolean {
  const row = getDb().prepare(`SELECT id FROM conversations WHERE id = ?`).get(conversationId) as
    { id: string } | undefined
  return Boolean(row)
}

function includeDocumentInConversationScope(conversationId: string, documentId: string): void {
  const row = getDb()
    .prepare(`SELECT scope_kind FROM conversations WHERE id = ?`)
    .get(conversationId) as { scope_kind: string } | undefined
  if (!row) throw notFoundError('对话不存在')

  if (row.scope_kind === 'documents') {
    const existing = getDb()
      .prepare(
        `SELECT document_id FROM conversation_scopes
         WHERE conversation_id = ? AND chapter_id = ''`
      )
      .all(conversationId) as { document_id: string }[]
    const ids = existing.map((r) => r.document_id)
    if (!ids.includes(documentId)) ids.push(documentId)
    setConversationScope({
      conversationId,
      scope: { kind: 'documents', documentIds: ids }
    })
    return
  }

  setConversationScope({
    conversationId,
    scope: { kind: 'documents', documentIds: [documentId] }
  })
}

function replaceConversationDocumentsScope(conversationId: string, documentIds: string[]): void {
  setConversationScope({
    conversationId,
    scope: { kind: 'documents', documentIds }
  })
}

function insertDocumentAndTask(params: {
  id: string
  fileName: string
  storagePath: string
  contentHash: string | null
  byteSize: number
  pageCount: number | null
  warning: string | null
  importedAt: string
}): void {
  const db = getDb()
  const taskId = newId()
  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, storage_path, content_hash, byte_size, page_count,
         status, warning, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, 0, ?, ?)`
    ).run(
      params.id,
      params.fileName,
      params.storagePath,
      params.contentHash,
      params.byteSize,
      params.pageCount,
      params.warning,
      params.importedAt,
      params.importedAt
    )
    // 尚无成功索引：target_generation = 1（DATABASE §5.2）
    db.prepare(
      `INSERT INTO parse_tasks (
         id, document_id, status, target_generation,
         error_code, success_pages, failed_pages, started_at, ended_at
       ) VALUES (?, ?, 'queued', 1, NULL, NULL, NULL, NULL, NULL)`
    ).run(taskId, params.id)
  })
  tx()
}

function persistPdfFile(documentId: string, safeName: string, sourcePath: string): string {
  const dir = documentDir(documentId)
  mkdirSync(dir, { recursive: true })
  const destAbs = join(dir, safeName)
  copyFileSync(sourcePath, destAbs)
  return `files/${documentId}/${safeName}`
}

/** 门禁/脚本：不经对话框直传路径导入（与 UI 共用校验与落盘逻辑） */
export async function importFilePath(
  filePath: string,
  options: { allowDuplicate?: boolean } = {}
): Promise<DocumentImportItemResult> {
  return importOneFile(filePath, { allowDuplicate: options.allowDuplicate ?? false })
}

async function importOneFile(
  filePath: string,
  options: { allowDuplicate: boolean }
): Promise<DocumentImportItemResult> {
  const fileName = basename(filePath)

  let bytes: Buffer
  let byteSize: number
  try {
    const st = statSync(filePath)
    byteSize = st.size
    bytes = readFileSync(filePath)
  } catch {
    return {
      fileName,
      ok: false,
      code: 'E_FILE_CORRUPT',
      message: '无法读取该文件'
    }
  }

  if (byteSize === 0 || bytes.length === 0) {
    return {
      fileName,
      ok: false,
      code: 'E_FILE_EMPTY',
      message: '文件是空的，未导入'
    }
  }

  const validated = await validatePdfBuffer(filePath, bytes)
  if (!validated.ok) {
    return {
      fileName,
      ok: false,
      code: validated.code,
      message: validated.message
    }
  }

  let contentHash: string | null = null
  let warning: string | null = null
  try {
    contentHash = sha256Hex(bytes)
  } catch {
    warning = '未能做重复检查'
  }

  if (contentHash && !options.allowDuplicate) {
    const dup = findDuplicateByHash(contentHash)
    if (dup) {
      return {
        fileName,
        ok: false,
        code: 'E_DUPLICATE_FILE',
        message: '这份资料已在知识库',
        needsDuplicateChoice: true,
        duplicateOfDocumentId: dup.id,
        filePath
      }
    }
  }

  const documentId = newId()
  const safeName = sanitizeFileName(fileName)
  const importedAt = nowIso()

  let storagePath: string
  try {
    storagePath = persistPdfFile(documentId, safeName, filePath)
  } catch (err) {
    try {
      rmSync(documentDir(documentId), { recursive: true, force: true })
    } catch {
      /* ignore cleanup */
    }
    const code = (err as NodeJS.ErrnoException)?.code
    return {
      fileName,
      ok: false,
      code: code === 'ENOSPC' ? 'E_DISK_FULL' : 'E_SAVE_FAILED',
      message: code === 'ENOSPC' ? '磁盘空间不足，该文件导入失败' : '保存文件失败，未导入'
    }
  }

  try {
    insertDocumentAndTask({
      id: documentId,
      fileName: safeName,
      storagePath,
      contentHash,
      byteSize,
      pageCount: validated.pageCount,
      warning,
      importedAt
    })
  } catch (err) {
    try {
      rmSync(documentDir(documentId), { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    throw dbError('写入资料记录失败', err)
  }

  return {
    fileName: safeName,
    ok: true,
    documentId
  }
}

export async function importDocuments(
  input: DocumentImportDialogInput = {}
): Promise<DocumentImportResult> {
  const origin = input.origin ?? 'library'
  if (origin === 'conversation') {
    if (!input.conversationId || typeof input.conversationId !== 'string') {
      throw validationError('conversation 导入时 conversationId 必填')
    }
    if (!conversationExists(input.conversationId)) {
      throw notFoundError('对话不存在')
    }
  }

  const win = BrowserWindow.getFocusedWindow()
  const dialogOpts = {
    title: '选择 PDF 教材',
    properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  }
  const { canceled, filePaths } = win
    ? await dialog.showOpenDialog(win, dialogOpts)
    : await dialog.showOpenDialog(dialogOpts)

  if (canceled || filePaths.length === 0) {
    return { results: [] }
  }

  const accepted = filePaths.slice(0, MAX_IMPORT_FILES)
  const overflow = filePaths.slice(MAX_IMPORT_FILES)
  const results: DocumentImportItemResult[] = []

  for (const filePath of accepted) {
    try {
      results.push(await importOneFile(filePath, { allowDuplicate: false }))
    } catch (err) {
      const e = err as { code?: string; message?: string }
      results.push({
        fileName: basename(filePath),
        ok: false,
        code: e.code ?? 'E_INTERNAL',
        message: e.message ?? '导入失败'
      })
    }
  }

  for (const filePath of overflow) {
    results.push({
      fileName: basename(filePath),
      ok: false,
      code: 'E_VALIDATION',
      message: `一次最多导入 ${MAX_IMPORT_FILES} 个文件，超出部分已拒绝`
    })
  }

  if (origin === 'conversation' && input.conversationId) {
    const successIds = results.filter((r) => r.ok && r.documentId).map((r) => r.documentId!)
    if (successIds.length > 0) {
      replaceConversationDocumentsScope(input.conversationId, successIds)
    }
  }

  if (results.some((r) => r.ok && r.documentId)) {
    kickParseQueue()
  }

  return { results }
}

export async function resolveDuplicate(
  input: DocumentImportConfirmDuplicateInput
): Promise<DocumentImportItemResult> {
  if (!input?.filePath || typeof input.filePath !== 'string') {
    throw validationError('filePath 必填')
  }
  if (input.action !== 'open_existing' && input.action !== 'import_as_new') {
    throw validationError('action 无效')
  }

  const fileName = basename(input.filePath)

  let bytes: Buffer
  try {
    bytes = readFileSync(input.filePath)
  } catch {
    return {
      fileName,
      ok: false,
      code: 'E_FILE_CORRUPT',
      message: '无法读取该文件'
    }
  }

  let contentHash: string | null
  try {
    contentHash = sha256Hex(bytes)
  } catch {
    contentHash = null
  }

  const dup = contentHash != null ? findDuplicateByHash(contentHash) : undefined

  if (input.action === 'open_existing') {
    if (!dup) {
      return {
        fileName,
        ok: false,
        code: 'E_NOT_FOUND',
        message: '未找到已有的相同资料'
      }
    }
    if (input.conversationId) {
      if (!conversationExists(input.conversationId)) {
        throw notFoundError('对话不存在')
      }
      includeDocumentInConversationScope(input.conversationId, dup.id)
    }
    return {
      fileName,
      ok: true,
      documentId: dup.id
    }
  }

  // import_as_new
  if (dup && IN_PROGRESS_STATUSES.has(dup.status)) {
    return {
      fileName,
      ok: false,
      code: 'E_DUPLICATE_FILE',
      message: '已有资料仍在等待或解析中，只能打开已有资料，不能再开第二次解析',
      duplicateOfDocumentId: dup.id,
      needsDuplicateChoice: true,
      filePath: input.filePath
    }
  }

  const result = await importOneFile(input.filePath, { allowDuplicate: true })
  if (result.ok && result.documentId && input.conversationId) {
    if (!conversationExists(input.conversationId)) {
      throw notFoundError('对话不存在')
    }
    includeDocumentInConversationScope(input.conversationId, result.documentId)
  }
  if (result.ok && result.documentId) {
    kickParseQueue()
  }
  return result
}

export function cancelDocumentParse(documentId: string): { taskId: string; status: 'cancelled' } {
  return cancelParse(documentId)
}

export function reparseDocumentById(documentId: string): { taskId: string } {
  return reparseDocument(documentId)
}

export function removeDocument(input: DocumentRemoveInput): { removedId: string } {
  if (!input?.documentId || typeof input.documentId !== 'string') {
    throw validationError('documentId 必填')
  }

  const row = getDb().prepare(`SELECT id FROM documents WHERE id = ?`).get(input.documentId) as
    { id: string } | undefined
  if (!row) throw notFoundError('资料不存在')

  try {
    // 先清 FTS（无 CASCADE），再删 DB 行（CASCADE scopes/tasks/chapters/chunks），再删目录。
    // scope 行被删空时保持原 scope_kind，不改成 library。
    const db = getDb()
    const tx = db.transaction(() => {
      // 历史引用保留快照，validity 标失效（DATABASE §9.1 / §10）
      db.prepare(
        `UPDATE citations
         SET validity = 'document_deleted', chunk_id = NULL
         WHERE document_id = ? AND validity != 'document_deleted'`
      ).run(input.documentId)
      deleteFtsByDocument(db, input.documentId)
      db.prepare(`DELETE FROM documents WHERE id = ?`).run(input.documentId)
    })
    tx()
  } catch (err) {
    throw deleteFailedError('删除资料失败，请重试', err)
  }

  try {
    const dir = documentDir(input.documentId)
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    // DB 已删：列表/检索一致；残留目录不影响可学习状态，可人工清理
  }

  return { removedId: input.documentId }
}
