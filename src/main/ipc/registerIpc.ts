import { ipcMain } from 'electron'
import type {
  ChapterListInput,
  ConversationCreateInput,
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
  RetrievalSearchInput,
  SetDefaultAudienceInput
} from '../../shared/ipc'
import { registerLearningIpc } from './learningIpc'
import { registerNeedReviewIpc } from './needReviewIpc'
import { registerPracticeIpc } from './practiceIpc'
import { registerSettingsIpc } from './settingsIpc'
import { registerShellIpc } from './shellIpc'
import { checkFtsIntegrity } from '../services/indexService'
import { searchRetrieval } from '../services/retrievalService'
import { getDefaultAudience, isAudience, setDefaultAudience } from '../services/appSettingsService'
import {
  createConversation,
  listConversations,
  openConversation,
  removeConversation,
  renameConversation,
  resolveLastConversationId,
  searchConversations,
  setConversationAudience,
  setConversationScope
} from '../services/conversationService'
import {
  cancelDocumentParse,
  importDocuments,
  listChapters,
  listDocuments,
  removeDocument,
  reparseDocumentById,
  resolveDuplicate
} from '../services/documentService'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

function fail(code: string, message: string): IpcResult<never> {
  return { ok: false, code, message }
}

function fromError(err: unknown, fallbackCode = 'E_INTERNAL'): IpcResult<never> {
  const e = err as { code?: string; message?: string }
  return fail(e.code ?? fallbackCode, e.message ?? '未知错误')
}

export function registerIpc(): void {
  ipcMain.handle('knowmate:ping', (): IpcResult<{ pong: true }> => ok({ pong: true }))
  registerSettingsIpc()
  registerLearningIpc()
  registerNeedReviewIpc()
  registerPracticeIpc()
  registerShellIpc()

  ipcMain.handle(
    'knowmate:conversation:create',
    (
      _e,
      input: ConversationCreateInput = {}
    ): IpcResult<{ conversation: import('../../shared/ipc').ConversationDto }> => {
      try {
        return ok({ conversation: createConversation(input ?? {}) })
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle('knowmate:conversation:list', () => {
    try {
      return ok({ conversations: listConversations() })
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  })

  ipcMain.handle('knowmate:conversation:search', (_e, input: ConversationSearchInput) => {
    try {
      if (!input || typeof input.query !== 'string') {
        return fail('E_VALIDATION', 'query 必填')
      }
      return ok({ conversations: searchConversations(input.query) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:conversation:open', (_e, input: ConversationOpenInput) => {
    try {
      if (!input?.id || typeof input.id !== 'string') {
        return fail('E_VALIDATION', 'id 必填')
      }
      return ok({ conversation: openConversation(input.id) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:conversation:setScope', (_e, input: ConversationSetScopeInput) => {
    try {
      if (!input?.conversationId || !input.scope) {
        return fail('E_VALIDATION', 'conversationId 与 scope 必填')
      }
      return ok({ conversation: setConversationScope(input) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:conversation:setAudience', (_e, input: ConversationSetAudienceInput) => {
    try {
      if (!input?.conversationId) {
        return fail('E_VALIDATION', 'conversationId 必填')
      }
      if (input.audience !== null && !isAudience(input.audience)) {
        return fail('E_VALIDATION', 'audience 无效')
      }
      return ok({ conversation: setConversationAudience(input) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:conversation:rename', (_e, input: ConversationRenameInput) => {
    try {
      if (!input?.conversationId || typeof input.title !== 'string') {
        return fail('E_VALIDATION', 'conversationId 与 title 必填')
      }
      return ok({ conversation: renameConversation(input) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:conversation:remove', (_e, input: ConversationRemoveInput) => {
    try {
      if (!input?.conversationId) {
        return fail('E_VALIDATION', 'conversationId 必填')
      }
      return ok(removeConversation(input))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:document:list', () => {
    try {
      return ok({ documents: listDocuments() })
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  })

  ipcMain.handle('knowmate:document:import', async (_e, input: DocumentImportDialogInput = {}) => {
    try {
      return ok(await importDocuments(input ?? {}))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle(
    'knowmate:document:resolveDuplicate',
    async (_e, input: DocumentImportConfirmDuplicateInput) => {
      try {
        return ok(await resolveDuplicate(input))
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle('knowmate:document:remove', (_e, input: DocumentRemoveInput) => {
    try {
      if (!input?.documentId) {
        return fail('E_VALIDATION', 'documentId 必填')
      }
      return ok(removeDocument(input))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:document:cancelParse', (_e, input: DocumentCancelParseInput) => {
    try {
      if (!input?.documentId) {
        return fail('E_VALIDATION', 'documentId 必填')
      }
      return ok(cancelDocumentParse(input.documentId))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:document:reparse', (_e, input: DocumentReparseInput) => {
    try {
      if (!input?.documentId) {
        return fail('E_VALIDATION', 'documentId 必填')
      }
      return ok(reparseDocumentById(input.documentId))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:chapter:list', (_e, input: ChapterListInput) => {
    try {
      if (!input?.documentId || typeof input.documentId !== 'string') {
        return fail('E_VALIDATION', 'documentId 必填')
      }
      return ok({ chapters: listChapters(input.documentId) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:retrieval:search', (_e, input: RetrievalSearchInput) => {
    try {
      if (!input || typeof input.query !== 'string') {
        return fail('E_VALIDATION', 'query 必填')
      }
      return ok(searchRetrieval(input))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:retrieval:integrityCheck', () => {
    try {
      return ok(checkFtsIntegrity())
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  })

  ipcMain.handle('knowmate:app:getLastConversation', () => {
    try {
      return ok({ conversationId: resolveLastConversationId() })
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  })

  ipcMain.handle('knowmate:app:getDefaultAudience', () => {
    try {
      return ok({ audience: getDefaultAudience() })
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  })

  ipcMain.handle('knowmate:app:setDefaultAudience', (_e, input: SetDefaultAudienceInput) => {
    try {
      if (!input || !isAudience(input.audience)) {
        return fail('E_VALIDATION', 'audience 无效')
      }
      return ok({ audience: setDefaultAudience(input.audience) })
    } catch (err) {
      return fromError(err)
    }
  })
}
