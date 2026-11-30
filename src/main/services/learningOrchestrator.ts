import { BrowserWindow } from 'electron'
import type {
  LearningAskAccepted,
  LearningAskInput,
  LearningProgressEvent,
  MessageDto,
  RetrievalHitDto
} from '../../shared/ipc'
import { isModelConfigured } from '../../shared/modelConfig'
import { parseDirectAnswerOutput } from '../ai/parseModelOutput'
import {
  LEARNING_CONTEXT_TOP_K,
  buildDirectContextPrompt,
  buildDirectSystemPrompt,
  hitsToFragments
} from '../ai/prompts/directAnswer'
import { newId } from '../db/ids'
import { getDb } from '../db/connection'
import { streamChatCompletion } from './modelClient'
import { insertAssistantMessage, insertUserMessage, type CitationInsert } from './messageService'
import { RETRIEVAL_MAX_HITS, searchRetrieval } from './retrievalService'
import { getSettingsPublic } from './settingsService'

interface ActiveRequest {
  requestId: string
  conversationId: string
  controller: AbortController
  finalized: boolean
}

const activeByConversation = new Map<string, ActiveRequest>()
const activeByRequest = new Map<string, ActiveRequest>()

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function emit(event: LearningProgressEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('knowmate:learning:progress', event)
    }
  }
}

function conversationExists(id: string): boolean {
  return Boolean(getDb().prepare(`SELECT id FROM conversations WHERE id = ?`).get(id))
}

type ScopeBlock = { ok: true } | { ok: false; message: string; code: string }

function checkScopeLearnable(conversationId: string): ScopeBlock {
  const row = getDb()
    .prepare(`SELECT scope_kind FROM conversations WHERE id = ?`)
    .get(conversationId) as { scope_kind: string } | undefined
  if (!row) return { ok: false, code: 'E_NOT_FOUND', message: '对话不存在' }

  const learnable = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM documents
       WHERE active_generation > 0 AND status IN ('ready','partial')`
    )
    .get() as { n: number }

  if (row.scope_kind === 'library') {
    if (learnable.n === 0) {
      const anyDoc = getDb().prepare(`SELECT COUNT(*) AS n FROM documents`).get() as { n: number }
      if (anyDoc.n === 0) {
        return {
          ok: false,
          code: 'E_SCOPE_UNAVAILABLE',
          message: '知识库还没有可学习资料。请先导入教材，解析完成后再提问。'
        }
      }
      const parsing = getDb()
        .prepare(
          `SELECT COUNT(*) AS n FROM documents
           WHERE status IN ('queued','parsing','indexing')`
        )
        .get() as { n: number }
      if (parsing.n > 0) {
        return {
          ok: false,
          code: 'E_SCOPE_UNAVAILABLE',
          message: '资料仍在解析或索引中，暂时不能学习。请等待完成后再提问。'
        }
      }
      return {
        ok: false,
        code: 'E_SCOPE_UNAVAILABLE',
        message: '当前没有可学习的资料（可能解析失败或无法提取文本）。请重新解析或导入其它教材。'
      }
    }
    return { ok: true }
  }

  const scopes = getDb()
    .prepare(`SELECT document_id FROM conversation_scopes WHERE conversation_id = ?`)
    .all(conversationId) as Array<{ document_id: string }>

  if (scopes.length === 0) {
    return {
      ok: false,
      code: 'E_SCOPE_UNAVAILABLE',
      message: '当前对话范围已失效，请重新选择教材或章节，或恢复全库。'
    }
  }

  for (const s of scopes) {
    const doc = getDb()
      .prepare(`SELECT id, status, active_generation, file_name FROM documents WHERE id = ?`)
      .get(s.document_id) as
      { id: string; status: string; active_generation: number; file_name: string } | undefined
    if (!doc) {
      return {
        ok: false,
        code: 'E_SCOPE_UNAVAILABLE',
        message: '范围中的资料已被移除，不能继续用该范围学习。请改选其它资料或恢复全库。'
      }
    }
    const canLearn =
      doc.active_generation > 0 && (doc.status === 'ready' || doc.status === 'partial')
    if (!canLearn) {
      if (doc.status === 'queued' || doc.status === 'parsing' || doc.status === 'indexing') {
        return {
          ok: false,
          code: 'E_SCOPE_UNAVAILABLE',
          message: `「${doc.file_name}」仍在解析或索引中，暂时不能作为学习范围。`
        }
      }
      return {
        ok: false,
        code: 'E_SCOPE_UNAVAILABLE',
        message: `「${doc.file_name}」当前不可学习（${doc.status}）。请重新解析或更换范围。`
      }
    }
  }
  return { ok: true }
}

function chapterTitleForChunk(chapterId: string | null): string | null {
  if (!chapterId) return null
  const row = getDb().prepare(`SELECT title FROM chapters WHERE id = ?`).get(chapterId) as
    { title: string } | undefined
  return row?.title ?? null
}

function buildCitationsFromHits(
  hits: RetrievalHitDto[],
  allowedIds: Set<string>
): CitationInsert[] {
  const out: CitationInsert[] = []
  let order = 0
  for (const h of hits) {
    if (!allowedIds.has(h.chunkId)) continue
    out.push({
      chunkId: h.chunkId,
      documentId: h.documentId,
      documentFilename: h.fileName,
      chapterTitle: chapterTitleForChunk(h.chapterId),
      pageStart: h.pageStart,
      pageEnd: h.pageEnd,
      snippetText: h.text,
      validity: 'valid',
      sortOrder: order++
    })
  }
  return out
}

async function finalize(
  active: ActiveRequest,
  build: () => MessageDto,
  extra?: Partial<LearningProgressEvent>
): Promise<void> {
  if (active.finalized) return
  active.finalized = true
  activeByConversation.delete(active.conversationId)
  activeByRequest.delete(active.requestId)
  const message = build()
  emit({
    requestId: active.requestId,
    conversationId: active.conversationId,
    kind: 'final',
    message,
    resultType: message.resultType ?? undefined,
    errorCode: message.errorCode ?? undefined,
    messageText: message.content,
    ...extra
  })
}

/**
 * 方案 B：校验通过后立即落库 user 并返回；流水线异步推送 progress。
 */
export function askDirect(input: LearningAskInput): LearningAskAccepted {
  if (!input || typeof input !== 'object') throw coded('E_VALIDATION', '参数无效')
  if (!input.conversationId || typeof input.conversationId !== 'string') {
    throw coded('E_VALIDATION', 'conversationId 必填')
  }
  if (input.learningMode !== 'direct') {
    throw coded('E_VALIDATION', '本版本只支持直接解答')
  }
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  if (!content) throw coded('E_VALIDATION', '请输入问题')

  if (!isModelConfigured(getSettingsPublic())) {
    throw coded('E_MODEL_NOT_CONFIGURED', '尚未配置模型：请先保存服务地址、模型名和密钥')
  }
  if (!conversationExists(input.conversationId)) {
    throw coded('E_NOT_FOUND', '对话不存在')
  }
  if (activeByConversation.has(input.conversationId)) {
    throw coded('E_VALIDATION', '请等待当前回复结束或先停止')
  }

  const requestId = newId()
  const userMessage = insertUserMessage({
    conversationId: input.conversationId,
    content,
    learningMode: 'direct',
    requestId
  })

  const controller = new AbortController()
  const active: ActiveRequest = {
    requestId,
    conversationId: input.conversationId,
    controller,
    finalized: false
  }
  activeByConversation.set(input.conversationId, active)
  activeByRequest.set(requestId, active)

  void runPipeline(active, content).catch((err) => {
    console.error('[learning] pipeline unhandled', err instanceof Error ? err.message : String(err))
  })

  return { requestId, userMessage }
}

export function cancelLearning(requestId: string): { cancelled: true } {
  if (!requestId) throw coded('E_VALIDATION', 'requestId 必填')
  const active = activeByRequest.get(requestId)
  if (!active) {
    // 已结束：幂等成功
    return { cancelled: true }
  }
  active.controller.abort()
  return { cancelled: true }
}

async function runPipeline(active: ActiveRequest, userContent: string): Promise<void> {
  emit({
    requestId: active.requestId,
    conversationId: active.conversationId,
    kind: 'started'
  })

  const scopeCheck = checkScopeLearnable(active.conversationId)
  if (!scopeCheck.ok) {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: scopeCheck.message,
        learningMode: 'direct',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: scopeCheck.code,
        citations: []
      })
    )
    return
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return
  }

  let retrieval
  try {
    retrieval = searchRetrieval({
      query: userContent,
      conversationId: active.conversationId
    })
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_RETRIEVAL_FAILED'
    const message =
      code === 'E_VALIDATION' ? (err as Error).message : '检索失败，请稍后重试。本地资料仍可浏览。'
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: message,
        learningMode: 'direct',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code === 'E_VALIDATION' ? 'E_RETRIEVAL_FAILED' : code,
        citations: []
      })
    )
    return
  }

  const hits = retrieval.hits.slice(0, Math.min(RETRIEVAL_MAX_HITS, LEARNING_CONTEXT_TOP_K))
  const expanded = retrieval.expanded === true

  // 调试：证明未送整本（只记录条数与截断后总长，不含全文）
  const fragPreview = hitsToFragments(hits)
  const ctxChars = fragPreview.reduce((n, f) => n + f.text.length, 0)
  console.info(
    '[learning.context]',
    `conversation=${active.conversationId}`,
    `hits=${hits.length}`,
    `topK=${LEARNING_CONTEXT_TOP_K}`,
    `contextChars≈${ctxChars}`,
    `expanded=${expanded}`,
    'no_full_pdf=true'
  )

  if (hits.length === 0) {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content:
          '当前范围内没有找到可靠的教材依据（资料不足）。可以换一种问法、扩大到其它章节，或导入更多教材。本版本不会在未要求时用一般知识代替教材回答。',
        learningMode: 'direct',
        resultType: 'insufficient',
        requestId: active.requestId,
        errorCode: 'E_RETRIEVAL_EMPTY',
        retrievalExpanded: expanded,
        citations: []
      })
    )
    return
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return
  }

  const fragments = hitsToFragments(hits)
  // 补章节标题进 context（hitsToFragments 暂无 chapter；此处再查）
  for (const f of fragments) {
    const hit = hits.find((h) => h.chunkId === f.id)
    if (hit) f.chapterTitle = chapterTitleForChunk(hit.chapterId)
  }

  const messages = [
    { role: 'system' as const, content: buildDirectSystemPrompt() },
    {
      role: 'user' as const,
      content: `${buildDirectContextPrompt(fragments, retrieval.expansionNote)}\n\n用户问题：\n${userContent}`
    }
  ]

  let raw: string
  try {
    raw = await streamChatCompletion({
      messages,
      signal: active.controller.signal,
      onDelta: (piece) => {
        if (active.finalized || active.controller.signal.aborted) return
        emit({
          requestId: active.requestId,
          conversationId: active.conversationId,
          kind: 'delta',
          deltaText: piece
        })
      }
    })
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_NETWORK'
    if (code === 'E_CANCELLED' || active.controller.signal.aborted) {
      await writeStopped(active)
      return
    }
    const friendly = err instanceof Error && err.message ? err.message : '生成失败，请稍后重试。'
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: friendly,
        learningMode: 'direct',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code,
        retrievalExpanded: expanded,
        citations: []
      })
    )
    return
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return
  }

  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_OUTPUT_INVALID'
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: 'direct',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code,
        retrievalExpanded: expanded,
        citations: []
      })
    )
    return
  }

  const allowed = new Set(hits.map((h) => h.chunkId))
  const unknown: string[] = []
  const validIds = new Set<string>()
  for (const id of parsed.citationIds) {
    if (allowed.has(id)) validIds.add(id)
    else unknown.push(id)
  }
  if (unknown.length > 0) {
    console.info('[learning.cite] dropped unknown citation_ids count=', unknown.length)
  }

  const citations = buildCitationsFromHits(hits, validIds)
  let answer = parsed.answer
  if (unknown.length > 0 && citations.length > 0) {
    answer = `${answer}\n\n（有一条引用未能对应到资料，已忽略。）`
  }

  if (citations.length === 0) {
    // PRD 11.4：无有效引用却陈述教材 → 资料不足
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content:
          citations.length === 0 && parsed.citationIds.length === 0
            ? answer.includes('不足') || answer.includes('没有')
              ? answer
              : `当前范围内没有足够的教材依据支撑完整回答（资料不足）。\n\n${answer}`
            : '模型给出的引用无法对应到本轮资料，因此不展示为教材依据（按资料不足处理）。请换一种问法或调整范围后重试。',
        learningMode: 'direct',
        resultType: 'insufficient',
        requestId: active.requestId,
        errorCode: 'E_RETRIEVAL_EMPTY',
        retrievalExpanded: expanded,
        citations: []
      })
    )
    return
  }

  await finalize(active, () =>
    insertAssistantMessage({
      conversationId: active.conversationId,
      content: answer,
      learningMode: 'direct',
      resultType: 'answered',
      requestId: active.requestId,
      retrievalExpanded: expanded,
      citations
    })
  )
}

async function writeStopped(active: ActiveRequest): Promise<void> {
  await finalize(active, () =>
    insertAssistantMessage({
      conversationId: active.conversationId,
      content: '已停止生成',
      learningMode: 'direct',
      resultType: 'stopped',
      requestId: active.requestId,
      errorCode: 'E_CANCELLED',
      citations: []
    })
  )
}
