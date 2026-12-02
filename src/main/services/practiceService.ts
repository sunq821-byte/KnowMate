/**
 * 练习生成 / 作答（DATABASE §9.2 / IPC_API §8.7 / FR-QUIZ-001～004）
 */
import type {
  PracticeAbandonInput,
  PracticeAnswerPayload,
  PracticeAttemptDto,
  PracticeAttemptResult,
  PracticeCount,
  PracticeGenerateInput,
  PracticeGetInput,
  PracticeListInput,
  PracticeQuestionDto,
  PracticeSetDto,
  PracticeSetStatus,
  PracticeSubmitAnswerInput,
  PracticeSubmitResult,
  RetrievalHitDto,
  SelfExplainFeedbackDto
} from '../../shared/ipc'
import { PRACTICE_SOURCE_LABEL } from '../../shared/ipc'
import { isModelConfigured } from '../../shared/modelConfig'
import {
  checkPracticeCandidates,
  parsePracticeQuizOutput,
  type RawPracticeCandidate
} from '../ai/parsePracticeQuiz'
import {
  LEARNING_CONTEXT_TOP_K,
  hitsToFragments,
  type DirectPromptFragment
} from '../ai/prompts/directAnswer'
import {
  buildPracticeQuizSystemPrompt,
  buildPracticeQuizUserPrompt
} from '../ai/prompts/practiceQuiz'
import {
  buildSelfExplainSystemPrompt,
  buildSelfExplainUserPrompt,
  isShortSelfExplainInput
} from '../ai/prompts/selfExplain'
import {
  feedbackHasLocatableGap,
  parseSelfExplainOutput
} from '../ai/selfExplainFeedback'
import { getDb } from '../db/connection'
import { newId, nowIso } from '../db/ids'
import { streamChatCompletion } from './modelClient'
import {
  resolveNeedReviewKnowledgePoint,
  upsertNeedReview
} from './needReviewService'
import { RETRIEVAL_MAX_HITS, searchRetrieval } from './retrievalService'
import { getSettingsPublic } from './settingsService'

interface SetRow {
  id: string
  conversation_id: string | null
  document_id: string
  chapter_id: string | null
  knowledge_point: string | null
  requested_count: number
  actual_count: number
  status: PracticeSetStatus
  count_note: string | null
  fail_reason: string | null
  created_at: string
  updated_at: string
}

interface QuestionRow {
  id: string
  set_id: string
  sort_order: number
  stem: string
  type: 'single' | 'short'
  options_json: string | null
  correct_index: number | null
  explanation: string | null
  knowledge_point: string | null
  chunk_id: string
  document_id: string
  page_start: number | null
  page_end: number | null
  file_name: string
  chapter_title: string | null
  check_status: 'shown' | 'discarded'
  discard_reason: string | null
  created_at: string
}

interface AttemptRow {
  id: string
  question_id: string
  answer_payload: string
  result: PracticeAttemptResult
  feedback_json: string | null
  created_at: string
}

const generatingByConversation = new Set<string>()

function validationError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_VALIDATION' })
}

function notFoundError(message: string): Error {
  return Object.assign(new Error(message), { code: 'E_NOT_FOUND' })
}

function isPracticeCount(n: unknown): n is PracticeCount {
  return n === 3 || n === 5 || n === 8
}

function conversationExists(id: string): boolean {
  return Boolean(getDb().prepare(`SELECT id FROM conversations WHERE id = ?`).get(id))
}

function documentFileName(documentId: string): string | null {
  const row = getDb()
    .prepare(`SELECT file_name FROM documents WHERE id = ?`)
    .get(documentId) as { file_name: string } | undefined
  return row?.file_name ?? null
}

function chapterTitle(documentId: string, chapterId: string | null): string | null {
  if (!chapterId) return null
  const row = getDb()
    .prepare(
      `SELECT title FROM chapters WHERE id = ? AND document_id = ? LIMIT 1`
    )
    .get(chapterId, documentId) as { title: string } | undefined
  return row?.title ?? null
}

/** DATABASE §9.2.1：scope 单教材优先；否则命中最多，并列字典序最小 */
export function pickPrimaryDocumentId(
  hits: RetrievalHitDto[],
  scopeDocumentIds: string[] | null
): string | null {
  if (scopeDocumentIds && scopeDocumentIds.length === 1) {
    return scopeDocumentIds[0]!
  }
  if (hits.length === 0) return null
  const counts = new Map<string, number>()
  for (const h of hits) {
    counts.set(h.documentId, (counts.get(h.documentId) ?? 0) + 1)
  }
  let bestId: string | null = null
  let bestCount = -1
  for (const [id, count] of counts) {
    if (
      bestId === null ||
      count > bestCount ||
      (count === bestCount && id < bestId)
    ) {
      bestCount = count
      bestId = id
    }
  }
  return bestId
}

function loadScopeDocumentIds(conversationId: string): string[] | null {
  const row = getDb()
    .prepare(`SELECT scope_kind FROM conversations WHERE id = ?`)
    .get(conversationId) as { scope_kind: string } | undefined
  if (!row || row.scope_kind === 'library') return null
  const scopes = getDb()
    .prepare(
      `SELECT DISTINCT document_id FROM conversation_scopes WHERE conversation_id = ?`
    )
    .all(conversationId) as Array<{ document_id: string }>
  const ids = scopes.map((s) => s.document_id).filter(Boolean)
  return ids.length ? ids : null
}

function loadScopeChapterId(conversationId: string, documentId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT chapter_id FROM conversation_scopes
       WHERE conversation_id = ? AND document_id = ? AND chapter_id != ''
       ORDER BY chapter_id LIMIT 1`
    )
    .get(conversationId, documentId) as { chapter_id: string } | undefined
  return row?.chapter_id ?? null
}

function parseAnswerPayload(raw: string): PracticeAnswerPayload {
  const obj = JSON.parse(raw) as PracticeAnswerPayload
  if ('selectedIndex' in obj && typeof obj.selectedIndex === 'number') {
    return { selectedIndex: obj.selectedIndex }
  }
  if ('text' in obj && typeof obj.text === 'string') {
    return { text: obj.text }
  }
  return { text: '' }
}

function parseFeedback(raw: string | null): SelfExplainFeedbackDto | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as SelfExplainFeedbackDto
  } catch {
    return null
  }
}

function mapAttempt(row: AttemptRow): PracticeAttemptDto {
  return {
    id: row.id,
    questionId: row.question_id,
    answer: parseAnswerPayload(row.answer_payload),
    result: row.result,
    feedback: parseFeedback(row.feedback_json),
    createdAt: row.created_at
  }
}

function mapQuestion(row: QuestionRow, attempt: AttemptRow | null): PracticeQuestionDto {
  let options: string[] | null = null
  if (row.options_json) {
    try {
      const parsed = JSON.parse(row.options_json) as unknown
      options = Array.isArray(parsed) ? parsed.map(String) : null
    } catch {
      options = null
    }
  }
  return {
    id: row.id,
    setId: row.set_id,
    sortOrder: row.sort_order,
    stem: row.stem,
    type: row.type,
    options,
    correctIndex: row.correct_index,
    explanation: row.explanation,
    knowledgePoint: row.knowledge_point,
    chunkId: row.chunk_id,
    documentId: row.document_id,
    pageStart: row.page_start,
    pageEnd: row.page_end,
    fileName: row.file_name,
    chapterTitle: row.chapter_title,
    sourceLabel: PRACTICE_SOURCE_LABEL,
    checkStatus: row.check_status,
    attempt: attempt ? mapAttempt(attempt) : null
  }
}

function loadAttemptsByQuestionIds(ids: string[]): Map<string, AttemptRow> {
  const map = new Map<string, AttemptRow>()
  if (!ids.length) return map
  const placeholders = ids.map(() => '?').join(',')
  const rows = getDb()
    .prepare(`SELECT * FROM practice_attempts WHERE question_id IN (${placeholders})`)
    .all(...ids) as AttemptRow[]
  for (const r of rows) map.set(r.question_id, r)
  return map
}

function loadSetRow(setId: string): SetRow {
  const row = getDb().prepare(`SELECT * FROM practice_sets WHERE id = ?`).get(setId) as
    | SetRow
    | undefined
  if (!row) throw notFoundError('练习不存在')
  return row
}

function toSetDto(row: SetRow, includeQuestions: boolean, shownOnly = true): PracticeSetDto {
  let questions: PracticeQuestionDto[] = []
  if (includeQuestions) {
    const qRows = getDb()
      .prepare(
        shownOnly
          ? `SELECT * FROM practice_questions WHERE set_id = ? AND check_status = 'shown' ORDER BY sort_order`
          : `SELECT * FROM practice_questions WHERE set_id = ? ORDER BY sort_order`
      )
      .all(row.id) as QuestionRow[]
    const attempts = loadAttemptsByQuestionIds(qRows.map((q) => q.id))
    questions = qRows.map((q) => mapQuestion(q, attempts.get(q.id) ?? null))
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    documentId: row.document_id,
    chapterId: row.chapter_id,
    knowledgePoint: row.knowledge_point,
    documentFileName: documentFileName(row.document_id),
    requestedCount: row.requested_count as PracticeCount,
    actualCount: row.actual_count,
    status: row.status,
    countNote: row.count_note,
    failReason: row.fail_reason,
    questions,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function hitMeta(hit: RetrievalHitDto): {
  pageStart: number | null
  pageEnd: number | null
  fileName: string
  chapterTitle: string | null
} {
  return {
    pageStart: hit.pageStart,
    pageEnd: hit.pageEnd,
    fileName: hit.fileName,
    chapterTitle: chapterTitle(hit.documentId, hit.chapterId)
  }
}

function insertQuestion(
  setId: string,
  documentId: string,
  sortOrder: number,
  candidate: RawPracticeCandidate,
  checkStatus: 'shown' | 'discarded',
  discardReason: string | null,
  hit: RetrievalHitDto | undefined
): void {
  const meta = hit
    ? hitMeta(hit)
    : {
        pageStart: null,
        pageEnd: null,
        fileName: documentFileName(documentId) ?? '未知文件',
        chapterTitle: null
      }
  const type = candidate.type === 'single' ? 'single' : 'short'
  getDb()
    .prepare(
      `INSERT INTO practice_questions (
         id, set_id, sort_order, stem, type, options_json, correct_index, explanation,
         knowledge_point, chunk_id, document_id, page_start, page_end, file_name,
         chapter_title, check_status, discard_reason, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      newId(),
      setId,
      sortOrder,
      candidate.stem || '（空题干）',
      type,
      type === 'single' ? JSON.stringify(candidate.options ?? []) : null,
      type === 'single' ? candidate.correctIndex : null,
      candidate.explanation,
      candidate.knowledgePoint,
      candidate.chunkId || 'missing',
      documentId,
      meta.pageStart,
      meta.pageEnd,
      meta.fileName,
      meta.chapterTitle,
      checkStatus,
      discardReason,
      nowIso()
    )
}

function refreshSetStatusAfterAttempt(setId: string): SetRow {
  const db = getDb()
  const shown = db
    .prepare(
      `SELECT id FROM practice_questions WHERE set_id = ? AND check_status = 'shown'`
    )
    .all(setId) as Array<{ id: string }>
  const attempted = db
    .prepare(
      `SELECT COUNT(*) AS n FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
       WHERE q.set_id = ? AND q.check_status = 'shown'`
    )
    .get(setId) as { n: number }
  const row = loadSetRow(setId)
  let status = row.status
  if (status === 'ready' && attempted.n > 0) status = 'in_progress'
  if (shown.length > 0 && attempted.n >= shown.length) status = 'completed'
  if (status !== row.status) {
    db.prepare(`UPDATE practice_sets SET status = ?, updated_at = ? WHERE id = ?`).run(
      status,
      nowIso(),
      setId
    )
  } else {
    db.prepare(`UPDATE practice_sets SET updated_at = ? WHERE id = ?`).run(nowIso(), setId)
  }
  return loadSetRow(setId)
}

function lastUserMessage(conversationId: string): string | null {
  const row = getDb()
    .prepare(
      `SELECT content FROM messages
       WHERE conversation_id = ? AND role = 'user'
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(conversationId) as { content: string } | undefined
  const t = row?.content?.trim()
  return t || null
}

function buildRetrievalQuery(
  conversationId: string,
  knowledgePoint?: string | null
): string {
  const kp = knowledgePoint?.trim()
  if (kp) return kp
  const scopeTitle = getDb()
    .prepare(
      `SELECT ch.title AS title
       FROM conversation_scopes cs
       JOIN chapters ch ON ch.id = cs.chapter_id AND ch.document_id = cs.document_id
       WHERE cs.conversation_id = ? AND cs.chapter_id != ''
       ORDER BY cs.document_id, cs.chapter_id LIMIT 1`
    )
    .get(conversationId) as { title: string } | undefined
  if (scopeTitle?.title?.trim()) return scopeTitle.title.trim()
  const last = lastUserMessage(conversationId)
  if (last) return last.slice(0, 80)
  // 全库无提示时：用较宽的中文词，依赖 FTS bigram 召回已发布片段
  return '定律 概念 定义 公式'
}

/**
 * 供门禁直接注入坏候选（不走模型）。
 */
export function applyCheckedCandidatesToSet(
  setId: string,
  documentId: string,
  hits: RetrievalHitDto[],
  candidates: RawPracticeCandidate[],
  requestedCount: number
): PracticeSetDto {
  const allowed = new Set(hits.map((h) => h.chunkId))
  const hitById = new Map(hits.map((h) => [h.chunkId, h]))
  const checked = checkPracticeCandidates(candidates, allowed)
  let sort = 0
  for (const item of checked) {
    insertQuestion(
      setId,
      documentId,
      sort++,
      item.candidate,
      item.checkStatus,
      item.discardReason,
      item.candidate.chunkId ? hitById.get(item.candidate.chunkId) : undefined
    )
  }
  const shown = checked.filter((c) => c.checkStatus === 'shown').length
  const ts = nowIso()
  let status: PracticeSetStatus = 'ready'
  let countNote: string | null = null
  let failReason: string | null = null
  if (shown === 0) {
    status = 'failed'
    failReason = '没有通过基础检查的题目，未进入作答'
  } else if (shown < requestedCount) {
    countNote = `请求 ${requestedCount} 道，现有 ${shown} 道能对应到教材`
  }
  getDb()
    .prepare(
      `UPDATE practice_sets SET actual_count = ?, status = ?, count_note = ?, fail_reason = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(shown, status, countNote, failReason, ts, setId)
  return toSetDto(loadSetRow(setId), true)
}

export async function generatePractice(input: PracticeGenerateInput): Promise<PracticeSetDto> {
  if (!input?.conversationId || typeof input.conversationId !== 'string') {
    throw validationError('conversationId 必填')
  }
  if (!isPracticeCount(input.count)) {
    throw validationError('count 须为 3、5 或 8')
  }
  if (!conversationExists(input.conversationId)) {
    throw notFoundError('对话不存在')
  }
  const settings = getSettingsPublic()
  if (!isModelConfigured(settings)) {
    throw Object.assign(new Error('尚未配置模型：请先保存服务地址、模型名和密钥'), {
      code: 'E_MODEL_NOT_CONFIGURED'
    })
  }
  if (generatingByConversation.has(input.conversationId)) {
    throw validationError('请等待当前练习生成结束')
  }

  generatingByConversation.add(input.conversationId)
  try {
    const query = buildRetrievalQuery(input.conversationId, input.knowledgePoint)
    const retrieval = searchRetrieval({
      conversationId: input.conversationId,
      query
    })
    const hitsAll = retrieval.hits.slice(0, Math.min(RETRIEVAL_MAX_HITS, LEARNING_CONTEXT_TOP_K))
    const scopeDocs = loadScopeDocumentIds(input.conversationId)
    const documentId = pickPrimaryDocumentId(hitsAll, scopeDocs)

    if (!documentId || hitsAll.length === 0) {
      // 无命中时仍需合法 document_id？规则：失败可不建 set，或建 failed。
      // document_id NOT NULL —— 若无任何文档则抛资料不足。
      const anyDoc = getDb()
        .prepare(
          `SELECT id FROM documents WHERE status IN ('ready','partial') ORDER BY imported_at DESC LIMIT 1`
        )
        .get() as { id: string } | undefined
      if (!anyDoc) {
        throw Object.assign(new Error('当前范围内没有找到可靠的教材依据，无法出题'), {
          code: 'E_RETRIEVAL_EMPTY'
        })
      }
      // 有文档但无命中：创建 failed set（用 scope 首文档或 any）
      const fallbackDoc =
        (scopeDocs && scopeDocs[0]) || documentId || anyDoc.id
      const setId = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO practice_sets (
             id, conversation_id, document_id, chapter_id, knowledge_point,
             requested_count, actual_count, status, count_note, fail_reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 0, 'failed', NULL, ?, ?, ?)`
        )
        .run(
          setId,
          input.conversationId,
          fallbackDoc,
          loadScopeChapterId(input.conversationId, fallbackDoc),
          input.knowledgePoint?.trim() || null,
          input.count,
          '当前范围内没有找到可靠的教材依据，无法出题',
          ts,
          ts
        )
      return toSetDto(loadSetRow(setId), true)
    }

    const hits = hitsAll.filter((h) => h.documentId === documentId)
    if (hits.length === 0) {
      const setId = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO practice_sets (
             id, conversation_id, document_id, chapter_id, knowledge_point,
             requested_count, actual_count, status, count_note, fail_reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 0, 'failed', NULL, ?, ?, ?)`
        )
        .run(
          setId,
          input.conversationId,
          documentId,
          loadScopeChapterId(input.conversationId, documentId),
          input.knowledgePoint?.trim() || null,
          input.count,
          '当前范围内没有找到可靠的教材依据，无法出题',
          ts,
          ts
        )
      return toSetDto(loadSetRow(setId), true)
    }

    const setId = newId()
    const ts = nowIso()
    const chapterId = loadScopeChapterId(input.conversationId, documentId)
    getDb()
      .prepare(
        `INSERT INTO practice_sets (
           id, conversation_id, document_id, chapter_id, knowledge_point,
           requested_count, actual_count, status, count_note, fail_reason, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, 'generating', NULL, NULL, ?, ?)`
      )
      .run(
        setId,
        input.conversationId,
        documentId,
        chapterId,
        input.knowledgePoint?.trim() || null,
        input.count,
        ts,
        ts
      )

    const fragments: DirectPromptFragment[] = hitsToFragments(hits)
    try {
      const raw = await streamChatCompletion({
        messages: [
          { role: 'system', content: buildPracticeQuizSystemPrompt(input.count) },
          {
            role: 'user',
            content: buildPracticeQuizUserPrompt({
              fragments,
              requestedCount: input.count,
              knowledgePoint: input.knowledgePoint,
              documentFileName: documentFileName(documentId)
            })
          }
        ]
      })
      const candidates = parsePracticeQuizOutput(raw)
      return applyCheckedCandidatesToSet(setId, documentId, hits, candidates, input.count)
    } catch (err) {
      const message = err instanceof Error ? err.message : '出题失败'
      getDb()
        .prepare(
          `UPDATE practice_sets SET status = 'failed', fail_reason = ?, updated_at = ? WHERE id = ?`
        )
        .run(message, nowIso(), setId)
      return toSetDto(loadSetRow(setId), true)
    }
  } finally {
    generatingByConversation.delete(input.conversationId)
  }
}

export function getPractice(input: PracticeGetInput): PracticeSetDto {
  if (!input?.setId) throw validationError('setId 必填')
  return toSetDto(loadSetRow(input.setId), true)
}

export function listPractice(input?: PracticeListInput): PracticeSetDto[] {
  const limit =
    typeof input?.limit === 'number' && input.limit > 0 ? Math.min(input.limit, 100) : 50
  let rows: SetRow[]
  if (input?.conversationId) {
    rows = getDb()
      .prepare(
        `SELECT * FROM practice_sets WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT ?`
      )
      .all(input.conversationId, limit) as SetRow[]
  } else {
    rows = getDb()
      .prepare(`SELECT * FROM practice_sets ORDER BY updated_at DESC LIMIT ?`)
      .all(limit) as SetRow[]
  }
  return rows.map((r) => toSetDto(r, false))
}

export function abandonPractice(input: PracticeAbandonInput): PracticeSetDto {
  if (!input?.setId) throw validationError('setId 必填')
  const row = loadSetRow(input.setId)
  if (row.status === 'completed') return toSetDto(row, true)
  getDb()
    .prepare(`UPDATE practice_sets SET status = 'abandoned', updated_at = ? WHERE id = ?`)
    .run(nowIso(), input.setId)
  return toSetDto(loadSetRow(input.setId), true)
}

export async function submitPracticeAnswer(
  input: PracticeSubmitAnswerInput
): Promise<PracticeSubmitResult> {
  if (!input?.questionId) throw validationError('questionId 必填')
  if (!input.answer || typeof input.answer !== 'object') {
    throw validationError('answer 必填')
  }

  const q = getDb()
    .prepare(`SELECT * FROM practice_questions WHERE id = ?`)
    .get(input.questionId) as QuestionRow | undefined
  if (!q) throw notFoundError('题目不存在')
  if (q.check_status !== 'shown') throw validationError('该题不可作答')

  const existing = getDb()
    .prepare(`SELECT id FROM practice_attempts WHERE question_id = ?`)
    .get(q.id) as { id: string } | undefined
  if (existing) throw validationError('该题已作答')

  const set = loadSetRow(q.set_id)
  if (set.status === 'abandoned' || set.status === 'failed' || set.status === 'generating') {
    throw validationError('当前练习不可作答')
  }

  let result: PracticeAttemptResult
  let feedback: SelfExplainFeedbackDto | null = null
  let answerPayload: PracticeAnswerPayload

  if (q.type === 'single') {
    if (!('selectedIndex' in input.answer) || typeof input.answer.selectedIndex !== 'number') {
      throw validationError('单选须提交 selectedIndex')
    }
    const selectedIndex = input.answer.selectedIndex
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex > 3) {
      throw validationError('selectedIndex 无效')
    }
    answerPayload = { selectedIndex }
    result = selectedIndex === q.correct_index ? 'correct' : 'wrong'
  } else {
    if (!('text' in input.answer) || typeof input.answer.text !== 'string') {
      throw validationError('简答须提交 text')
    }
    const text = input.answer.text.trim()
    if (!text) throw validationError('请先填写简答')
    answerPayload = { text }

    const hitRow = getDb()
      .prepare(
        `SELECT c.id AS chunk_id, c.document_id, c.chapter_id, c.page_start, c.page_end, c.text,
                d.file_name
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
         WHERE c.id = ?`
      )
      .get(q.chunk_id) as
      | {
          chunk_id: string
          document_id: string
          chapter_id: string | null
          page_start: number | null
          page_end: number | null
          text: string
          file_name: string
        }
      | undefined

    if (!hitRow) {
      result = 'received_feedback'
      feedback = null
    } else {
      const hit: RetrievalHitDto = {
        chunkId: hitRow.chunk_id,
        documentId: hitRow.document_id,
        chapterId: hitRow.chapter_id,
        pageStart: hitRow.page_start,
        pageEnd: hitRow.page_end,
        text: hitRow.text,
        fileName: hitRow.file_name
      }
      const fragments = hitsToFragments([hit])
      const shortInput = isShortSelfExplainInput(text)
      try {
        const raw = await streamChatCompletion({
          messages: [
            { role: 'system', content: buildSelfExplainSystemPrompt() },
            {
              role: 'user',
              content: buildSelfExplainUserPrompt({
                fragments,
                userContent: `题目：${q.stem}\n\n用户作答：\n${text}`,
                knowledgePoint: q.knowledge_point,
                shortInput
              })
            }
          ]
        })
        const parsed = parseSelfExplainOutput(
          raw,
          new Set([hit.chunkId]),
          shortInput
        )
        feedback = parsed.feedback
        result = 'received_feedback'
      } catch {
        // 简答反馈失败：仍记 received_feedback，保留答案，feedback 空
        result = 'received_feedback'
        feedback = null
      }
    }
  }

  const attemptId = newId()
  const ts = nowIso()
  getDb()
    .prepare(
      `INSERT INTO practice_attempts (id, question_id, answer_payload, result, feedback_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      attemptId,
      q.id,
      JSON.stringify(answerPayload),
      result,
      feedback ? JSON.stringify(feedback) : null,
      ts
    )

  // need_review
  const shouldReview =
    result === 'wrong' ||
    (result === 'received_feedback' && feedback && feedbackHasLocatableGap(feedback))
  if (shouldReview) {
    const kp = resolveNeedReviewKnowledgePoint({
      sessionKnowledgePoint: q.knowledge_point,
      scopeChapterTitle: q.chapter_title,
      userContent: q.stem
    })
    const note =
      result === 'wrong'
        ? '练习单选答错'
        : '练习简答有遗漏或混淆'
    upsertNeedReview({
      knowledgePoint: kp,
      documentId: q.document_id,
      chapterId: set.chapter_id,
      conversationId: set.conversation_id,
      sourceType: 'quiz',
      note
    })
  }

  const updatedSet = refreshSetStatusAfterAttempt(q.set_id)
  const attemptRow = getDb()
    .prepare(`SELECT * FROM practice_attempts WHERE id = ?`)
    .get(attemptId) as AttemptRow
  const questionDto = mapQuestion(q, attemptRow)
  return {
    set: toSetDto(updatedSet, true),
    question: questionDto,
    attempt: mapAttempt(attemptRow)
  }
}

/** 门禁：创建 generating/ready 空壳 set */
export function createPracticeSetShell(input: {
  conversationId: string
  documentId: string
  chapterId?: string | null
  knowledgePoint?: string | null
  count: PracticeCount
  status?: PracticeSetStatus
}): string {
  const setId = newId()
  const ts = nowIso()
  getDb()
    .prepare(
      `INSERT INTO practice_sets (
         id, conversation_id, document_id, chapter_id, knowledge_point,
         requested_count, actual_count, status, count_note, fail_reason, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)`
    )
    .run(
      setId,
      input.conversationId,
      input.documentId,
      input.chapterId ?? null,
      input.knowledgePoint ?? null,
      input.count,
      input.status ?? 'generating',
      ts,
      ts
    )
  return setId
}
