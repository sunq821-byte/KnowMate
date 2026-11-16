import { contextBridge, ipcRenderer } from 'electron'
import type { IpcResult, KnowmateApi } from '../shared/ipc'

const knowmate: KnowmateApi = {
  ping: (): Promise<IpcResult<{ pong: true }>> => ipcRenderer.invoke('knowmate:ping')
}

if (!process.contextIsolated) {
  throw new Error('KnowMate requires contextIsolation=true')
}

contextBridge.exposeInMainWorld('knowmate', knowmate)
