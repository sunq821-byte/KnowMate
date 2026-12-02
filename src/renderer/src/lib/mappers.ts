import type {
  ChapterDto,
  CitationDto,
  ConversationDto,
  ConversationScope,
  DocumentDto,
  MessageDto,
  WebReferenceDto
} from '../../../shared/ipc'
import { WEB_REFERENCE_LABEL } from '../../../shared/ipc'
import type {
  ChapterNode,
  ChatMessage,
  CiteItem,
  Conversation,
  DocumentItem,
  ParseStatus
} from '../mock/demoData'

export function mapDocumentDto(dto: DocumentDto, chapters: ChapterNode[] = []): DocumentItem {
  return {
    id: dto.id,
    title: dto.fileName,
    parseStatus: toParseStatus(dto.status),
    activeGeneration: dto.activeGeneration,
    warning: dto.warning,
    chapters
  }
}

export function isLearnableDoc(doc: DocumentItem): boolean {
  if (doc.parseStatus === 'ready' || doc.parseStatus === 'partial') return true
  // 重新解析进行中：旧 active_generation 仍可学
  return (doc.activeGeneration ?? 0) > 0
}

export function toParseStatus(status: string): ParseStatus {
  if (
    status === 'queued' ||
    status === 'parsing' ||
    status === 'indexing' ||
    status === 'ready' ||
    status === 'partial' ||
    status === 'failed' ||
    status === 'no_text' ||
    status === 'cancelled' ||
    status === 'interrupted' ||
    status === 'index_failed'
  ) {
    return status
  }
  return 'failed'
}

export function mapChaptersToTree(chapters: ChapterDto[]): ChapterNode[] {
  const byParent = new Map<string | null, ChapterDto[]>()
  for (const ch of chapters) {
    const key = ch.parentId
    const list = byParent.get(key) ?? []
    list.push(ch)
    byParent.set(key, list)
  }
  const walk = (parentId: string | null): ChapterNode[] => {
    const list = byParent.get(parentId) ?? []
    return list.map((ch) => ({
      id: ch.id,
      title: ch.title,
      sourceType: ch.sourceType,
      children: walk(ch.id)
    }))
  }
  return walk(null)
}

export function scopeLabel(scope: ConversationScope, documents: DocumentItem[]): string {
  if (scope.kind === 'library') return '全库'
  if (scope.kind === 'documents') {
    const names = scope.documentIds.map((id) => documents.find((d) => d.id === id)?.title ?? id)
    return names.join('、') || '指定教材'
  }
  const names = scope.items.map((item) => {
    const doc = documents.find((d) => d.id === item.documentId)
    return doc ? `${doc.title}` : item.documentId
  })
  return names.join('、') || '指定章节'
}

export function mapConversationDto(
  dto: ConversationDto,
  documents: DocumentItem[],
  messages: ChatMessage[] = []
): Conversation {
  return {
    id: dto.id,
    title: dto.title,
    updatedAt: dto.updatedAt,
    scope: {
      ...dto.scope,
      label: scopeLabel(dto.scope, documents)
    },
    audienceOverride: dto.audience,
    pinned: false,
    messages
  }
}

export function mapCitationDto(c: CitationDto): CiteItem {
  const page = c.pageStart != null ? c.pageStart : c.pageEnd != null ? c.pageEnd : undefined
  const pageNote = c.pageStart == null && c.pageEnd == null ? '这段内容未能定位页码' : undefined
  return {
    id: c.id,
    docTitle: c.documentFilename,
    chapterTitle:
      c.validity === 'document_deleted'
        ? '来源已删除'
        : c.validity === 'chunk_missing'
          ? '片段缺失'
          : (c.chapterTitle ?? '（无章节）'),
    page,
    snippet: pageNote ? `${c.snippetText}\n（${pageNote}）` : c.snippetText
  }
}

export function mapWebReferenceDto(w: WebReferenceDto): import('../mock/demoData').WebRefItem {
  return {
    id: w.id,
    url: w.url,
    title: w.title,
    label: w.label || WEB_REFERENCE_LABEL
  }
}

export function mapMessageDto(m: MessageDto): ChatMessage {
  const citations = m.citations.map(mapCitationDto)
  const webReferences = (m.webReferences ?? []).map(mapWebReferenceDto)
  const sourceDocs = [
    ...new Set(m.citations.filter((c) => c.validity === 'valid').map((c) => c.documentFilename))
  ]
  let status: ChatMessage['status'] = 'done'
  if (m.resultType === 'failed') status = 'failed'
  if (m.resultType === 'stopped') status = 'stopped'
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status,
    resultType: m.resultType,
    learningMode: m.learningMode,
    skillSessionId: m.skillSessionId ?? null,
    requestId: m.requestId,
    errorCode: m.errorCode,
    retrievalExpanded: m.retrievalExpanded,
    hasCite: citations.length > 0,
    hasWebRefs: webReferences.length > 0,
    sourceDocs,
    citations,
    webReferences,
    selfExplainFeedback: m.selfExplainFeedback ?? null
  }
}

export function displayConversationTitle(title: string | null): string {
  return title?.trim() || '新对话'
}
