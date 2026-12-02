import { contextBridge, ipcRenderer } from 'electron'
import type {
  ChapterListInput,
  CitationGetInput,
  OpenExternalInput,
  ConversationCreateInput,
  ConversationListMessagesInput,
  ConversationOpenInput,
  ConversationRemoveInput,
  ConversationRenameInput,
  ConversationSearchInput,
  ConversationSetAudienceInput,
  ConversationSetScopeInput,
  DocumentCancelParseInput,
  DocumentImportConfirmDuplicateInput,
  DocumentImportDialogInput,
  DocumentRemoveInput,
  DocumentReparseInput,
  IpcResult,
  KnowmateApi,
  LearningAskInput,
  LearningCancelInput,
  LearningProgressEvent,
  NeedReviewListInput,
  NeedReviewRemoveInput,
  NeedReviewStartReviewInput,
  ParseProgressEvent,
  PracticeAbandonInput,
  PracticeGenerateInput,
  PracticeGetInput,
  PracticeListInput,
  PracticeSubmitAnswerInput,
  RetrievalSearchInput,
  SetDefaultAudienceInput,
  SettingsSaveInput
} from '../shared/ipc'

const knowmate: KnowmateApi = {
  ping: (): Promise<IpcResult<{ pong: true }>> => ipcRenderer.invoke('knowmate:ping'),

  conversation: {
    create: (input: ConversationCreateInput) =>
      ipcRenderer.invoke('knowmate:conversation:create', input),
    list: () => ipcRenderer.invoke('knowmate:conversation:list'),
    search: (input: ConversationSearchInput) =>
      ipcRenderer.invoke('knowmate:conversation:search', input),
    open: (input: ConversationOpenInput) => ipcRenderer.invoke('knowmate:conversation:open', input),
    setScope: (input: ConversationSetScopeInput) =>
      ipcRenderer.invoke('knowmate:conversation:setScope', input),
    setAudience: (input: ConversationSetAudienceInput) =>
      ipcRenderer.invoke('knowmate:conversation:setAudience', input),
    rename: (input: ConversationRenameInput) =>
      ipcRenderer.invoke('knowmate:conversation:rename', input),
    remove: (input: ConversationRemoveInput) =>
      ipcRenderer.invoke('knowmate:conversation:remove', input),
    listMessages: (input: ConversationListMessagesInput) =>
      ipcRenderer.invoke('knowmate:conversation:listMessages', input)
  },

  document: {
    import: (input: DocumentImportDialogInput) =>
      ipcRenderer.invoke('knowmate:document:import', input),
    resolveDuplicate: (input: DocumentImportConfirmDuplicateInput) =>
      ipcRenderer.invoke('knowmate:document:resolveDuplicate', input),
    list: () => ipcRenderer.invoke('knowmate:document:list'),
    remove: (input: DocumentRemoveInput) => ipcRenderer.invoke('knowmate:document:remove', input),
    cancelParse: (input: DocumentCancelParseInput) =>
      ipcRenderer.invoke('knowmate:document:cancelParse', input),
    reparse: (input: DocumentReparseInput) => ipcRenderer.invoke('knowmate:document:reparse', input)
  },

  chapter: {
    list: (input: ChapterListInput) => ipcRenderer.invoke('knowmate:chapter:list', input)
  },

  parse: {
    subscribe: (handler: (event: ParseProgressEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: ParseProgressEvent): void => {
        handler(payload)
      }
      ipcRenderer.on('knowmate:parse:progress', listener)
      return () => {
        ipcRenderer.removeListener('knowmate:parse:progress', listener)
      }
    }
  },

  retrieval: {
    search: (input: RetrievalSearchInput) => ipcRenderer.invoke('knowmate:retrieval:search', input),
    integrityCheck: () => ipcRenderer.invoke('knowmate:retrieval:integrityCheck')
  },

  app: {
    getLastConversation: () => ipcRenderer.invoke('knowmate:app:getLastConversation'),
    getDefaultAudience: () => ipcRenderer.invoke('knowmate:app:getDefaultAudience'),
    setDefaultAudience: (input: SetDefaultAudienceInput) =>
      ipcRenderer.invoke('knowmate:app:setDefaultAudience', input)
  },

  settings: {
    get: () => ipcRenderer.invoke('knowmate:settings:get'),
    save: (input: SettingsSaveInput) => ipcRenderer.invoke('knowmate:settings:save', input),
    test: () => ipcRenderer.invoke('knowmate:settings:test'),
    deleteKey: () => ipcRenderer.invoke('knowmate:settings:deleteKey'),
    wipeAll: () => ipcRenderer.invoke('knowmate:settings:wipeAll')
  },

  learning: {
    ask: (input: LearningAskInput) => ipcRenderer.invoke('knowmate:learning:ask', input),
    cancel: (input: LearningCancelInput) => ipcRenderer.invoke('knowmate:learning:cancel', input),
    subscribe: (handler: (event: LearningProgressEvent) => void): (() => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: LearningProgressEvent
      ): void => {
        handler(payload)
      }
      ipcRenderer.on('knowmate:learning:progress', listener)
      return () => {
        ipcRenderer.removeListener('knowmate:learning:progress', listener)
      }
    }
  },

  citation: {
    get: (input: CitationGetInput) => ipcRenderer.invoke('knowmate:citation:get', input)
  },

  needReview: {
    list: (input?: NeedReviewListInput) => ipcRenderer.invoke('knowmate:needReview:list', input),
    remove: (input: NeedReviewRemoveInput) =>
      ipcRenderer.invoke('knowmate:needReview:remove', input),
    startReview: (input: NeedReviewStartReviewInput) =>
      ipcRenderer.invoke('knowmate:needReview:startReview', input)
  },

  practice: {
    generate: (input: PracticeGenerateInput) =>
      ipcRenderer.invoke('knowmate:practice:generate', input),
    get: (input: PracticeGetInput) => ipcRenderer.invoke('knowmate:practice:get', input),
    list: (input?: PracticeListInput) => ipcRenderer.invoke('knowmate:practice:list', input),
    submitAnswer: (input: PracticeSubmitAnswerInput) =>
      ipcRenderer.invoke('knowmate:practice:submitAnswer', input),
    abandon: (input: PracticeAbandonInput) =>
      ipcRenderer.invoke('knowmate:practice:abandon', input)
  },

  shell: {
    openExternal: (input: OpenExternalInput) =>
      ipcRenderer.invoke('knowmate:shell:openExternal', input)
  }
}

if (!process.contextIsolated) {
  throw new Error('KnowMate requires contextIsolation=true')
}

contextBridge.exposeInMainWorld('knowmate', knowmate)
