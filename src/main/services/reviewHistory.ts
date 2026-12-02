/**
 * 回顾历史聚合（AI_DESIGN §5.3.2）
 */
import type { NeedReviewItemDto, NeedReviewSourceType } from '../../shared/ipc'
import { getDb } from '../db/connection'
import { listNeedReview } from './needReviewService'

export type ReviewPriorSkill = 'feynman' | 'simon' | 'quiz' | 'generic'

export interface ReviewHistoryBundle {
  knowledgePoint: string
  documentId: string | null
  chapterId: string | null
  needReviewItems: NeedReviewItemDto[]
  simonPendingTitles: string[]
  feynmanStuckTitles: string[]
  quizWrongStems: string[]
  priorSkill: ReviewPriorSkill
  sourceGone: boolean
  documentFileName: string | null
  historySummary: string
  hasAnyHistory: boolean
}

function sameKey(
  a: { knowledgePoint: string; documentId: string | null; chapterId: string | null },
  kp: string,
  documentId: string | null,
  chapterId: string | null
): boolean {
  if (a.knowledgePoint !== kp) return false
  const dOk =
    (a.documentId == null && documentId == null) || a.documentId === documentId
  const cOk =
    (a.chapterId == null && chapterId == null) || a.chapterId === chapterId
  // 入口带了 document 时，也接受同知识点且 document 匹配（章可宽）
  if (documentId && a.documentId && a.documentId !== documentId) return false
  if (documentId && !a.documentId) return a.knowledgePoint === kp
  return dOk && (chapterId ? cOk || !a.chapterId : true)
}

export function isDocumentGone(documentId: string | null): boolean {
  if (!documentId) return false
  const row = getDb()
    .prepare(`SELECT id, status FROM documents WHERE id = ?`)
    .get(documentId) as { id: string; status: string } | undefined
  if (!row) return true
  return !['ready', 'partial'].includes(row.status)
}

export function getDocumentFileName(documentId: string | null): string | null {
  if (!documentId) return null
  const row = getDb()
    .prepare(`SELECT file_name FROM documents WHERE id = ?`)
    .get(documentId) as { file_name: string } | undefined
  return row?.file_name ?? null
}

function inferPriorSkill(
  sourceTypes: NeedReviewSourceType[],
  lastNonReviewSkill: string | null
): ReviewPriorSkill {
  if (lastNonReviewSkill === 'feynman' || lastNonReviewSkill === 'simon') {
    return lastNonReviewSkill
  }
  if (sourceTypes.includes('feynman') || sourceTypes.includes('self_explain')) return 'feynman'
  if (sourceTypes.includes('quiz')) return 'quiz'
  return 'generic'
}

function lastNonReviewSkill(
  knowledgePoint: string,
  documentId: string | null
): string | null {
  const row = getDb()
    .prepare(
      `SELECT skill FROM skill_sessions
       WHERE skill IN ('feynman', 'simon')
         AND knowledge_point = ?
         AND (? IS NULL OR document_id = ? OR document_id IS NULL)
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(knowledgePoint, documentId, documentId) as { skill: string } | undefined
  return row?.skill ?? null
}

function simonPending(
  knowledgePoint: string,
  documentId: string | null
): string[] {
  const session = getDb()
    .prepare(
      `SELECT id FROM skill_sessions
       WHERE skill = 'simon'
         AND (knowledge_point = ? OR knowledge_point IS NULL)
         AND (? IS NULL OR document_id = ? OR document_id IS NULL)
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(knowledgePoint, documentId, documentId) as { id: string } | undefined
  if (!session) return []
  const rows = getDb()
    .prepare(
      `SELECT title FROM skill_session_items
       WHERE session_id = ? AND item_status IN ('pending', 'active')
       ORDER BY sort_order ASC`
    )
    .all(session.id) as Array<{ title: string }>
  return rows.map((r) => r.title)
}

function feynmanStuck(
  knowledgePoint: string,
  documentId: string | null
): string[] {
  const session = getDb()
    .prepare(
      `SELECT id FROM skill_sessions
       WHERE skill = 'feynman'
         AND (knowledge_point = ? OR knowledge_point IS NULL)
         AND (? IS NULL OR document_id = ? OR document_id IS NULL)
       ORDER BY updated_at DESC LIMIT 1`
    )
    .get(knowledgePoint, documentId, documentId) as { id: string } | undefined
  if (!session) return []
  const rows = getDb()
    .prepare(
      `SELECT title, payload_json FROM skill_session_items
       WHERE session_id = ?
       ORDER BY sort_order ASC`
    )
    .all(session.id) as Array<{ title: string; payload_json: string | null }>
  return rows
    .filter((r) => {
      if (!r.payload_json) return true
      try {
        const p = JSON.parse(r.payload_json) as { kind?: string }
        return p.kind === 'feynman_stuck' || !p.kind
      } catch {
        return true
      }
    })
    .map((r) => r.title)
}

function quizWrongStems(knowledgePoint: string, documentId: string | null): string[] {
  const rows = getDb()
    .prepare(
      `SELECT q.stem AS stem
       FROM practice_attempts a
       JOIN practice_questions q ON q.id = a.question_id
       JOIN practice_sets s ON s.id = q.set_id
       WHERE a.result = 'wrong'
         AND q.check_status = 'shown'
         AND (
           q.knowledge_point = ?
           OR s.knowledge_point = ?
         )
         AND (? IS NULL OR q.document_id = ? OR s.document_id = ?)
       ORDER BY a.created_at DESC
       LIMIT 5`
    )
    .all(
      knowledgePoint,
      knowledgePoint,
      documentId,
      documentId,
      documentId
    ) as Array<{ stem: string }>
  return rows.map((r) => r.stem)
}

export function gatherReviewHistory(input: {
  knowledgePoint: string
  documentId?: string | null
  chapterId?: string | null
}): ReviewHistoryBundle {
  const kp = input.knowledgePoint.trim() || '（未命名知识点）'
  const documentId = input.documentId ?? null
  const chapterId = input.chapterId ?? null

  const all = listNeedReview()
  const needReviewItems = all.filter((i) =>
    sameKey(
      {
        knowledgePoint: i.knowledgePoint,
        documentId: i.documentId,
        chapterId: i.chapterId
      },
      kp,
      documentId,
      chapterId
    )
  )

  const simonPendingTitles = simonPending(kp, documentId)
  const feynmanStuckTitles = feynmanStuck(kp, documentId)
  const wrongs = quizWrongStems(kp, documentId)
  const priorSkill = inferPriorSkill(
    needReviewItems.map((i) => i.sourceType),
    lastNonReviewSkill(kp, documentId)
  )

  const sourceGone = isDocumentGone(documentId)
  const documentFileName = getDocumentFileName(documentId)

  const lines: string[] = []
  if (needReviewItems.length) {
    lines.push(
      '需要再看：' +
        needReviewItems
          .slice(0, 5)
          .map((i) => `${i.knowledgePoint}${i.note ? `（${i.note}）` : ''}`)
          .join('；')
    )
  }
  if (feynmanStuckTitles.length) {
    lines.push('费曼卡壳：' + feynmanStuckTitles.slice(0, 5).join('；'))
  }
  if (simonPendingTitles.length) {
    lines.push('西蒙未完成点：' + simonPendingTitles.slice(0, 5).join('；'))
  }
  if (wrongs.length) {
    lines.push('练习错题要点：' + wrongs.slice(0, 3).join('；'))
  }
  if (!lines.length) {
    lines.push('无已保存的卡壳或错题记录。')
  }

  const hasAnyHistory =
    needReviewItems.length > 0 ||
    feynmanStuckTitles.length > 0 ||
    simonPendingTitles.length > 0 ||
    wrongs.length > 0

  return {
    knowledgePoint: kp,
    documentId,
    chapterId,
    needReviewItems,
    simonPendingTitles,
    feynmanStuckTitles,
    quizWrongStems: wrongs,
    priorSkill,
    sourceGone,
    documentFileName,
    historySummary: lines.join('\n'),
    hasAnyHistory
  }
}

/** 从短句截取知识点：「复习牛顿第二定律」→「牛顿第二定律」 */
export function extractReviewKnowledgePoint(content: string): string | null {
  const t = content.trim()
  const m = t.match(/(?:复习|回顾)(?:一下|这个|该)?\s*(.+)$/)
  if (m?.[1]) {
    const kp = m[1].replace(/[。！？.!?]+$/, '').trim()
    return kp || null
  }
  return null
}
