/**
 * needReview:startReview 薄封装（FR-REC-003）
 */
import type { LearningAskAccepted, NeedReviewStartReviewInput } from '../../shared/ipc'
import {
  createConversation,
  resolveLastConversationId
} from './conversationService'
import { askDirect } from './learningOrchestrator'
import { getNeedReviewById } from './needReviewService'

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

export function startNeedReview(input: NeedReviewStartReviewInput): LearningAskAccepted {
  if (!input?.id || typeof input.id !== 'string') {
    throw coded('E_VALIDATION', 'id 必填')
  }
  const item = getNeedReviewById(input.id)
  if (!item) throw coded('E_NOT_FOUND', '需要再看条目不存在或已移除')

  let conversationId = input.conversationId?.trim() || null
  if (!conversationId) {
    conversationId = resolveLastConversationId()
  }
  if (!conversationId) {
    conversationId = createConversation({}).id
  }

  const content = `复习${item.knowledgePoint}`
  return askDirect({
    conversationId,
    content,
    learningMode: 'review',
    skillAction: 'switch_skill',
    knowledgePoint: item.knowledgePoint,
    documentId: item.documentId ?? undefined,
    chapterId: item.chapterId ?? undefined,
    needReviewId: item.id
  })
}
