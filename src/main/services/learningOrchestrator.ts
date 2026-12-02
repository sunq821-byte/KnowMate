import { BrowserWindow } from 'electron'
import type {
  Audience,
  LearningAskAccepted,
  LearningAskInput,
  LearningMode,
  LearningProgressEvent,
  MessageDto,
  RetrievalHitDto,
  SelfExplainFeedbackDto,
  SkillSessionSummaryDto
} from '../../shared/ipc'
import { isModelConfigured } from '../../shared/modelConfig'
import { isGeneralKnowledgeIntent } from '../ai/intentGeneralKnowledge'
import {
  parseDirectAnswerOutput,
  parseGeneralKnowledgeOutput,
  parseSimonListOutput,
  parseSkillAnswerOutput
} from '../ai/parseModelOutput'
import {
  LEARNING_CONTEXT_TOP_K,
  buildDirectContextPrompt,
  buildDirectSystemPrompt,
  hitsToFragments,
  type DirectPromptFragment
} from '../ai/prompts/directAnswer'
import {
  buildFeynmanSystemPrompt,
  buildFeynmanUserPrompt,
  type FeynmanPromptPhase
} from '../ai/prompts/feynman'
import {
  buildGeneralKnowledgeSystemPrompt,
  buildGeneralKnowledgeUserPrompt
} from '../ai/prompts/generalKnowledge'
import {
  buildSimonSystemPrompt,
  buildSimonUserPrompt,
  type SimonPromptPhase
} from '../ai/prompts/simon'
import {
  buildSelfExplainSystemPrompt,
  buildSelfExplainUserPrompt,
  isShortSelfExplainInput
} from '../ai/prompts/selfExplain'
import {
  feedbackHasLocatableGap,
  parseSelfExplainOutput
} from '../ai/selfExplainFeedback'
import {
  resolveLearningIntent,
  type AskLearningMode,
  type ResolvedLearningIntent
} from '../ai/resolveLearningIntent'
import {
  buildReviewSystemPrompt,
  buildReviewUserPrompt,
  type ReviewPromptPhase
} from '../ai/prompts/review'
import {
  extractReviewKnowledgePoint,
  gatherReviewHistory,
  type ReviewHistoryBundle
} from './reviewHistory'
import { generatePractice } from './practiceService'
import { setConversationScope } from './conversationService'
import { newId } from '../db/ids'
import { getDb } from '../db/connection'
import { getDefaultAudience } from './appSettingsService'
import { streamChatCompletion } from './modelClient'
import {
  getLastAssistantMessage,
  insertAssistantMessage,
  insertUserMessage,
  type CitationInsert,
  type WebReferenceInsert
} from './messageService'
import { RETRIEVAL_MAX_HITS, searchRetrieval } from './retrievalService'
import { getSettingsPublic } from './settingsService'
import {
  addFeynmanStuckItems,
  confirmActivePoint,
  createSession,
  getActiveItemTitle,
  getActiveSession,
  markSessionSwitched,
  replaceSimonPoints,
  toSummary,
  updateSession,
  type SkillSessionRow
} from './skillSessionService'
import {
  getNeedReviewById,
  getScopeChapterTitle,
  getScopeDocumentChapterIds,
  resolveNeedReviewKnowledgePoint,
  upsertNeedReview
} from './needReviewService'

interface ActiveRequest {
  requestId: string
  conversationId: string
  controller: AbortController
  finalized: boolean
  learningMode: LearningMode
  skillSessionId: string | null
  reviewKnowledgePoint?: string | null
  reviewDocumentId?: string | null
  reviewChapterId?: string | null
}

const activeByConversation = new Map<string, ActiveRequest>()
const activeByRequest = new Map<string, ActiveRequest>()

const GK_NO_LINK_MESSAGE = '这次没有拿到网页参考，因此不展示一般知识回答'
const RETRIEVAL_FAIL_MESSAGE = '检索失败，请稍后重试。本地资料仍可浏览。'
const INSUFFICIENT_EMPTY_MESSAGE =
  '当前范围内没有找到可靠的教材依据（资料不足）。可以换一种问法、扩大到其它章节，或导入更多教材。本版本不会在未要求时用一般知识代替教材回答。'
const DEFAULT_MODE_NOTE = '（说明：你未指定学习方法，因此按当前人群默认使用本方法。）'
const SWITCH_NOTE_PREFIX = '从这里改用'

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

function getEffectiveAudience(conversationId: string): Audience {
  const row = getDb()
    .prepare(`SELECT audience FROM conversations WHERE id = ?`)
    .get(conversationId) as { audience: string | null } | undefined
  if (
    row?.audience === 'student' ||
    row?.audience === 'self' ||
    row?.audience === 'exam' ||
    row?.audience === 'professional'
  ) {
    return row.audience
  }
  return getDefaultAudience()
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

function skillLabel(mode: AskLearningMode): string {
  if (mode === 'feynman') return '费曼学习法'
  if (mode === 'simon') return '西蒙学习法'
  if (mode === 'review') return '回顾复习'
  return '直接解答'
}

/** 去掉技能/动作套话后的检索关键词；过短则回退会话知识点或近期用户问题 */
function stripSkillPhrases(content: string): string {
  return content
    .replace(/用费曼学习法|费曼学习法|用费曼|用西蒙学习法|西蒙学习法|用西蒙/g, ' ')
    .replace(/回顾复习|复习一下|回顾一下/g, ' ')
    .replace(/复习|回顾/g, ' ')
    .replace(/直接告诉我|直接看答案|一次讲完|这个点先到这里|下一个点|下一点/g, ' ')
    .replace(/请完整讲解并给出来源/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isWeakTopic(text: string): boolean {
  const t = text.trim()
  if (t.length < 2) return true
  return /^(学习|复习|讲解|当前范围)(这一节|这一章|当前范围)?$/.test(t)
}

function recentUserTopic(conversationId: string): string | null {
  const rows = getDb()
    .prepare(
      `SELECT content FROM messages
       WHERE conversation_id = ? AND role = 'user'
       ORDER BY created_at DESC LIMIT 8`
    )
    .all(conversationId) as Array<{ content: string }>
  for (const r of rows) {
    const t = stripSkillPhrases(r.content)
    if (!isWeakTopic(t)) return t
  }
  return null
}

function scopeChapterFallback(conversationId: string): string | null {
  const ch = getDb()
    .prepare(
      `SELECT c.title FROM conversation_scopes cs
       JOIN chapters c ON c.id = cs.chapter_id AND c.document_id = cs.document_id
       WHERE cs.conversation_id = ? AND cs.chapter_id != ''
       LIMIT 1`
    )
    .get(conversationId) as { title: string } | undefined
  if (ch?.title) return ch.title
  const anyCh = getDb()
    .prepare(
      `SELECT c.title FROM chapters c
       JOIN documents d ON d.id = c.document_id
       WHERE d.active_generation > 0 AND d.status IN ('ready','partial')
         AND c.index_generation = d.active_generation
       ORDER BY c.page_start ASC LIMIT 1`
    )
    .get() as { title: string } | undefined
  return anyCh?.title ?? null
}

function buildRetrievalQuery(
  conversationId: string,
  content: string,
  session: SkillSessionRow | null
): string {
  const stripped = stripSkillPhrases(content)
  if (!isWeakTopic(stripped)) return stripped
  const kp = session?.knowledge_point?.trim()
  if (kp && !isWeakTopic(kp)) return kp
  const activeTitle = session ? getActiveItemTitle(session.id) : null
  if (activeTitle && !isWeakTopic(activeTitle)) return activeTitle.trim()
  const recent = recentUserTopic(conversationId)
  if (recent) return recent
  const fallback = scopeChapterFallback(conversationId)
  if (fallback) return fallback
  return stripped || content
}

function inferKnowledgePoint(content: string, conversationId: string): string | null {
  const stripped = stripSkillPhrases(content)
  if (!isWeakTopic(stripped)) return stripped.slice(0, 80)
  const recent = recentUserTopic(conversationId)
  if (recent) return recent.slice(0, 80)
  return scopeChapterFallback(conversationId)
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

  const audience = getEffectiveAudience(input.conversationId)
  const intent = resolveLearningIntent({
    learningMode: input.learningMode,
    skillAction: input.skillAction,
    content,
    audience
  })

  // 回顾：解析 need_review / 显式字段，并可选收窄 scope
  let reviewKnowledgePoint: string | null = input.knowledgePoint?.trim() || null
  let reviewDocumentId: string | null = input.documentId ?? null
  let reviewChapterId: string | null = input.chapterId ?? null
  if (intent.mode === 'review') {
    if (input.needReviewId) {
      const item = getNeedReviewById(input.needReviewId)
      if (!item) throw coded('E_NOT_FOUND', '需要再看条目不存在或已移除')
      reviewKnowledgePoint = item.knowledgePoint
      reviewDocumentId = item.documentId
      reviewChapterId = item.chapterId
    }
    if (!reviewKnowledgePoint) {
      reviewKnowledgePoint = extractReviewKnowledgePoint(content)
    }
    if (reviewDocumentId) {
      try {
        if (reviewChapterId) {
          setConversationScope({
            conversationId: input.conversationId,
            scope: {
              kind: 'chapters',
              items: [{ documentId: reviewDocumentId, chapterId: reviewChapterId }]
            }
          })
        } else {
          setConversationScope({
            conversationId: input.conversationId,
            scope: { kind: 'documents', documentIds: [reviewDocumentId] }
          })
        }
      } catch (err) {
        const code = (err as { code?: string }).code
        if (code !== 'E_VALIDATION') throw err
      }
    }
  }

  const requestId = newId()
  const skillSessionId: string | null = null
  const activeSkill = getActiveSession(input.conversationId)

  // 切换技能：保留旧消息，旧会话标 switched
  if (
    intent.action === 'switch_skill' &&
    (intent.mode === 'feynman' || intent.mode === 'simon' || intent.mode === 'review')
  ) {
    if (activeSkill && activeSkill.skill !== intent.mode) {
      markSessionSwitched(input.conversationId)
    }
  }

  const userMessage = insertUserMessage({
    conversationId: input.conversationId,
    content,
    learningMode: intent.mode,
    requestId,
    skillSessionId: activeSkill?.id ?? null
  })

  const controller = new AbortController()
  const active: ActiveRequest = {
    requestId,
    conversationId: input.conversationId,
    controller,
    finalized: false,
    learningMode: intent.mode,
    skillSessionId,
    reviewKnowledgePoint,
    reviewDocumentId,
    reviewChapterId
  }
  activeByConversation.set(input.conversationId, active)
  activeByRequest.set(requestId, active)

  void runPipeline(active, content, intent, audience).catch((err) => {
    console.error('[learning] pipeline unhandled', err instanceof Error ? err.message : String(err))
  })

  return { requestId, userMessage }
}

export function cancelLearning(requestId: string): { cancelled: true } {
  if (!requestId) throw coded('E_VALIDATION', 'requestId 必填')
  const active = activeByRequest.get(requestId)
  if (!active) {
    return { cancelled: true }
  }
  active.controller.abort()
  return { cancelled: true }
}

/** wipeAll 前：中止全部进行中的学习请求 */
export function cancelAllLearningRequests(): number {
  let n = 0
  for (const active of activeByRequest.values()) {
    active.controller.abort()
    n += 1
  }
  return n
}

async function runPipeline(
  active: ActiveRequest,
  userContent: string,
  intent: ResolvedLearningIntent,
  audience: Audience
): Promise<void> {
  emit({
    requestId: active.requestId,
    conversationId: active.conversationId,
    kind: 'started'
  })

  const lastAssistant = getLastAssistantMessage(active.conversationId)
  if (lastAssistant?.resultType === 'insufficient' && isGeneralKnowledgeIntent(userContent)) {
    await runGeneralKnowledgePipeline(active, userContent)
    return
  }

  // 直接解答：显式 direct，或无技能步骤时的 direct_answer
  const activeSession = getActiveSession(active.conversationId)

  // 独立「用自己的话解释」
  if (intent.action === 'self_explain') {
    await runSelfExplainPipeline(active, userContent, {
      sourceType: 'self_explain',
      session: activeSession?.skill === 'feynman' ? activeSession : null,
      advanceFeynman: false
    })
    return
  }

  if (intent.mode === 'direct') {
    // 若有活跃技能且用户点直接看答案
    if (intent.action === 'direct_answer' && activeSession) {
      await runSkillDirectInterrupt(active, userContent, activeSession, intent)
      return
    }
    await runDirectAnswerPipeline(active, userContent)
    return
  }

  // 费曼/西蒙
  if (intent.action === 'direct_answer') {
    await runSkillDirectInterrupt(active, userContent, activeSession, intent)
    return
  }

  if (
    intent.mode === 'simon' &&
    intent.action === 'confirm_point' &&
    activeSession?.skill === 'simon'
  ) {
    await runSimonConfirm(active, userContent, activeSession, intent)
    return
  }

  if (intent.mode === 'review') {
    await runReviewPipeline(active, userContent, intent, audience, activeSession)
    return
  }

  if (intent.mode === 'feynman') {
    await runFeynmanPipeline(active, userContent, intent, audience, activeSession)
    return
  }

  if (intent.mode === 'simon') {
    await runSimonPipeline(active, userContent, intent, audience, activeSession)
    return
  }

  await runDirectAnswerPipeline(active, userContent)
}

interface RetrieveOk {
  hits: RetrievalHitDto[]
  expanded: boolean
  expansionNote?: string
  fragments: DirectPromptFragment[]
}

async function retrieveOrFail(
  active: ActiveRequest,
  query: string
): Promise<RetrieveOk | 'failed' | 'insufficient' | 'stopped'> {
  const scopeCheck = checkScopeLearnable(active.conversationId)
  if (!scopeCheck.ok) {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: scopeCheck.message,
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: scopeCheck.code,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return 'failed'
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return 'stopped'
  }

  let retrieval
  try {
    retrieval = searchRetrieval({
      query,
      conversationId: active.conversationId
    })
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_RETRIEVAL_FAILED'
    const message = code === 'E_VALIDATION' ? (err as Error).message : RETRIEVAL_FAIL_MESSAGE
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: message,
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code === 'E_VALIDATION' ? 'E_RETRIEVAL_FAILED' : code,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return 'failed'
  }

  const hits = retrieval.hits.slice(0, Math.min(RETRIEVAL_MAX_HITS, LEARNING_CONTEXT_TOP_K))
  const expanded = retrieval.expanded === true

  const fragPreview = hitsToFragments(hits)
  const ctxChars = fragPreview.reduce((n, f) => n + f.text.length, 0)
  console.info(
    '[learning.context]',
    `conversation=${active.conversationId}`,
    `mode=${active.learningMode}`,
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
        content: INSUFFICIENT_EMPTY_MESSAGE,
        learningMode: active.learningMode,
        resultType: 'insufficient',
        requestId: active.requestId,
        errorCode: 'E_RETRIEVAL_EMPTY',
        retrievalExpanded: expanded,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return 'insufficient'
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return 'stopped'
  }

  const fragments = hitsToFragments(hits)
  for (const f of fragments) {
    const hit = hits.find((h) => h.chunkId === f.id)
    if (hit) f.chapterTitle = chapterTitleForChunk(hit.chapterId)
  }

  return { hits, expanded, expansionNote: retrieval.expansionNote, fragments }
}

async function streamModel(
  active: ActiveRequest,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<string | 'stopped' | 'failed'> {
  try {
    const raw = await streamChatCompletion({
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
    if (active.controller.signal.aborted) {
      await writeStopped(active)
      return 'stopped'
    }
    return raw
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_NETWORK'
    if (code === 'E_CANCELLED' || active.controller.signal.aborted) {
      await writeStopped(active)
      return 'stopped'
    }
    const friendly = err instanceof Error && err.message ? err.message : '生成失败，请稍后重试。'
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: friendly,
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return 'failed'
  }
}

function applyCitations(
  hits: RetrievalHitDto[],
  citationIds: string[],
  answer: string
): { citations: CitationInsert[]; answer: string; insufficient: boolean } {
  const allowed = new Set(hits.map((h) => h.chunkId))
  const unknown: string[] = []
  const validIds = new Set<string>()
  for (const id of citationIds) {
    if (allowed.has(id)) validIds.add(id)
    else unknown.push(id)
  }
  if (unknown.length > 0) {
    console.info('[learning.cite] dropped unknown citation_ids count=', unknown.length)
  }
  const citations = buildCitationsFromHits(hits, validIds)
  let out = answer
  if (unknown.length > 0 && citations.length > 0) {
    out = `${out}\n\n（有一条引用未能对应到资料，已忽略。）`
  }
  if (citations.length === 0) {
    return {
      citations: [],
      answer:
        citationIds.length === 0
          ? answer.includes('不足') || answer.includes('没有')
            ? answer
            : `当前范围内没有足够的教材依据支撑完整回答（资料不足）。\n\n${answer}`
          : '模型给出的引用无法对应到本轮资料，因此不展示为教材依据（按资料不足处理）。请换一种问法或调整范围后重试。',
      insufficient: true
    }
  }
  return { citations, answer: out, insufficient: false }
}

function prependNotes(
  body: string,
  opts: {
    usedAudienceDefault?: boolean
    switchFrom?: AskLearningMode | null
    mode: AskLearningMode
  }
): string {
  const parts: string[] = []
  if (opts.switchFrom && opts.switchFrom !== opts.mode) {
    parts.push(`${SWITCH_NOTE_PREFIX}${skillLabel(opts.mode)}。`)
  }
  if (opts.usedAudienceDefault) {
    parts.push(DEFAULT_MODE_NOTE)
  }
  if (parts.length === 0) return body
  return `${parts.join('\n')}\n\n${body}`
}

async function finishAnswered(
  active: ActiveRequest,
  content: string,
  citations: CitationInsert[],
  expanded: boolean,
  skillSession?: SkillSessionSummaryDto | null,
  selfExplainFeedback?: SelfExplainFeedbackDto | null
): Promise<void> {
  await finalize(
    active,
    () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content,
        learningMode: active.learningMode,
        resultType: 'answered',
        requestId: active.requestId,
        retrievalExpanded: expanded,
        skillSessionId: active.skillSessionId,
        selfExplainFeedback: selfExplainFeedback ?? null,
        citations
      }),
    skillSession ? { skillSession } : undefined
  )
}

async function finishInsufficient(
  active: ActiveRequest,
  content: string,
  expanded: boolean,
  skillSession?: SkillSessionSummaryDto | null
): Promise<void> {
  await finalize(
    active,
    () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content,
        learningMode: active.learningMode,
        resultType: 'insufficient',
        requestId: active.requestId,
        errorCode: 'E_RETRIEVAL_EMPTY',
        retrievalExpanded: expanded,
        skillSessionId: active.skillSessionId,
        citations: []
      }),
    skillSession ? { skillSession } : undefined
  )
}

async function runDirectAnswerPipeline(active: ActiveRequest, userContent: string): Promise<void> {
  const retrieved = await retrieveOrFail(active, userContent)
  if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return

  const messages = [
    { role: 'system' as const, content: buildDirectSystemPrompt() },
    {
      role: 'user' as const,
      content: `${buildDirectContextPrompt(retrieved.fragments, retrieved.expansionNote)}\n\n用户问题：\n${userContent}`
    }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: retrieved.expanded,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return
  }

  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  if (applied.insufficient) {
    await finishInsufficient(active, applied.answer, retrieved.expanded)
    return
  }
  await finishAnswered(active, applied.answer, applied.citations, retrieved.expanded)
}

async function ensureSkillSession(
  active: ActiveRequest,
  intent: ResolvedLearningIntent,
  audience: Audience,
  existing: SkillSessionRow | null,
  skill: 'feynman' | 'simon' | 'review',
  startStep: string,
  userContent: string,
  opts?: {
    knowledgePoint?: string | null
    documentId?: string | null
    chapterId?: string | null
  }
): Promise<{ session: SkillSessionRow; switched: boolean }> {
  let switched = false
  if (existing && existing.skill !== skill) {
    markSessionSwitched(active.conversationId)
    switched = true
    existing = null
  }
  if (existing && existing.skill === skill && existing.status === 'active') {
    active.skillSessionId = existing.id
    if (opts?.knowledgePoint && !existing.knowledge_point) {
      existing = updateSession(existing.id, { knowledgePoint: opts.knowledgePoint })
    }
    return { session: existing, switched: false }
  }
  const kp =
    opts?.knowledgePoint?.trim() ||
    inferKnowledgePoint(userContent, active.conversationId)
  const session = createSession({
    conversationId: active.conversationId,
    skill,
    audience,
    currentStep: startStep,
    usedAudienceDefault: intent.usedAudienceDefault,
    knowledgePoint: kp,
    documentId: opts?.documentId ?? null,
    chapterId: opts?.chapterId ?? null
  })
  active.skillSessionId = session.id
  return { session, switched }
}

/**
 * 自述反馈引擎（FR-UND-001）：独立入口与费曼 await_retell 共用。
 */
async function runSelfExplainPipeline(
  active: ActiveRequest,
  userContent: string,
  opts: {
    sourceType: 'self_explain' | 'feynman'
    session: SkillSessionRow | null
    advanceFeynman: boolean
    usedAudienceDefault?: boolean
    switchFrom?: AskLearningMode | null
  }
): Promise<void> {
  if (opts.session) {
    active.skillSessionId = opts.session.id
    active.learningMode = opts.session.skill === 'feynman' ? 'feynman' : active.learningMode
  }

  const shortInput = isShortSelfExplainInput(userContent)
  const query = buildRetrievalQuery(active.conversationId, userContent, opts.session)
  const retrieved = await retrieveOrFail(active, query)
  if (retrieved === 'failed' || retrieved === 'stopped') return
  if (retrieved === 'insufficient') {
    // 检索空：不评价对错，不写反馈 JSON
    return
  }

  const kp = resolveNeedReviewKnowledgePoint({
    sessionKnowledgePoint: opts.session?.knowledge_point ?? null,
    scopeChapterTitle: getScopeChapterTitle(active.conversationId),
    userContent
  })

  const messages = [
    { role: 'system' as const, content: buildSelfExplainSystemPrompt() },
    {
      role: 'user' as const,
      content: buildSelfExplainUserPrompt({
        fragments: retrieved.fragments,
        expansionNote: retrieved.expansionNote,
        userContent,
        knowledgePoint: kp,
        shortInput
      })
    }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  const allowed = new Set(retrieved.hits.map((h) => h.chunkId))
  let parsed
  try {
    parsed = parseSelfExplainOutput(raw, allowed, shortInput)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。你的原文已保留。',
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: retrieved.expanded,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return
  }

  if (opts.session && parsed.stuckPoints.length > 0) {
    addFeynmanStuckItems(opts.session.id, parsed.stuckPoints)
  }

  if (feedbackHasLocatableGap(parsed.feedback) || parsed.stuckPoints.length > 0) {
    const scopeIds = getScopeDocumentChapterIds(active.conversationId)
    const hit = retrieved.hits[0]
    upsertNeedReview({
      knowledgePoint: kp,
      documentId: scopeIds.documentId ?? hit?.documentId ?? null,
      chapterId: scopeIds.chapterId ?? hit?.chapterId ?? null,
      conversationId: active.conversationId,
      sourceType: opts.sourceType,
      note: parsed.stuckPoints.map((s) => s.title).join('；') || parsed.feedback.missing[0]?.text || null
    })
  }

  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  let skillSummary: SkillSessionSummaryDto | null | undefined
  if (opts.advanceFeynman && opts.session) {
    const updated = updateSession(opts.session.id, {
      currentStep: 'await_simpler',
      status: 'active'
    })
    skillSummary = toSummary(updated)
  } else if (opts.session) {
    skillSummary = toSummary(opts.session)
  }

  const body = prependNotes(applied.answer, {
    usedAudienceDefault: Boolean(opts.usedAudienceDefault),
    switchFrom: opts.switchFrom ?? null,
    mode: active.learningMode === 'feynman' ? 'feynman' : 'direct'
  })

  if (applied.insufficient) {
    // 有分类反馈但 citations 全丢：仍按资料不足，不写反馈 JSON（避免伪造成功对照）
    await finishInsufficient(active, body, retrieved.expanded, skillSummary)
    return
  }

  await finishAnswered(
    active,
    body,
    applied.citations,
    retrieved.expanded,
    skillSummary,
    parsed.feedback
  )
}

async function runFeynmanPipeline(
  active: ActiveRequest,
  userContent: string,
  intent: ResolvedLearningIntent,
  audience: Audience,
  existing: SkillSessionRow | null
): Promise<void> {
  const { session, switched } = await ensureSkillSession(
    active,
    intent,
    audience,
    existing,
    'feynman',
    'align',
    userContent
  )

  const step = session.current_step

  // 复述反馈步：共用自述引擎
  if (step === 'await_retell' || step === 'feedback') {
    await runSelfExplainPipeline(active, userContent, {
      sourceType: 'feynman',
      session,
      advanceFeynman: true,
      usedAudienceDefault: false,
      switchFrom: switched ? ((existing?.skill as AskLearningMode | undefined) ?? 'simon') : null
    })
    return
  }

  const phase: FeynmanPromptPhase = step === 'await_simpler' ? 'patch' : 'align'

  const retrieved = await retrieveOrFail(
    active,
    buildRetrievalQuery(active.conversationId, userContent, session)
  )
  if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return

  const defaultNote = intent.usedAudienceDefault && phase === 'align' ? DEFAULT_MODE_NOTE : null

  const messages = [
    { role: 'system' as const, content: buildFeynmanSystemPrompt(phase) },
    {
      role: 'user' as const,
      content: buildFeynmanUserPrompt({
        phase,
        fragments: retrieved.fragments,
        expansionNote: retrieved.expansionNote,
        userContent,
        defaultNote
      })
    }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  let parsed
  try {
    parsed = parseSkillAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: 'feynman',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: retrieved.expanded,
        skillSessionId: session.id,
        citations: []
      })
    )
    return
  }

  if (parsed.stuckPoints.length > 0) {
    addFeynmanStuckItems(session.id, parsed.stuckPoints)
  }

  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  let nextStep = session.current_step
  if (phase === 'align') nextStep = 'await_retell'
  else if (phase === 'patch') nextStep = 'completed'

  const updated = updateSession(session.id, {
    currentStep: nextStep,
    status: nextStep === 'completed' ? 'completed' : 'active'
  })

  const body = prependNotes(applied.answer, {
    usedAudienceDefault: intent.usedAudienceDefault && phase === 'align',
    switchFrom: switched ? ((existing?.skill as AskLearningMode | undefined) ?? 'simon') : null,
    mode: 'feynman'
  })

  if (applied.insufficient) {
    await finishInsufficient(active, body, retrieved.expanded, toSummary(updated))
    return
  }
  await finishAnswered(active, body, applied.citations, retrieved.expanded, toSummary(updated))
}

async function runSimonPipeline(
  active: ActiveRequest,
  userContent: string,
  intent: ResolvedLearningIntent,
  audience: Audience,
  existing: SkillSessionRow | null
): Promise<void> {
  const { session, switched } = await ensureSkillSession(
    active,
    intent,
    audience,
    existing,
    'simon',
    'listing',
    userContent
  )

  const needsList =
    session.current_step === 'listing' ||
    intent.action === 'switch_skill' ||
    !existing ||
    existing.skill !== 'simon'

  const phase: SimonPromptPhase = needsList ? 'list' : 'teach'
  const query = needsList
    ? buildRetrievalQuery(active.conversationId, userContent, session)
    : getActiveItemTitle(session.id) ||
      buildRetrievalQuery(active.conversationId, userContent, session)

  const retrieved = await retrieveOrFail(active, query)
  if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return

  const activeTitle = getActiveItemTitle(session.id)
  const defaultNote = intent.usedAudienceDefault && phase === 'list' ? DEFAULT_MODE_NOTE : null

  const messages = [
    { role: 'system' as const, content: buildSimonSystemPrompt(phase) },
    {
      role: 'user' as const,
      content: buildSimonUserPrompt({
        phase,
        fragments: retrieved.fragments,
        expansionNote: retrieved.expansionNote,
        userContent,
        activePointTitle: phase === 'teach' ? activeTitle : null,
        defaultNote
      })
    }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  if (phase === 'list') {
    let parsed
    try {
      parsed = parseSimonListOutput(raw)
    } catch {
      await finalize(active, () =>
        insertAssistantMessage({
          conversationId: active.conversationId,
          content: '没有得到可用的知识点列表，请换一种说法或直接说出一个知识点。',
          learningMode: 'simon',
          resultType: 'failed',
          requestId: active.requestId,
          errorCode: 'E_OUTPUT_INVALID',
          retrievalExpanded: retrieved.expanded,
          skillSessionId: session.id,
          citations: []
        })
      )
      return
    }

    if (parsed.points.length === 0) {
      await finishInsufficient(
        active,
        '没能整理出可用的知识点列表。请直接说出一个要学的知识点，或换一种问法。',
        retrieved.expanded,
        toSummary(session)
      )
      return
    }

    replaceSimonPoints(session.id, parsed.points)
    const first = getActiveItemTitle(session.id)
    // 列表后立刻短讲第一点：再跑一轮 teach（同请求内拼接）
    const teachRaw = await streamModel(active, [
      { role: 'system', content: buildSimonSystemPrompt('teach') },
      {
        role: 'user',
        content: buildSimonUserPrompt({
          phase: 'teach',
          fragments: retrieved.fragments,
          expansionNote: retrieved.expansionNote,
          userContent: `请只讲解：${first}`,
          activePointTitle: first
        })
      }
    ])
    if (teachRaw === 'stopped' || teachRaw === 'failed') return

    let teachParsed
    try {
      teachParsed = parseDirectAnswerOutput(teachRaw)
    } catch {
      teachParsed = { answer: parsed.answer, citationIds: parsed.citationIds }
    }

    const combined = `${parsed.answer}\n\n——\n当前点：${first ?? '（无）'}\n${teachParsed.answer}`
    const citeIds = [...parsed.citationIds, ...teachParsed.citationIds]
    const applied = applyCitations(retrieved.hits, citeIds, combined)
    const updated = updateSession(session.id, { currentStep: 'await_confirm' })
    const body = prependNotes(applied.answer, {
      usedAudienceDefault: intent.usedAudienceDefault,
      switchFrom: switched ? 'feynman' : null,
      mode: 'simon'
    })
    // 标注 AI 整理点
    const itemsNote = toSummary(updated)
      .items.filter((i) => i.sourceType === 'ai_organized')
      .map((i) => `「${i.title}」为 AI 整理，不是教材目录`)
      .join('；')
    const withAiNote = itemsNote ? `${body}\n\n（${itemsNote}）` : body

    if (applied.insufficient) {
      await finishInsufficient(active, withAiNote, retrieved.expanded, toSummary(updated))
      return
    }
    await finishAnswered(
      active,
      withAiNote,
      applied.citations,
      retrieved.expanded,
      toSummary(updated)
    )
    return
  }

  // teach existing active point
  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: 'simon',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: retrieved.expanded,
        skillSessionId: session.id,
        citations: []
      })
    )
    return
  }

  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  const updated = updateSession(session.id, { currentStep: 'await_confirm' })
  if (applied.insufficient) {
    await finishInsufficient(active, applied.answer, retrieved.expanded, toSummary(updated))
    return
  }
  await finishAnswered(
    active,
    applied.answer,
    applied.citations,
    retrieved.expanded,
    toSummary(updated)
  )
}

async function runSimonConfirm(
  active: ActiveRequest,
  userContent: string,
  session: SkillSessionRow,
  intent: ResolvedLearningIntent
): Promise<void> {
  active.skillSessionId = session.id
  const result = confirmActivePoint(session.id)
  if (result.done) {
    const updated = updateSession(session.id, { currentStep: 'completed', status: 'completed' })
    const retrieved = await retrieveOrFail(active, userContent)
    if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return
    const wrap =
      '这一轮列出的知识点都过完了。下面用教材依据作一句收束；你可以换一章、换方法，或继续追问细节。'
    const messages = [
      { role: 'system' as const, content: buildSimonSystemPrompt('direct') },
      {
        role: 'user' as const,
        content: buildSimonUserPrompt({
          phase: 'direct',
          fragments: retrieved.fragments,
          expansionNote: retrieved.expansionNote,
          userContent: `${wrap}\n用户确认：${userContent}`
        })
      }
    ]
    const raw = await streamModel(active, messages)
    if (raw === 'stopped' || raw === 'failed') return
    let parsed
    try {
      parsed = parseDirectAnswerOutput(raw)
    } catch {
      await finalize(
        active,
        () =>
          insertAssistantMessage({
            conversationId: active.conversationId,
            content: wrap,
            learningMode: 'simon',
            resultType: 'failed',
            requestId: active.requestId,
            errorCode: 'E_OUTPUT_INVALID',
            skillSessionId: session.id,
            citations: []
          }),
        { skillSession: toSummary(updated) }
      )
      return
    }
    const applied = applyCitations(
      retrieved.hits,
      parsed.citationIds,
      `${wrap}\n\n${parsed.answer}`
    )
    if (applied.insufficient) {
      await finishInsufficient(active, applied.answer, retrieved.expanded, toSummary(updated))
      return
    }
    await finishAnswered(
      active,
      applied.answer,
      applied.citations,
      retrieved.expanded,
      toSummary(updated)
    )
    return
  }

  // teach next point
  const retrieved = await retrieveOrFail(active, result.nextTitle || userContent)
  if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return

  const messages = [
    { role: 'system' as const, content: buildSimonSystemPrompt('teach') },
    {
      role: 'user' as const,
      content: buildSimonUserPrompt({
        phase: 'teach',
        fragments: retrieved.fragments,
        expansionNote: retrieved.expansionNote,
        userContent: `用户确认进入下一点。请讲解：${result.nextTitle}`,
        activePointTitle: result.nextTitle
      })
    }
  ]
  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return
  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: 'simon',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        skillSessionId: session.id,
        citations: []
      })
    )
    return
  }
  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  const updated = updateSession(session.id, { currentStep: 'await_confirm' })
  const body = `已记录当前点完成。下一点：${result.nextTitle}\n\n${applied.answer}`
  if (applied.insufficient) {
    await finishInsufficient(active, body, retrieved.expanded, toSummary(updated))
    return
  }
  await finishAnswered(active, body, applied.citations, retrieved.expanded, toSummary(updated))
  void intent
}

async function runSkillDirectInterrupt(
  active: ActiveRequest,
  userContent: string,
  existing: SkillSessionRow | null,
  intent: ResolvedLearningIntent
): Promise<void> {
  const skill = intent.mode === 'direct' ? (existing?.skill ?? 'feynman') : intent.mode
  const mode: LearningMode =
    skill === 'simon' ? 'simon' : skill === 'feynman' ? 'feynman' : 'direct'
  active.learningMode = mode

  let session = existing
  if (!session && (mode === 'feynman' || mode === 'simon')) {
    session = createSession({
      conversationId: active.conversationId,
      skill: mode,
      audience: getEffectiveAudience(active.conversationId),
      currentStep: 'direct_done',
      usedAudienceDefault: false,
      knowledgePoint: inferKnowledgePoint(userContent, active.conversationId)
    })
  }
  if (session) {
    active.skillSessionId = session.id
    if (!session.knowledge_point) {
      const kp = inferKnowledgePoint(userContent, active.conversationId)
      if (kp) session = updateSession(session.id, { knowledgePoint: kp })
    }
    session = updateSession(session.id, { currentStep: 'direct_done', status: 'completed' })
  }

  const retrieved = await retrieveOrFail(
    active,
    buildRetrievalQuery(active.conversationId, userContent, session)
  )
  if (retrieved === 'failed' || retrieved === 'insufficient' || retrieved === 'stopped') return

  const isSimon = mode === 'simon'
  const messages = isSimon
    ? [
        { role: 'system' as const, content: buildSimonSystemPrompt('direct') },
        {
          role: 'user' as const,
          content: buildSimonUserPrompt({
            phase: 'direct',
            fragments: retrieved.fragments,
            expansionNote: retrieved.expansionNote,
            userContent
          })
        }
      ]
    : [
        { role: 'system' as const, content: buildFeynmanSystemPrompt('direct') },
        {
          role: 'user' as const,
          content: buildFeynmanUserPrompt({
            phase: 'direct',
            fragments: retrieved.fragments,
            expansionNote: retrieved.expansionNote,
            userContent
          })
        }
      ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: mode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: retrieved.expanded,
        skillSessionId: active.skillSessionId,
        citations: []
      })
    )
    return
  }

  const applied = applyCitations(retrieved.hits, parsed.citationIds, parsed.answer)
  const summary = session ? toSummary(session) : undefined
  if (applied.insufficient) {
    await finishInsufficient(active, applied.answer, retrieved.expanded, summary)
    return
  }
  await finishAnswered(active, applied.answer, applied.citations, retrieved.expanded, summary)
}

async function runGeneralKnowledgePipeline(
  active: ActiveRequest,
  userContent: string
): Promise<void> {
  console.info(
    '[learning.gk]',
    `conversation=${active.conversationId}`,
    'branch=general_knowledge',
    'no_textbook_retrieve=true'
  )

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return
  }

  const messages = [
    { role: 'system' as const, content: buildGeneralKnowledgeSystemPrompt() },
    { role: 'user' as const, content: buildGeneralKnowledgeUserPrompt(userContent) }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  let parsed
  try {
    parsed = parseGeneralKnowledgeOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: GK_NO_LINK_MESSAGE,
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        citations: [],
        webReferences: []
      })
    )
    return
  }

  if (parsed.webLinks.length === 0) {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: GK_NO_LINK_MESSAGE,
        learningMode: active.learningMode,
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        citations: [],
        webReferences: []
      })
    )
    return
  }

  const webReferences: WebReferenceInsert[] = parsed.webLinks.map((w, i) => ({
    url: w.url,
    title: w.title,
    sortOrder: i
  }))

  await finalize(active, () =>
    insertAssistantMessage({
      conversationId: active.conversationId,
      content: parsed.explanation,
      learningMode: active.learningMode,
      resultType: 'general_knowledge',
      requestId: active.requestId,
      citations: [],
      webReferences
    })
  )
}

async function tryOptionalReviewQuiz(
  conversationId: string,
  knowledgePoint: string
): Promise<string | null> {
  try {
    const set = await generatePractice({
      conversationId,
      count: 3,
      knowledgePoint
    })
    const q = set.questions.find((x) => x.checkStatus === 'shown')
    if (!q || set.status === 'failed') {
      return set.failReason
        ? `（附带练习未生成：${set.failReason}）`
        : null
    }
    const opts =
      q.type === 'single' && q.options
        ? q.options.map((o, i) => `${i + 1}. ${o}`).join('\n')
        : ''
    const pages =
      q.pageStart != null ? `第 ${q.pageStart} 页` : '未能定位页码'
    return [
      '——',
      '附带一道已检查的新题（根据你的资料出题）：',
      q.stem,
      opts,
      `来源：${q.fileName} · ${q.chapterTitle || '章节未定位'} · ${pages}`,
      '可在「生成练习」中继续作答；本回顾说明仍然保留。'
    ].join('\n')
  } catch (err) {
    const msg = err instanceof Error ? err.message : '出题失败'
    return `（附带练习未生成：${msg}）`
  }
}

async function runReviewPipeline(
  active: ActiveRequest,
  userContent: string,
  intent: ResolvedLearningIntent,
  audience: Audience,
  existing: SkillSessionRow | null
): Promise<void> {
  active.learningMode = 'review'

  const kp =
    active.reviewKnowledgePoint?.trim() ||
    extractReviewKnowledgePoint(userContent) ||
    inferKnowledgePoint(userContent, active.conversationId)

  if (!kp) {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '请先说出要回顾的知识点，例如「复习牛顿第二定律」。',
        learningMode: 'review',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_VALIDATION',
        citations: []
      })
    )
    return
  }

  const { session, switched } = await ensureSkillSession(
    active,
    intent,
    audience,
    existing,
    'review',
    'gather',
    userContent,
    {
      knowledgePoint: kp,
      documentId: active.reviewDocumentId,
      chapterId: active.reviewChapterId
    }
  )

  const history: ReviewHistoryBundle = gatherReviewHistory({
    knowledgePoint: session.knowledge_point || kp,
    documentId: session.document_id ?? active.reviewDocumentId,
    chapterId: session.chapter_id ?? active.reviewChapterId
  })

  const step = session.current_step

  // 续作：replay 下 continue → 自述引擎；首轮已附带 optional_quiz
  if (
    (step === 'replay' || step === 'optional_quiz') &&
    intent.action === 'continue' &&
    existing?.skill === 'review' &&
    existing.id === session.id &&
    !history.sourceGone
  ) {
    await runSelfExplainPipeline(active, userContent, {
      sourceType: 'self_explain',
      session,
      advanceFeynman: false
    })
    updateSession(session.id, { currentStep: 'completed', status: 'completed' })
    return
  }

  // source_gone：不新检索、不 AI 说明
  if (history.sourceGone) {
    const phase: ReviewPromptPhase = 'source_gone'
    const messages = [
      { role: 'system' as const, content: buildReviewSystemPrompt(phase) },
      {
        role: 'user' as const,
        content: buildReviewUserPrompt({
          phase,
          fragments: [],
          knowledgePoint: history.knowledgePoint,
          historySummary: history.historySummary,
          userContent
        })
      }
    ]
    const raw = await streamModel(active, messages)
    if (raw === 'stopped' || raw === 'failed') return
    let answer = '来源已删除。以下是已保存的学习记录摘要，本次不生成新的教材讲解。\n\n'
    answer += history.historySummary
    try {
      const parsed = parseDirectAnswerOutput(raw)
      if (parsed.answer.trim()) answer = parsed.answer
    } catch {
      /* use fallback */
    }
    if (!answer.includes('来源已删除')) {
      answer = `来源已删除。\n\n${answer}`
    }
    const updated = updateSession(session.id, {
      currentStep: 'source_gone',
      status: 'completed'
    })
    const body = prependNotes(answer, {
      switchFrom: switched
        ? ((existing?.skill as AskLearningMode | undefined) ?? null)
        : null,
      mode: 'review'
    })
    await finishAnswered(active, body, [], false, toSummary(updated))
    return
  }

  // direct_answer 打断：资料仍在则完整讲解
  if (intent.action === 'direct_answer') {
    await runSkillDirectInterrupt(active, userContent, session, {
      ...intent,
      mode: 'feynman'
    })
    updateSession(session.id, { currentStep: 'completed', status: 'completed' })
    return
  }

  const phase: ReviewPromptPhase = history.hasAnyHistory ? 'replay' : 'no_history'
  updateSession(session.id, { currentStep: 'gather' })

  const switchFrom = switched
    ? ((existing?.skill as AskLearningMode | undefined) ?? null)
    : null

  // 回顾自行检索：空命中时要保留「无历史」文案，不能被通用 insufficient 盖住
  let hits: RetrievalHitDto[] = []
  let expanded = false
  let expansionNote: string | undefined
  try {
    const retrieval = searchRetrieval({
      query: buildRetrievalQuery(active.conversationId, history.knowledgePoint, session),
      conversationId: active.conversationId
    })
    hits = retrieval.hits.slice(0, Math.min(RETRIEVAL_MAX_HITS, LEARNING_CONTEXT_TOP_K))
    expanded = Boolean(retrieval.expanded)
    expansionNote = retrieval.expansionNote
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'E_RETRIEVAL_FAILED'
    const message = code === 'E_VALIDATION' ? (err as Error).message : RETRIEVAL_FAIL_MESSAGE
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: message,
        learningMode: 'review',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: code === 'E_VALIDATION' ? 'E_RETRIEVAL_FAILED' : code,
        skillSessionId: session.id,
        citations: []
      })
    )
    return
  }

  if (active.controller.signal.aborted) {
    await writeStopped(active)
    return
  }

  if (hits.length === 0) {
    let body =
      phase === 'no_history'
        ? `还没有这个点的学习记录。当前范围内也没有找到可引用的教材片段，请先导入或指定可学习资料后再回顾「${history.knowledgePoint}」。`
        : `以下是已保存的卡壳/错题摘要（当前范围暂时检索不到教材片段，先不新编讲解）：\n\n${history.historySummary}\n\n请用自己的话再讲讲这个知识点。`
    body = prependNotes(body, { switchFrom, mode: 'review' })
    const updated = updateSession(session.id, {
      currentStep: phase === 'no_history' ? 'completed' : 'replay',
      status: phase === 'no_history' ? 'completed' : 'active'
    })
    await finishInsufficient(active, body, expanded, toSummary(updated))
    return
  }

  const fragments = hitsToFragments(hits)
  const messages = [
    { role: 'system' as const, content: buildReviewSystemPrompt(phase) },
    {
      role: 'user' as const,
      content: buildReviewUserPrompt({
        phase,
        fragments,
        expansionNote,
        knowledgePoint: history.knowledgePoint,
        historySummary: history.historySummary,
        userContent
      })
    }
  ]

  const raw = await streamModel(active, messages)
  if (raw === 'stopped' || raw === 'failed') return

  let parsed
  try {
    parsed = parseDirectAnswerOutput(raw)
  } catch {
    await finalize(active, () =>
      insertAssistantMessage({
        conversationId: active.conversationId,
        content: '没有得到可用回复，请重试。',
        learningMode: 'review',
        resultType: 'failed',
        requestId: active.requestId,
        errorCode: 'E_OUTPUT_INVALID',
        retrievalExpanded: expanded,
        skillSessionId: session.id,
        citations: []
      })
    )
    return
  }

  const applied = applyCitations(hits, parsed.citationIds, parsed.answer)
  let answer = applied.answer
  if (phase === 'no_history' && !answer.includes('还没有这个点的学习记录')) {
    answer = `还没有这个点的学习记录。\n\n${answer}`
  }

  updateSession(session.id, { currentStep: 'optional_quiz' })
  const quizNote = await tryOptionalReviewQuiz(
    active.conversationId,
    history.knowledgePoint
  )
  if (quizNote) answer = `${answer}\n\n${quizNote}`

  const nextStep = phase === 'no_history' ? 'completed' : 'replay'
  const updated = updateSession(session.id, {
    currentStep: nextStep,
    status: nextStep === 'completed' ? 'completed' : 'active'
  })

  let body = prependNotes(answer, { switchFrom, mode: 'review' })
  if (history.hasAnyHistory) {
    const mentioned =
      /卡壳|错题|需要再看|未完成/.test(body) ||
      history.feynmanStuckTitles.some((t) => body.includes(t)) ||
      history.quizWrongStems.some((t) => body.includes(t.slice(0, 12)))
    if (!mentioned) {
      body = `${body}\n\n（历史摘要）\n${history.historySummary}`
    }
  }

  if (applied.insufficient) {
    await finishInsufficient(active, body, expanded, toSummary(updated))
    return
  }
  await finishAnswered(active, body, applied.citations, expanded, toSummary(updated))
  void audience
}

async function writeStopped(active: ActiveRequest): Promise<void> {
  await finalize(active, () =>
    insertAssistantMessage({
      conversationId: active.conversationId,
      content: '已停止生成',
      learningMode: active.learningMode,
      resultType: 'stopped',
      requestId: active.requestId,
      errorCode: 'E_CANCELLED',
      skillSessionId: active.skillSessionId,
      citations: []
    })
  )
}
