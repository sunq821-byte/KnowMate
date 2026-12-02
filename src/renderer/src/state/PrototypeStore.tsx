import { message } from 'antd'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import type {
  Audience,
  ConversationDto,
  ConversationScope as IpcScope,
  LearningProgressEvent,
  SettingsPublicDto
} from '../../../shared/ipc'
import { isModelConfigured } from '../../../shared/modelConfig'
import {
  AUDIENCE_OPTIONS,
  type ChatMessage,
  type Conversation,
  type DocumentItem
} from '../mock/demoData'
import {
  isLearnableDoc,
  mapChaptersToTree,
  mapConversationDto,
  mapDocumentDto,
  mapMessageDto,
  toParseStatus
} from '../lib/mappers'

export type CenterMode = 'chat' | 'kb' | 'search' | 'quiz' | 'records'
export type KbLoadState = 'ready' | 'loading' | 'error'
export type ImportOrigin = 'library' | 'conversation'

interface PrototypeState {
  documents: DocumentItem[]
  conversations: Conversation[]
  currentConversationId: string | null
  centerMode: CenterMode
  leftCollapsed: boolean
  rightCollapsed: boolean
  defaultAudience: Audience
  importOpen: boolean
  importOrigin: ImportOrigin
  settingsOpen: boolean
  scopePickerOpen: boolean
  kbLoadState: KbLoadState
  kbFocusDocId: string | null
  kbListNonce: number
  searchQuery: string
  searchResults: Conversation[]
  bootReady: boolean
  pingOk: boolean | null
  /** settings.get 的公开视图；未加载或读取失败为 null */
  modelSettings: SettingsPublicDto | null
  /** 地址、模型名、密钥、送出说明确认均已具备 */
  modelConfigured: boolean
  /** 聊天输入草稿；提到全局 state 以便进入设置页再返回时不丢失（仅内存，不落盘） */
  chatDraft: string
  /** 进行中的 learning requestId；无则为 null */
  learningRequestId: string | null
  /** 右栏当前展示来源的助手消息 id */
  citeMessageId: string | null
  /** 顶栏点选的技能；null 表示按人群默认 */
  selectedSkillMode: 'feynman' | 'simon' | null
  /** 当前打开的练习 setId；null 表示练习页待生成 */
  activePracticeSetId: string | null
}

interface PrototypeActions {
  newChat: () => void
  /** 在指定资料下新建对话；传 null 表示全库 */
  newChatInRepo: (documentId: string | null) => void
  openConversation: (id: string) => void
  /** 成功返回 true；失败已提示，返回 false（调用方可保持编辑态） */
  renameConversation: (id: string, title: string) => Promise<boolean>
  deleteConversation: (id: string) => void
  togglePinConversation: (id: string) => void
  moveConversationToRepo: (id: string, documentId: string | null) => void
  removeDocument: (documentId: string) => Promise<void>
  openDocumentInKb: (documentId: string) => void
  openKbList: () => void
  clearKbFocus: () => void
  setCenterMode: (mode: CenterMode) => void
  setLeftCollapsed: (v: boolean) => void
  setRightCollapsed: (v: boolean) => void
  /** origin 省略视为 library；知识库页用 library，ScopePicker 用 conversation */
  setImportOpen: (v: boolean, origin?: ImportOrigin) => void
  setSettingsOpen: (v: boolean) => void
  setScopePickerOpen: (v: boolean) => void
  setDefaultAudience: (a: Audience) => void
  setConversationAudience: (a: Audience | null) => void
  setSearchQuery: (q: string) => void
  runConversationSearch: (q: string) => void
  setScopeFromKb: (documentId: string, chapterId?: string) => void
  clearScope: () => void
  retryKbLoad: () => void
  simulateKbError: () => void
  refreshDocuments: (opts?: { quiet?: boolean }) => Promise<DocumentItem[]>
  /** 导入后同步对话列表；可传入刚创建的 DTO，或按 id 重新 open */
  onConversationImported: (created?: ConversationDto, reopenId?: string) => Promise<void>
  loadChaptersForDoc: (documentId: string) => Promise<void>
  cancelParse: (documentId: string) => Promise<void>
  reparseDocument: (documentId: string) => Promise<void>
  /** 重新读取模型配置；保存 / 删除密钥后由设置页调用 */
  refreshModelSettings: () => Promise<void>
  /** FR-SET-003：已二次确认后调用；成功则刷新为空学习台；失败返回 false 且不假装已清空 */
  wipeAllLocalData: () => Promise<boolean>
  setChatDraft: (value: string) => void
  sendLearningAsk: (
    content: string,
    opts?: {
      learningMode?: 'direct' | 'feynman' | 'simon' | 'review'
      skillAction?:
        | 'continue'
        | 'direct_answer'
        | 'confirm_point'
        | 'switch_skill'
        | 'self_explain'
      knowledgePoint?: string
      documentId?: string
      chapterId?: string
      needReviewId?: string
    }
  ) => Promise<void>
  startNeedReview: (needReviewId: string) => Promise<void>
  cancelLearning: () => Promise<void>
  setCiteMessageId: (id: string | null) => void
  setSelectedSkillMode: (mode: 'feynman' | 'simon' | null) => void
  setActivePracticeSetId: (id: string | null) => void
  openPractice: (setId?: string | null) => void
}

type PrototypeContextValue = PrototypeState &
  PrototypeActions & {
    currentConversation: Conversation | null
    effectiveAudience: Audience
  }

const PrototypeContext = createContext<PrototypeContextValue | null>(null)

function sliceNotReady(feature: string): void {
  message.info(`${feature}将在后续切片接入 IPC`)
}

function upsertConversation(list: Conversation[], next: Conversation): Conversation[] {
  const without = list.filter((c) => c.id !== next.id)
  return [next, ...without].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

function keepMessages(prev: Conversation[], mapped: Conversation): Conversation {
  const old = prev.find((c) => c.id === mapped.id)
  return { ...mapped, messages: old?.messages ?? mapped.messages }
}

function patchConversationMessages(
  list: Conversation[],
  conversationId: string,
  updater: (messages: ChatMessage[]) => ChatMessage[]
): Conversation[] {
  return list.map((c) =>
    c.id === conversationId
      ? { ...c, messages: updater(c.messages), updatedAt: new Date().toISOString() }
      : c
  )
}

export function PrototypeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [documents, setDocuments] = useState<DocumentItem[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null)
  const [centerMode, setCenterMode] = useState<CenterMode>('chat')
  const [activePracticeSetId, setActivePracticeSetId] = useState<string | null>(null)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)
  const [defaultAudience, setDefaultAudienceState] = useState<Audience>('self')
  const [importOpen, setImportOpenState] = useState(false)
  const [importOrigin, setImportOrigin] = useState<ImportOrigin>('library')
  const [settingsOpen, setSettingsOpen] = useState(false)

  const setImportOpen = useCallback((v: boolean, origin: ImportOrigin = 'library') => {
    if (v) setImportOrigin(origin)
    setImportOpenState(v)
  }, [])
  const [scopePickerOpen, setScopePickerOpen] = useState(false)
  const [kbLoadState, setKbLoadState] = useState<KbLoadState>('loading')
  const [kbFocusDocId, setKbFocusDocId] = useState<string | null>(null)
  const [kbListNonce, setKbListNonce] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<Conversation[]>([])
  const [bootReady, setBootReady] = useState(false)
  const [pingOk, setPingOk] = useState<boolean | null>(null)
  const [modelSettings, setModelSettings] = useState<SettingsPublicDto | null>(null)
  const modelConfigured = isModelConfigured(modelSettings)
  const [chatDraft, setChatDraft] = useState('')
  const [learningRequestId, setLearningRequestId] = useState<string | null>(null)
  const [citeMessageId, setCiteMessageId] = useState<string | null>(null)
  /** null = 发送时省略 learningMode，按人群默认 */
  const [selectedSkillMode, setSelectedSkillMode] = useState<'feynman' | 'simon' | null>(null)

  const refreshModelSettings = useCallback(async (): Promise<void> => {
    const api = window.knowmate
    if (!api?.settings?.get) return
    const result = await api.settings.get()
    if (result.ok) setModelSettings(result.data)
    else message.error(result.message)
  }, [])

  const refreshDocuments = useCallback(
    async (opts?: { quiet?: boolean }): Promise<DocumentItem[]> => {
      const api = window.knowmate
      if (!api?.document?.list) {
        setKbLoadState('error')
        return []
      }
      if (!opts?.quiet) setKbLoadState('loading')
      const result = await api.document.list()
      if (!result.ok) {
        setKbLoadState('error')
        message.error(result.message)
        return []
      }
      const mapped = result.data.documents.map((d) => mapDocumentDto(d))
      setDocuments((prev) =>
        mapped.map((doc) => {
          const old = prev.find((p) => p.id === doc.id)
          return old?.chapters?.length &&
            (doc.parseStatus === 'ready' || doc.parseStatus === 'partial')
            ? { ...doc, chapters: old.chapters, parseProgress: undefined }
            : { ...doc, parseProgress: old?.parseProgress }
        })
      )
      setKbLoadState('ready')
      return mapped
    },
    []
  )

  const loadChaptersForDoc = useCallback(async (documentId: string) => {
    const api = window.knowmate
    if (!api?.chapter?.list) return
    const result = await api.chapter.list({ documentId })
    if (!result.ok) {
      message.error(result.message)
      return
    }
    const tree = mapChaptersToTree(result.data.chapters)
    setDocuments((prev) => prev.map((d) => (d.id === documentId ? { ...d, chapters: tree } : d)))
  }, [])

  const cancelParse = useCallback(
    async (documentId: string) => {
      const api = window.knowmate
      if (!api?.document?.cancelParse) {
        message.error('取消接口不可用')
        return
      }
      const result = await api.document.cancelParse({ documentId })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      message.info('已请求取消解析')
      await refreshDocuments({ quiet: true })
    },
    [refreshDocuments]
  )

  const reparseDocument = useCallback(
    async (documentId: string) => {
      const api = window.knowmate
      if (!api?.document?.reparse) {
        message.error('重新解析接口不可用')
        return
      }
      const result = await api.document.reparse({ documentId })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      message.info('已重新排队解析')
      await refreshDocuments({ quiet: true })
    },
    [refreshDocuments]
  )

  useEffect(() => {
    let cancelled = false

    async function boot(): Promise<void> {
      const api = window.knowmate
      if (!api?.ping) {
        setPingOk(false)
        setBootReady(true)
        setKbLoadState('error')
        return
      }

      const ping = await api.ping()
      if (cancelled) return
      setPingOk(ping.ok && ping.data.pong === true)

      const [audienceRes, docsRes, listRes, lastRes] = await Promise.all([
        api.app.getDefaultAudience(),
        api.document.list(),
        api.conversation.list(),
        api.app.getLastConversation()
      ])
      if (cancelled) return

      if (audienceRes.ok) {
        setDefaultAudienceState(audienceRes.data.audience)
      }

      let docs: DocumentItem[] = []
      if (docsRes.ok) {
        docs = docsRes.data.documents.map((d) => mapDocumentDto(d))
        setDocuments(docs)
        setKbLoadState('ready')
      } else {
        setKbLoadState('error')
        message.error(docsRes.message)
      }

      let convs: Conversation[] = []
      if (listRes.ok) {
        convs = listRes.data.conversations.map((c) => mapConversationDto(c, docs))
        setConversations(convs)
      } else {
        message.error(listRes.message)
      }

      const lastId = lastRes.ok ? lastRes.data.conversationId : null
      let activeId: string | null = null
      if (lastId) {
        const openRes = await api.conversation.open({ id: lastId })
        if (cancelled) return
        if (openRes.ok) {
          const mapped = mapConversationDto(openRes.data.conversation, docs)
          setConversations((prev) => upsertConversation(prev, mapped))
          setCurrentConversationId(mapped.id)
          setCenterMode('chat')
          activeId = mapped.id
        } else if (convs[0]) {
          setCurrentConversationId(convs[0].id)
          activeId = convs[0].id
        }
      } else if (convs[0]) {
        setCurrentConversationId(convs[0].id)
        activeId = convs[0].id
      }

      if (activeId && api.conversation.listMessages) {
        const msgRes = await api.conversation.listMessages({ conversationId: activeId })
        if (!cancelled && msgRes.ok) {
          const mappedMsgs = msgRes.data.messages.map(mapMessageDto)
          setConversations((prev) => patchConversationMessages(prev, activeId!, () => mappedMsgs))
          const lastCited = [...mappedMsgs]
            .reverse()
            .find((m) => m.role === 'assistant' && (m.hasCite || m.hasWebRefs))
          setCiteMessageId(lastCited?.id ?? null)
        }
      }

      await refreshModelSettings()
      if (cancelled) return
      setBootReady(true)
    }

    void boot()
    return () => {
      cancelled = true
    }
  }, [refreshModelSettings])

  useEffect(() => {
    const api = window.knowmate
    if (!api?.parse?.subscribe) return
    const unsub = api.parse.subscribe((ev) => {
      setDocuments((prev) =>
        prev.map((d) => {
          if (d.id !== ev.documentId) return d
          const nextStatus = toParseStatus(ev.status)
          return {
            ...d,
            parseStatus: nextStatus,
            parseProgress:
              ev.pagesTotal != null
                ? {
                    done: ev.pagesDone ?? 0,
                    total: ev.pagesTotal,
                    message: ev.message
                  }
                : d.parseProgress,
            chapters: nextStatus === 'ready' || nextStatus === 'partial' ? d.chapters : []
          }
        })
      )
      const terminal = new Set([
        'ready',
        'partial',
        'failed',
        'no_text',
        'cancelled',
        'interrupted',
        'index_failed'
      ])
      if (terminal.has(ev.status)) {
        void (async () => {
          await refreshDocuments({ quiet: true })
          if (ev.status === 'ready' || ev.status === 'partial') {
            await loadChaptersForDoc(ev.documentId)
          }
        })()
      }
    })
    return unsub
  }, [refreshDocuments, loadChaptersForDoc])

  useEffect(() => {
    const api = window.knowmate
    if (!api?.learning?.subscribe) return
    const unsub = api.learning.subscribe((ev: LearningProgressEvent) => {
      if (ev.kind === 'started') {
        setConversations((prev) =>
          patchConversationMessages(prev, ev.conversationId, (msgs) => {
            if (msgs.some((m) => m.id === `stream-${ev.requestId}`)) return msgs
            return [
              ...msgs,
              {
                id: `stream-${ev.requestId}`,
                role: 'assistant',
                content: '',
                status: 'streaming',
                requestId: ev.requestId,
                hasCite: false,
                citations: []
              }
            ]
          })
        )
        return
      }
      if (ev.kind === 'delta' && ev.deltaText) {
        setConversations((prev) =>
          patchConversationMessages(prev, ev.conversationId, (msgs) =>
            msgs.map((m) =>
              m.id === `stream-${ev.requestId}` ? { ...m, content: m.content + ev.deltaText } : m
            )
          )
        )
        return
      }
      if (ev.kind === 'final') {
        setLearningRequestId((cur) => (cur === ev.requestId ? null : cur))
        const finalMsg = ev.message ? mapMessageDto(ev.message) : null
        if (
          finalMsg?.learningMode === 'feynman' ||
          finalMsg?.learningMode === 'simon' ||
          finalMsg?.learningMode === 'review'
        ) {
          setSelectedSkillMode(
            finalMsg.learningMode === 'review' ? null : finalMsg.learningMode
          )
        } else if (finalMsg?.learningMode === 'direct') {
          /* 直接解答不改顶栏技能选择 */
        }
        setConversations((prev) =>
          patchConversationMessages(prev, ev.conversationId, (msgs) => {
            const withoutStream = msgs.filter((m) => m.id !== `stream-${ev.requestId}`)
            return finalMsg ? [...withoutStream, finalMsg] : withoutStream
          })
        )
        if (finalMsg?.hasCite || finalMsg?.hasWebRefs) {
          setCiteMessageId(finalMsg.id)
          setRightCollapsed(false)
        }
      }
    })
    return unsub
  }, [])

  const sendLearningAsk = useCallback(
    async (
      content: string,
      opts?: {
        learningMode?: 'direct' | 'feynman' | 'simon' | 'review'
        skillAction?:
          | 'continue'
          | 'direct_answer'
          | 'confirm_point'
          | 'switch_skill'
          | 'self_explain'
        knowledgePoint?: string
        documentId?: string
        chapterId?: string
        needReviewId?: string
      }
    ): Promise<void> => {
      const text = content.trim()
      if (!text) return
      if (!modelConfigured) {
        message.warning('请先配置模型服务')
        return
      }
      const api = window.knowmate
      if (!api?.learning?.ask) {
        message.error('学习服务不可用')
        return
      }
      let conversationId = currentConversationId
      if (!conversationId) {
        if (!api.conversation?.create) {
          message.error('对话服务不可用')
          return
        }
        const created = await api.conversation.create({ scope: { kind: 'library' } })
        if (!created.ok) {
          message.error(created.message)
          return
        }
        const mapped = mapConversationDto(created.data.conversation, documents)
        setConversations((prev) => upsertConversation(prev, mapped))
        setCurrentConversationId(mapped.id)
        conversationId = mapped.id
      }
      if (learningRequestId) {
        message.warning('请等待当前回复结束或先停止')
        return
      }
      setChatDraft('')
      const learningMode = opts?.learningMode ?? selectedSkillMode ?? undefined
      const result = await api.learning.ask({
        conversationId,
        content: text,
        ...(learningMode ? { learningMode } : {}),
        ...(opts?.skillAction ? { skillAction: opts.skillAction } : {}),
        ...(opts?.knowledgePoint ? { knowledgePoint: opts.knowledgePoint } : {}),
        ...(opts?.documentId ? { documentId: opts.documentId } : {}),
        ...(opts?.chapterId ? { chapterId: opts.chapterId } : {}),
        ...(opts?.needReviewId ? { needReviewId: opts.needReviewId } : {})
      })
      if (!result.ok) {
        message.error(result.message)
        if (result.code === 'E_MODEL_NOT_CONFIGURED' || result.code === 'E_REPLY_SAVE_FAILED') {
          setChatDraft(text)
        }
        if (result.code === 'E_MODEL_NOT_CONFIGURED') {
          setSettingsOpen(true)
        }
        return
      }
      setLearningRequestId(result.data.requestId)
      const userMsg = mapMessageDto(result.data.userMessage)
      if (userMsg.learningMode === 'feynman' || userMsg.learningMode === 'simon') {
        setSelectedSkillMode(userMsg.learningMode)
      }
      if (userMsg.learningMode === 'review') {
        setCenterMode('chat')
      }
      setConversations((prev) =>
        patchConversationMessages(prev, conversationId!, (msgs) => {
          if (msgs.some((m) => m.id === userMsg.id)) return msgs
          return [...msgs, userMsg]
        })
      )
      void api.conversation.open({ id: conversationId! }).then((r) => {
        if (!r.ok) return
        setConversations((prev) =>
          upsertConversation(
            prev,
            keepMessages(prev, mapConversationDto(r.data.conversation, documents))
          )
        )
      })
    },
    [modelConfigured, currentConversationId, learningRequestId, documents, selectedSkillMode]
  )

  const cancelLearning = useCallback(async (): Promise<void> => {
    if (!learningRequestId) return
    const api = window.knowmate
    if (!api?.learning?.cancel) return
    const result = await api.learning.cancel({ requestId: learningRequestId })
    if (!result.ok) message.error(result.message)
  }, [learningRequestId])

  const startNeedReview = useCallback(
    async (needReviewId: string): Promise<void> => {
      if (!modelConfigured) {
        message.warning('请先配置模型服务')
        setSettingsOpen(true)
        return
      }
      const api = window.knowmate?.needReview?.startReview
      if (!api) {
        message.error('回顾入口不可用')
        return
      }
      if (learningRequestId) {
        message.warning('请等待当前回复结束或先停止')
        return
      }
      const result = await api({
        id: needReviewId,
        conversationId: currentConversationId ?? undefined
      })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      setCenterMode('chat')
      setLearningRequestId(result.data.requestId)
      const conversationId = result.data.userMessage.conversationId
      const userMsg = mapMessageDto(result.data.userMessage)
      setCurrentConversationId(conversationId)
      setConversations((prev) =>
        patchConversationMessages(prev, conversationId, (msgs) => {
          if (msgs.some((m) => m.id === userMsg.id)) return msgs
          return [...msgs, userMsg]
        })
      )
      const open = window.knowmate?.conversation?.open
      if (open) {
        const r = await open({ id: conversationId })
        if (r.ok) {
          setConversations((prev) =>
            upsertConversation(
              prev,
              keepMessages(prev, mapConversationDto(r.data.conversation, documents))
            )
          )
        }
      }
    },
    [modelConfigured, learningRequestId, currentConversationId, documents]
  )

  const currentConversation = conversations.find((c) => c.id === currentConversationId) ?? null

  const effectiveAudience: Audience = currentConversation?.audienceOverride ?? defaultAudience

  const newChatInRepo = useCallback(
    async (documentId: string | null) => {
      const api = window.knowmate
      if (!api?.conversation?.create) {
        message.error('对话服务不可用')
        return
      }
      const scope: IpcScope =
        documentId == null ? { kind: 'library' } : { kind: 'documents', documentIds: [documentId] }

      if (documentId && !documents.find((d) => d.id === documentId)) {
        message.error('资料不存在')
        return
      }

      const result = await api.conversation.create({ scope })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      const mapped = mapConversationDto(result.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, mapped))
      setCurrentConversationId(mapped.id)
      setCenterMode('chat')
      setLearningRequestId(null)
      setCiteMessageId(null)
    },
    [documents]
  )

  const newChat = useCallback(() => {
    void newChatInRepo(null)
  }, [newChatInRepo])

  const wipeAllLocalData = useCallback(async (): Promise<boolean> => {
    const api = window.knowmate
    if (!api?.settings?.wipeAll) {
      message.error('删除接口不可用')
      return false
    }
    const result = await api.settings.wipeAll()
    if (!result.ok) {
      message.error(result.message || '删除未完成，可能仍有残留，请重试')
      return false
    }

    setDocuments([])
    setConversations([])
    setCurrentConversationId(null)
    setActivePracticeSetId(null)
    setCenterMode('chat')
    setLearningRequestId(null)
    setCiteMessageId(null)
    setChatDraft('')
    setKbFocusDocId(null)
    setSearchQuery('')
    setSearchResults([])
    setDefaultAudienceState('self')
    setSelectedSkillMode(null)

    await refreshModelSettings()
    await refreshDocuments({ quiet: true })

    if (api.conversation?.create) {
      const created = await api.conversation.create({ scope: { kind: 'library' } })
      if (created.ok) {
        const mapped = mapConversationDto(created.data.conversation, [])
        setConversations([mapped])
        setCurrentConversationId(mapped.id)
      }
    }
    return true
  }, [refreshModelSettings, refreshDocuments])

  const loadMessagesFor = useCallback(async (conversationId: string): Promise<void> => {
    const api = window.knowmate
    if (!api?.conversation?.listMessages) return
    const result = await api.conversation.listMessages({ conversationId })
    if (!result.ok) {
      message.error(result.message)
      return
    }
    const mapped = result.data.messages.map(mapMessageDto)
    setConversations((prev) => patchConversationMessages(prev, conversationId, () => mapped))
    const lastCited = [...mapped]
      .reverse()
      .find((m) => m.role === 'assistant' && (m.hasCite || m.hasWebRefs))
    setCiteMessageId(lastCited?.id ?? null)
  }, [])

  const openConversation = useCallback(
    async (id: string) => {
      const api = window.knowmate
      if (!api?.conversation?.open) {
        message.error('对话服务不可用')
        return
      }
      const result = await api.conversation.open({ id })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      const mapped = mapConversationDto(result.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, keepMessages(prev, mapped)))
      setCurrentConversationId(mapped.id)
      setCenterMode('chat')
      setLearningRequestId(null)
      await loadMessagesFor(mapped.id)
    },
    [documents, loadMessagesFor]
  )

  const setConversationAudience = useCallback(
    async (a: Audience | null) => {
      if (!currentConversationId) return
      if (a && !AUDIENCE_OPTIONS.includes(a)) return
      const api = window.knowmate
      if (!api?.conversation?.setAudience) return
      const result = await api.conversation.setAudience({
        conversationId: currentConversationId,
        audience: a
      })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      const mapped = mapConversationDto(result.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, keepMessages(prev, mapped)))
    },
    [currentConversationId, documents]
  )

  const setDefaultAudience = useCallback(async (a: Audience) => {
    if (!AUDIENCE_OPTIONS.includes(a)) return
    const api = window.knowmate
    if (!api?.app?.setDefaultAudience) return
    const result = await api.app.setDefaultAudience({ audience: a })
    if (!result.ok) {
      message.error(result.message)
      return
    }
    setDefaultAudienceState(result.data.audience)
  }, [])

  const applyScope = useCallback(
    async (conversationId: string, scope: IpcScope) => {
      const api = window.knowmate
      if (!api?.conversation?.setScope) return
      const result = await api.conversation.setScope({ conversationId, scope })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      const mapped = mapConversationDto(result.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, mapped))
      setCurrentConversationId(mapped.id)
      setCenterMode('chat')
      setScopePickerOpen(false)
    },
    [documents]
  )

  const ensureConversation = useCallback(async (): Promise<string | null> => {
    if (currentConversationId) return currentConversationId
    const api = window.knowmate
    if (!api?.conversation?.create) return null
    const result = await api.conversation.create({})
    if (!result.ok) {
      message.error(result.message)
      return null
    }
    const mapped = mapConversationDto(result.data.conversation, documents)
    setConversations((prev) => upsertConversation(prev, mapped))
    setCurrentConversationId(mapped.id)
    return mapped.id
  }, [currentConversationId, documents])

  const setScopeFromKb = useCallback(
    async (documentId: string, chapterId?: string) => {
      const doc = documents.find((d) => d.id === documentId)
      if (!doc) return
      if (!isLearnableDoc(doc)) {
        message.warning('该资料尚未可学习，不能设为当前学习范围')
        return
      }
      const convId = await ensureConversation()
      if (!convId) return
      const scope: IpcScope = chapterId
        ? { kind: 'chapters', items: [{ documentId, chapterId }] }
        : { kind: 'documents', documentIds: [documentId] }
      await applyScope(convId, scope)
    },
    [documents, ensureConversation, applyScope]
  )

  const clearScope = useCallback(async () => {
    if (!currentConversationId) return
    await applyScope(currentConversationId, { kind: 'library' })
  }, [currentConversationId, applyScope])

  const renameConversation = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const api = window.knowmate
      if (!api?.conversation?.rename) {
        message.error('对话服务不可用')
        return false
      }
      const result = await api.conversation.rename({ conversationId: id, title })
      if (!result.ok) {
        message.error(result.message)
        return false
      }
      const mapped = mapConversationDto(result.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, mapped))
      return true
    },
    [documents]
  )

  const deleteConversation = useCallback(
    async (id: string) => {
      const api = window.knowmate
      if (!api?.conversation?.remove) {
        message.error('对话服务不可用')
        return
      }
      const result = await api.conversation.remove({ conversationId: id })
      if (!result.ok) {
        message.error(result.message)
        return
      }

      const remaining = conversations.filter((c) => c.id !== result.data.removedId)
      setConversations(remaining)
      setCenterMode('chat')

      if (currentConversationId !== id) return

      const nextId = remaining[0]?.id ?? null
      if (nextId) {
        // 与 UI 对齐：写回 last_conversation_id / last_opened_at
        const openRes = await api.conversation.open({ id: nextId })
        if (!openRes.ok) {
          message.error(openRes.message)
          setCurrentConversationId(nextId)
          return
        }
        const mapped = mapConversationDto(openRes.data.conversation, documents)
        setConversations((prev) => upsertConversation(prev, mapped))
        setCurrentConversationId(mapped.id)
        return
      }

      setCurrentConversationId(null)
    },
    [conversations, currentConversationId, documents]
  )

  const togglePinConversation = useCallback((id: string) => {
    void id
    sliceNotReady('置顶对话')
  }, [])

  const moveConversationToRepo = useCallback(
    async (id: string, documentId: string | null) => {
      const scope: IpcScope =
        documentId == null ? { kind: 'library' } : { kind: 'documents', documentIds: [documentId] }
      if (documentId && !documents.find((d) => d.id === documentId)) {
        message.error('资料不存在')
        return
      }
      await applyScope(id, scope)
    },
    [documents, applyScope]
  )

  const removeDocument = useCallback(
    async (documentId: string) => {
      const api = window.knowmate
      if (!api?.document?.remove) {
        message.error('移除接口不可用')
        return
      }
      const result = await api.document.remove({ documentId })
      if (!result.ok) {
        message.error(result.message)
        return
      }
      message.success('已移除资料')
      const docs = await refreshDocuments()
      // 刷新对话，使被删资料的 scope 展示与 Main 一致（空 documents scope 不改成 library）
      const listRes = await api.conversation.list()
      if (listRes.ok) {
        setConversations(listRes.data.conversations.map((c) => mapConversationDto(c, docs)))
      }
      if (kbFocusDocId === documentId) {
        setKbFocusDocId(null)
      }
    },
    [refreshDocuments, kbFocusDocId]
  )

  const onConversationImported = useCallback(
    async (created?: ConversationDto, reopenId?: string) => {
      const api = window.knowmate
      if (created) {
        const mapped = mapConversationDto(created, documents)
        setConversations((prev) => upsertConversation(prev, mapped))
        setCurrentConversationId(mapped.id)
        return
      }
      if (!reopenId || !api?.conversation?.open) return
      const openRes = await api.conversation.open({ id: reopenId })
      if (!openRes.ok) return
      const mapped = mapConversationDto(openRes.data.conversation, documents)
      setConversations((prev) => upsertConversation(prev, mapped))
      setCurrentConversationId(mapped.id)
    },
    [documents]
  )

  const openDocumentInKb = useCallback((documentId: string) => {
    setKbFocusDocId(documentId)
    setCenterMode('kb')
  }, [])

  const openKbList = useCallback(() => {
    setKbFocusDocId(null)
    setKbListNonce((n) => n + 1)
    setCenterMode('kb')
    void refreshDocuments()
  }, [refreshDocuments])

  const clearKbFocus = useCallback(() => {
    setKbFocusDocId(null)
  }, [])

  const openPractice = useCallback((setId?: string | null) => {
    setActivePracticeSetId(setId ?? null)
    setCenterMode('quiz')
  }, [])

  const runConversationSearch = useCallback(
    async (q: string) => {
      const trimmed = q.trim()
      if (!trimmed) {
        setSearchResults([])
        return
      }
      const api = window.knowmate
      if (!api?.conversation?.search) return
      const result = await api.conversation.search({ query: trimmed })
      if (!result.ok) {
        message.error(result.message)
        setSearchResults([])
        return
      }
      setSearchResults(result.data.conversations.map((c) => mapConversationDto(c, documents)))
    },
    [documents]
  )

  const retryKbLoad = useCallback(() => {
    void refreshDocuments()
  }, [refreshDocuments])

  const simulateKbError = useCallback(() => {
    setKbLoadState('error')
  }, [])

  const value = useMemo<PrototypeContextValue>(
    () => ({
      documents,
      conversations,
      currentConversationId,
      currentConversation,
      centerMode,
      leftCollapsed,
      rightCollapsed,
      defaultAudience,
      importOpen,
      importOrigin,
      settingsOpen,
      scopePickerOpen,
      kbLoadState,
      kbFocusDocId,
      kbListNonce,
      searchQuery,
      searchResults,
      bootReady,
      pingOk,
      modelSettings,
      modelConfigured,
      chatDraft,
      setChatDraft,
      learningRequestId,
      citeMessageId,
      setCiteMessageId,
      selectedSkillMode,
      setSelectedSkillMode,
      activePracticeSetId,
      setActivePracticeSetId,
      openPractice,
      sendLearningAsk,
      cancelLearning,
      startNeedReview,
      effectiveAudience,
      newChat,
      newChatInRepo: (documentId) => {
        void newChatInRepo(documentId)
      },
      openConversation: (id) => {
        void openConversation(id)
      },
      renameConversation,
      deleteConversation: (id) => {
        void deleteConversation(id)
      },
      togglePinConversation,
      moveConversationToRepo: (id, documentId) => {
        void moveConversationToRepo(id, documentId)
      },
      removeDocument,
      openDocumentInKb,
      openKbList,
      clearKbFocus,
      setCenterMode,
      setLeftCollapsed,
      setRightCollapsed,
      setImportOpen,
      setSettingsOpen,
      setScopePickerOpen,
      setDefaultAudience: (a) => {
        void setDefaultAudience(a)
      },
      setConversationAudience: (a) => {
        void setConversationAudience(a)
      },
      setSearchQuery,
      runConversationSearch: (q) => {
        void runConversationSearch(q)
      },
      setScopeFromKb: (documentId, chapterId) => {
        void setScopeFromKb(documentId, chapterId)
      },
      clearScope: () => {
        void clearScope()
      },
      retryKbLoad,
      simulateKbError,
      refreshDocuments,
      onConversationImported,
      loadChaptersForDoc,
      cancelParse,
      reparseDocument,
      refreshModelSettings,
      wipeAllLocalData
    }),
    [
      documents,
      conversations,
      currentConversationId,
      currentConversation,
      centerMode,
      leftCollapsed,
      rightCollapsed,
      defaultAudience,
      importOpen,
      importOrigin,
      settingsOpen,
      scopePickerOpen,
      kbLoadState,
      kbFocusDocId,
      kbListNonce,
      searchQuery,
      searchResults,
      bootReady,
      pingOk,
      modelSettings,
      modelConfigured,
      chatDraft,
      learningRequestId,
      citeMessageId,
      selectedSkillMode,
      activePracticeSetId,
      openPractice,
      startNeedReview,
      effectiveAudience,
      newChat,
      newChatInRepo,
      openConversation,
      renameConversation,
      deleteConversation,
      togglePinConversation,
      moveConversationToRepo,
      removeDocument,
      openDocumentInKb,
      openKbList,
      clearKbFocus,
      setImportOpen,
      setDefaultAudience,
      setConversationAudience,
      runConversationSearch,
      setScopeFromKb,
      clearScope,
      retryKbLoad,
      simulateKbError,
      refreshDocuments,
      onConversationImported,
      loadChaptersForDoc,
      cancelParse,
      reparseDocument,
      refreshModelSettings,
      wipeAllLocalData,
      sendLearningAsk,
      cancelLearning
    ]
  )

  return <PrototypeContext.Provider value={value}>{children}</PrototypeContext.Provider>
}

// Provider + hook 同文件是常见模式；允许非组件导出以便消费方导入 hook
// eslint-disable-next-line react-refresh/only-export-components -- usePrototype
export function usePrototype(): PrototypeContextValue {
  const ctx = useContext(PrototypeContext)
  if (!ctx) throw new Error('usePrototype must be used within PrototypeProvider')
  return ctx
}
