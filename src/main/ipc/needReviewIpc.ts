import { ipcMain } from 'electron'
import type {
  IpcResult,
  NeedReviewListInput,
  NeedReviewRemoveInput,
  NeedReviewStartReviewInput
} from '../../shared/ipc'
import { listNeedReview, removeNeedReview } from '../services/needReviewService'
import { startNeedReview } from '../services/startReview'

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

export function registerNeedReviewIpc(): void {
  ipcMain.handle('knowmate:needReview:list', (_e, input?: NeedReviewListInput) => {
    try {
      return ok({ items: listNeedReview(input) })
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:needReview:remove', (_e, input: NeedReviewRemoveInput) => {
    try {
      if (!input?.id) return fail('E_VALIDATION', 'id 必填')
      return ok(removeNeedReview(input.id))
    } catch (err) {
      return fromError(err)
    }
  })

  ipcMain.handle('knowmate:needReview:startReview', (_e, input: NeedReviewStartReviewInput) => {
    try {
      return ok(startNeedReview(input))
    } catch (err) {
      return fromError(err)
    }
  })
}
