import { shell } from 'electron'
import { isAllowedHttpUrl } from '../ai/parseModelOutput'

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** 校验后返回规范化 URL；非法则 E_VALIDATION */
export function assertAllowedExternalUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw coded('E_VALIDATION', '链接无效')
  }
  const url = raw.trim()
  if (!isAllowedHttpUrl(url)) {
    throw coded('E_VALIDATION', '仅允许用默认浏览器打开 http 或 https 链接')
  }
  return new URL(url).toString()
}

/** Main 侧打开外链；Renderer 禁止直接 shell */
export async function openExternalUrl(raw: unknown): Promise<{ opened: true }> {
  const url = assertAllowedExternalUrl(raw)
  await shell.openExternal(url)
  return { opened: true }
}
