import { ipcMain } from 'electron'
import type {
  CitationGetInput,
  ConversationListMessagesInput,
  IpcResult,
  LearningAskInput,
  LearningCancelInput
} from '../../shared/ipc'
import { askDirect, cancelLearning } from '../services/learningOrchestrator'
import { getCitationsForMessage, listMessages } from '../services/messageService'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

function fail(code: string, message: string): IpcResult<never> {
  return { ok: false, code, message }
}

function fromError(err: unknown): IpcResult<never> {
  const e = err as { code?: string; message?: string }
  const code = e.code
  if (
    typeof code === 'string' &&
    code.startsWith('E_') &&
    typeof e.message === 'string' &&
    e.message.trim()
  ) {
    return fail(code, e.message)
  }
  return fail('E_INTERNAL', '操作失败，请重试')
}

export function registerLearningIpc(): void {
  ipcMain.handle('knowmate:learning:ask', (_e, input: LearningAskInput) => {
    try {
      return ok(askDirect(input))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:learning:cancel', (_e, input: LearningCancelInput) => {
    try {
      if (!input?.requestId) return fail('E_VALIDATION', 'requestId 必填')
      return ok(cancelLearning(input.requestId))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle(
    'knowmate:conversation:listMessages',
    (_e, input: ConversationListMessagesInput) => {
      try {
        return ok({ messages: listMessages(input) })
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle('knowmate:citation:get', (_e, input: CitationGetInput) => {
    try {
      if (!input?.messageId) return fail('E_VALIDATION', 'messageId 必填')
      return ok({ citations: getCitationsForMessage(input.messageId) })
    } catch (err) {
      return fromError(err)
    }
  })
}
