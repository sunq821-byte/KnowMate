import { ipcMain } from 'electron'
import type {
  IpcResult,
  PracticeAbandonInput,
  PracticeGenerateInput,
  PracticeGetInput,
  PracticeListInput,
  PracticeSubmitAnswerInput,
  PracticeSubmitResult,
  PracticeSetDto
} from '../../shared/ipc'
import {
  abandonPractice,
  generatePractice,
  getPractice,
  listPractice,
  submitPracticeAnswer
} from '../services/practiceService'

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

export function registerPracticeIpc(): void {
  ipcMain.handle(
    'knowmate:practice:generate',
    async (_e, input: PracticeGenerateInput): Promise<IpcResult<{ set: PracticeSetDto }>> => {
      try {
        return ok({ set: await generatePractice(input) })
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle(
    'knowmate:practice:get',
    (_e, input: PracticeGetInput): IpcResult<{ set: PracticeSetDto }> => {
      try {
        return ok({ set: getPractice(input) })
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle(
    'knowmate:practice:list',
    (_e, input?: PracticeListInput): IpcResult<{ sets: PracticeSetDto[] }> => {
      try {
        return ok({ sets: listPractice(input) })
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle(
    'knowmate:practice:submitAnswer',
    async (
      _e,
      input: PracticeSubmitAnswerInput
    ): Promise<IpcResult<PracticeSubmitResult>> => {
      try {
        return ok(await submitPracticeAnswer(input))
      } catch (err) {
        return fromError(err)
      }
    }
  )

  ipcMain.handle(
    'knowmate:practice:abandon',
    (_e, input: PracticeAbandonInput): IpcResult<{ set: PracticeSetDto }> => {
      try {
        return ok({ set: abandonPractice(input) })
      } catch (err) {
        return fromError(err)
      }
    }
  )
}
