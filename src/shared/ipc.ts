/** IPC 契约：docs/IPC_API.md（阶段 1 + 阶段 2 学习 §8） */

export type IpcErrorCode = string

export interface IpcOk<T> {
  ok: true
  data: T
}

export interface IpcErr {
  ok: false
  code: IpcErrorCode
  message: string
}

export type IpcResult<T> = IpcOk<T> | IpcErr

export type Audience = 'student' | 'self' | 'exam' | 'professional'

export type ConversationScope =
  | { kind: 'library' }
  | { kind: 'documents'; documentIds: string[] }
  | { kind: 'chapters'; items: { documentId: string; chapterId: string }[] }

export interface ConversationDto {
  id: string
  title: string | null
  /** null：未覆盖，生效人群取当前 default_audience */
  audience: Audience | null
  scope: ConversationScope
  lastOpenedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface DocumentDto {
  id: string
  fileName: string
  byteSize: number | null
  pageCount: number | null
  status: string
  warning: string | null
  activeGeneration: number
  importedAt: string
  updatedAt: string
  contentHash: string | null
}

export interface ChapterDto {
  id: string
  documentId: string
  parentId: string | null
  title: string
  level: number | null
  pageStart: number | null
  pageEnd: number | null
  sourceType: 'toc' | 'inferred' | 'full' | 'manual'
}

export interface ConversationCreateInput {
  audience?: Audience | null
  scope?: ConversationScope
  /** 阶段 1 忽略（尚无 messages 表） */
  currentConversationId?: string
}

export interface ConversationSearchInput {
  query: string
}

export interface ConversationOpenInput {
  id: string
}

export interface ConversationSetScopeInput {
  conversationId: string
  scope: ConversationScope
}

export interface ConversationSetAudienceInput {
  conversationId: string
  audience: Audience | null
}

export interface ConversationRenameInput {
  conversationId: string
  title: string
}

export interface ConversationRemoveInput {
  conversationId: string
}

export interface DocumentImportDialogInput {
  origin?: 'library' | 'conversation'
  conversationId?: string
}

export interface DocumentImportItemResult {
  fileName: string
  ok: boolean
  documentId?: string
  code?: string
  message?: string
  duplicateOfDocumentId?: string
  needsDuplicateChoice?: boolean
  /** 仅 needsDuplicateChoice 时由 Main 回传，供 resolveDuplicate */
  filePath?: string
}

export interface DocumentImportResult {
  results: DocumentImportItemResult[]
}

export interface DocumentImportConfirmDuplicateInput {
  filePath: string
  action: 'open_existing' | 'import_as_new'
  conversationId?: string
}

export interface DocumentRemoveInput {
  documentId: string
}

export interface DocumentCancelParseInput {
  documentId: string
}

export interface DocumentReparseInput {
  documentId: string
}

export interface ChapterListInput {
  documentId: string
}

export interface SetDefaultAudienceInput {
  audience: Audience
}

export interface RetrievalSearchInput {
  query: string
  scope?: ConversationScope
  conversationId?: string
}

export interface RetrievalHitDto {
  chunkId: string
  documentId: string
  chapterId: string | null
  pageStart: number | null
  pageEnd: number | null
  text: string
  fileName: string
}

export interface RetrievalExpansionChapter {
  documentId: string
  chapterId: string
  title: string
}

export interface RetrievalSearchResult {
  hits: RetrievalHitDto[]
  expanded: boolean
  expandedTo?: RetrievalExpansionChapter[]
  expansionNote?: string
}

export interface RetrievalIntegrityResult {
  ok: boolean
  publishedActiveCount: number
  ftsCount: number
  missingInFts: string[]
  extraInFts: string[]
}

export interface ParseProgressEvent {
  documentId: string
  taskId: string
  status: string
  targetGeneration: number
  errorCode?: string
  message?: string
  pagesDone?: number
  pagesTotal?: number
}

export interface OpenExternalInput {
  url: string
}

/** docs/IPC_API.md §7.1。wipeAll 属阶段 4，本切片不在类型与通道中 */
export interface SettingsPublicDto {
  endpoint: string | null
  modelName: string | null
  /** 永不回传明文或密文 Key */
  hasKey: boolean
  dataDisclosureAccepted: boolean
  /** 回显 app_settings.default_audience；修改走 app.setDefaultAudience */
  defaultAudience: Audience
  updatedAt: string | null
}

export interface SettingsSaveInput {
  endpoint: string
  modelName: string
  /** 更换时传；缺省表示不更换 */
  apiKey?: string
  /** 必须为 true 才能保存 */
  dataDisclosureAccepted: true
}

export interface SettingsApi {
  get: () => Promise<IpcResult<SettingsPublicDto>>
  save: (input: SettingsSaveInput) => Promise<IpcResult<SettingsPublicDto>>
  test: () => Promise<IpcResult<{ okConnection: true }>>
  deleteKey: () => Promise<IpcResult<{ deleted: true }>>
}

/** 阶段 2：对齐 PRD 12.2 / IPC_API §8.2 */
export type MessageResultType =
  'answered' | 'insufficient' | 'general_knowledge' | 'stopped' | 'failed'

export type LearningMode = 'direct' | 'feynman' | 'simon' | 'review'

export type CitationValidity = 'valid' | 'chunk_missing' | 'document_deleted'

export interface CitationDto {
  id: string
  messageId: string
  chunkId: string | null
  documentId: string | null
  documentFilename: string
  chapterTitle: string | null
  pageStart: number | null
  pageEnd: number | null
  snippetText: string
  validity: CitationValidity
  sortOrder: number
}

export interface MessageDto {
  id: string
  conversationId: string
  role: 'user' | 'assistant' | 'system'
  content: string
  learningMode: LearningMode | null
  resultType: MessageResultType | null
  requestId: string | null
  errorCode: string | null
  retrievalExpanded: boolean
  citations: CitationDto[]
  createdAt: string
  updatedAt: string
}

export interface LearningAskInput {
  conversationId: string
  content: string
  learningMode: 'direct'
}

export interface LearningAskAccepted {
  requestId: string
  userMessage: MessageDto
}

export interface LearningCancelInput {
  requestId: string
}

export interface LearningProgressEvent {
  requestId: string
  conversationId: string
  kind: 'started' | 'delta' | 'final'
  deltaText?: string
  message?: MessageDto
  resultType?: MessageResultType
  errorCode?: string
  messageText?: string
}

export interface ConversationListMessagesInput {
  conversationId: string
  limit?: number
  beforeCreatedAt?: string
}

export interface CitationGetInput {
  messageId: string
}

export interface LearningApi {
  ask: (input: LearningAskInput) => Promise<IpcResult<LearningAskAccepted>>
  cancel: (input: LearningCancelInput) => Promise<IpcResult<{ cancelled: true }>>
  subscribe: (handler: (event: LearningProgressEvent) => void) => () => void
}

export interface CitationApi {
  get: (input: CitationGetInput) => Promise<IpcResult<{ citations: CitationDto[] }>>
}

export interface KnowmateApi {
  ping: () => Promise<IpcResult<{ pong: true }>>
  conversation: {
    create: (
      input: ConversationCreateInput
    ) => Promise<IpcResult<{ conversation: ConversationDto }>>
    list: () => Promise<IpcResult<{ conversations: ConversationDto[] }>>
    search: (
      input: ConversationSearchInput
    ) => Promise<IpcResult<{ conversations: ConversationDto[] }>>
    open: (input: ConversationOpenInput) => Promise<IpcResult<{ conversation: ConversationDto }>>
    setScope: (
      input: ConversationSetScopeInput
    ) => Promise<IpcResult<{ conversation: ConversationDto }>>
    setAudience: (
      input: ConversationSetAudienceInput
    ) => Promise<IpcResult<{ conversation: ConversationDto }>>
    rename: (
      input: ConversationRenameInput
    ) => Promise<IpcResult<{ conversation: ConversationDto }>>
    remove: (input: ConversationRemoveInput) => Promise<IpcResult<{ removedId: string }>>
    listMessages: (
      input: ConversationListMessagesInput
    ) => Promise<IpcResult<{ messages: MessageDto[] }>>
  }
  document: {
    import: (input: DocumentImportDialogInput) => Promise<IpcResult<DocumentImportResult>>
    resolveDuplicate: (
      input: DocumentImportConfirmDuplicateInput
    ) => Promise<IpcResult<DocumentImportItemResult>>
    list: () => Promise<IpcResult<{ documents: DocumentDto[] }>>
    remove: (input: DocumentRemoveInput) => Promise<IpcResult<{ removedId: string }>>
    cancelParse: (
      input: DocumentCancelParseInput
    ) => Promise<IpcResult<{ taskId: string; status: string }>>
    reparse: (input: DocumentReparseInput) => Promise<IpcResult<{ taskId: string }>>
  }
  chapter: {
    list: (input: ChapterListInput) => Promise<IpcResult<{ chapters: ChapterDto[] }>>
  }
  parse: {
    subscribe: (handler: (event: ParseProgressEvent) => void) => () => void
  }
  retrieval: {
    search: (input: RetrievalSearchInput) => Promise<IpcResult<RetrievalSearchResult>>
    integrityCheck: () => Promise<IpcResult<RetrievalIntegrityResult>>
  }
  app: {
    getLastConversation: () => Promise<IpcResult<{ conversationId: string | null }>>
    getDefaultAudience: () => Promise<IpcResult<{ audience: Audience }>>
    setDefaultAudience: (
      input: SetDefaultAudienceInput
    ) => Promise<IpcResult<{ audience: Audience }>>
  }
  settings: SettingsApi
  learning: LearningApi
  citation: CitationApi
}
