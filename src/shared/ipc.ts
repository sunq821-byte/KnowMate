/** 阶段 1 切片 1：最小 IPC 占位。完整契约见 docs/IPC_API.md */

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

export interface KnowmateApi {
  ping: () => Promise<IpcResult<{ pong: true }>>
}
