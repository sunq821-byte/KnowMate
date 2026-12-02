/** UI 展示辅助与非对话演示数据（对话/知识库主数据改由 IPC） */

import type { ConversationScope as IpcScope } from '../../../shared/ipc'

export type { Audience } from '../lib/audience'
export {
  AUDIENCE_OPTIONS,
  audienceLabel,
  defaultSkillForAudience,
  defaultSkillModeForAudience,
  skillModeLabel
} from '../lib/audience'

export type ParseStatus =
  | 'queued'
  | 'parsing'
  | 'indexing'
  | 'ready'
  | 'partial'
  | 'failed'
  | 'no_text'
  | 'cancelled'
  | 'interrupted'
  | 'index_failed'

export interface ChapterNode {
  id: string
  title: string
  sourceType?: 'toc' | 'inferred' | 'full' | 'manual'
  children?: ChapterNode[]
}

export interface DocumentItem {
  id: string
  title: string
  parseStatus: ParseStatus
  activeGeneration?: number
  warning?: string | null
  chapters: ChapterNode[]
  parseProgress?: { done: number; total: number; message?: string }
}

/** UI 用 scope：IPC 形状 + 展示 label */
export type ConversationScope = IpcScope & { label: string }

export interface WebRefItem {
  id: string
  url: string
  title: string | null
  label: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  status?: 'done' | 'streaming' | 'failed' | 'stopped'
  resultType?:
    | 'answered'
    | 'insufficient'
    | 'general_knowledge'
    | 'stopped'
    | 'failed'
    | null
  learningMode?: 'direct' | 'feynman' | 'simon' | 'review' | null
  skillSessionId?: string | null
  requestId?: string | null
  errorCode?: string | null
  retrievalExpanded?: boolean
  hasCite?: boolean
  hasWebRefs?: boolean
  sourceDocs?: string[]
  citations?: CiteItem[]
  webReferences?: WebRefItem[]
  selfExplainFeedback?: import('../../../shared/ipc').SelfExplainFeedbackDto | null
}

export interface Conversation {
  id: string
  title: string | null
  updatedAt: string
  scope: ConversationScope
  audienceOverride: import('../../../shared/ipc').Audience | null
  pinned?: boolean
  messages: ChatMessage[]
}

export interface CiteItem {
  id: string
  docTitle: string
  chapterTitle: string
  page?: number
  snippet: string
}

export interface RecordItem {
  id: string
  title: string
  kind: '对话' | '练习' | '需要再看'
  updatedAt: string
}

export const LIBRARY_SCOPE: ConversationScope = {
  kind: 'library',
  label: '全库'
}

/** 相对时间；支持 ISO 与旧原型空格分隔时间 */
export function formatRelativeShort(updatedAt: string): string {
  const now = Date.now()
  const normalized = updatedAt.includes('T') ? updatedAt : updatedAt.replace(' ', 'T')
  const t = new Date(normalized).getTime()
  if (Number.isNaN(t)) return ''
  const diffMin = Math.max(0, Math.round((now - t) / 60000))
  if (diffMin < 60) return `${Math.max(1, diffMin)}m`
  const diffH = Math.round(diffMin / 60)
  if (diffH < 48) return `${diffH}h`
  const diffD = Math.round(diffH / 24)
  return `${diffD}d`
}

export function shortDocName(title: string): string {
  return title.replace(/\.pdf$/i, '')
}

export const DEMO_CITATIONS: CiteItem[] = [
  {
    id: 'cite-1',
    docTitle: '高中物理必修一.pdf',
    chapterTitle: '第三章 牛顿运动定律',
    page: 48,
    snippet:
      '物体的加速度跟物体所受的合外力成正比，跟物体的质量成反比，加速度的方向跟合外力的方向相同。'
  }
]

export const DEMO_RECORDS: RecordItem[] = [
  {
    id: 'r1',
    title: '牛顿第二定律 · 费曼',
    kind: '对话',
    updatedAt: '2026-11-17 21:10'
  },
  {
    id: 'r2',
    title: '第三章 · 5 题练习',
    kind: '练习',
    updatedAt: '2026-11-17 20:40'
  },
  {
    id: 'r3',
    title: '合外力与加速度方向',
    kind: '需要再看',
    updatedAt: '2026-11-16 19:05'
  }
]

export function findChapterTitle(
  docs: DocumentItem[],
  documentId: string,
  chapterId: string
): string | null {
  const doc = docs.find((d) => d.id === documentId)
  if (!doc) return null
  const walk = (nodes: ChapterNode[]): string | null => {
    for (const n of nodes) {
      if (n.id === chapterId) return n.title
      if (n.children) {
        const hit = walk(n.children)
        if (hit) return hit
      }
    }
    return null
  }
  return walk(doc.chapters)
}
