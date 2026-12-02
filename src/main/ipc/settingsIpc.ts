import { ipcMain } from 'electron'
import type { IpcResult, SettingsPublicDto, SettingsSaveInput } from '../../shared/ipc'
import { testModelConnection } from '../services/modelClient'
import {
  deleteModelKey,
  getSettingsPublic,
  saveSettings,
  wipeAllLocalData
} from '../services/settingsService'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}

/**
 * 只透传带 code 的受控错误（message 由 Main 手写，不含入参）；
 * 其余异常一律换成通用文案，避免把底层错误（可能带 URL / 头）交给 Renderer。
 */
function fromError(err: unknown, fallbackCode = 'E_INTERNAL'): IpcResult<never> {
  const e = err as { code?: string; message?: string }
  if (e && typeof e.code === 'string' && e.code.startsWith('E_') && typeof e.message === 'string') {
    return { ok: false, code: e.code, message: e.message }
  }
  return { ok: false, code: fallbackCode, message: '操作失败，请重试' }
}

/** 供 registerIpc 与开发期自检共用；自检直接调用这些函数以核对 IPC 返回形状 */
export const settingsHandlers = {
  get(): IpcResult<SettingsPublicDto> {
    try {
      return ok(getSettingsPublic())
    } catch (err) {
      return fromError(err, 'E_DB_ERROR')
    }
  },
  async save(input: SettingsSaveInput): Promise<IpcResult<SettingsPublicDto>> {
    try {
      return ok(await saveSettings(input))
    } catch (err) {
      return fromError(err, 'E_SAVE_FAILED')
    }
  },
  async test(): Promise<IpcResult<{ okConnection: true }>> {
    try {
      return ok(await testModelConnection())
    } catch (err) {
      return fromError(err, 'E_MODEL_UNAVAILABLE')
    }
  },
  deleteKey(): IpcResult<{ deleted: true }> {
    try {
      return ok(deleteModelKey())
    } catch (err) {
      return fromError(err, 'E_DELETE_FAILED')
    }
  },
  async wipeAll(): Promise<IpcResult<{ wiped: true }>> {
    try {
      return ok(await wipeAllLocalData())
    } catch (err) {
      return fromError(err, 'E_DELETE_FAILED')
    }
  }
}

export function registerSettingsIpc(): void {
  ipcMain.handle('knowmate:settings:get', () => settingsHandlers.get())
  ipcMain.handle('knowmate:settings:save', (_e, input: SettingsSaveInput) =>
    settingsHandlers.save(input)
  )
  ipcMain.handle('knowmate:settings:test', () => settingsHandlers.test())
  ipcMain.handle('knowmate:settings:deleteKey', () => settingsHandlers.deleteKey())
  ipcMain.handle('knowmate:settings:wipeAll', () => settingsHandlers.wipeAll())
}
