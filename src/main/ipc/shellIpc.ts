import { ipcMain } from 'electron'
import type { IpcResult, OpenExternalInput } from '../../shared/ipc'
import { openExternalUrl } from '../services/shellService'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

function fromError(err: unknown): IpcResult<never> {
  const e = err as { code?: string; message?: string }
  return { ok: false, code: e.code ?? 'E_INTERNAL', message: e.message ?? '未知错误' }
}

export function registerShellIpc(): void {
  ipcMain.handle(
    'knowmate:shell:openExternal',
    async (_e, input: OpenExternalInput): Promise<IpcResult<{ opened: true }>> => {
      try {
        return ok(await openExternalUrl(input?.url))
      } catch (err) {
        return fromError(err)
      }
    }
  )
}
