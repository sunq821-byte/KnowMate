import { app } from 'electron'
import { existsSync, rmSync } from 'fs'
import { join } from 'path'
import type { SettingsPublicDto, SettingsSaveInput } from '../../shared/ipc'
import { closeDatabase, getDb, getDbPath, openDatabase } from '../db/connection'
import { nowIso } from '../db/ids'
import { clearSetting, getDefaultAudience, getSetting, setSetting } from './appSettingsService'
import { cancelAllLearningRequests } from './learningOrchestrator'
import { haltParsePipelineForWipe, startParseService } from './parsePipeline'
import { getSecretCipher } from './secretStore'

export const WIPE_FAILED_MESSAGE = '删除全部数据未完成，可能仍有残留，请重试'

const K_ENDPOINT = 'model_endpoint'
const K_MODEL = 'model_name'
const K_CIPHERTEXT = 'key_ciphertext'
const K_DISCLOSURE = 'data_disclosure_accepted'
const K_UPDATED_AT = 'model_settings_updated_at'

const MAX_ENDPOINT = 2048
const MAX_MODEL = 200
const MAX_KEY = 4096

export const KEY_NOT_SAVED_SAFELY = '密钥未能安全保存，本次配置未保存'

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function validation(message: string): Error {
  return coded('E_VALIDATION', message)
}

/**
 * 只接受 http / https；拒绝 URL 内嵌账号密码（那同样是密钥）。
 * 返回用户填写的文本（trim 后），不改写。
 */
export function validateEndpoint(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw validation('服务地址不能为空')
  const text = raw.trim()
  if (text.length > MAX_ENDPOINT) throw validation('服务地址过长')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw validation('服务地址格式无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw validation('服务地址只支持 http 或 https')
  }
  if (!url.hostname) throw validation('服务地址格式无效')
  if (url.username || url.password) throw validation('服务地址不能包含账号或密码')
  return text
}

function validateModelName(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw validation('模型名不能为空')
  const text = raw.trim()
  if (text.length > MAX_MODEL) throw validation('模型名过长')
  return text
}

/** 请求头只接受可见 ASCII；同时挡掉换行（头注入） */
function validateApiKey(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw validation('密钥不能为空')
  const text = raw.trim()
  if (text.length > MAX_KEY) throw validation('密钥过长')
  if (!/^[\x21-\x7e]+$/.test(text)) throw validation('密钥包含无效字符')
  return text
}

function hasStoredKey(): boolean {
  return Boolean(getSetting(K_CIPHERTEXT))
}

export function getSettingsPublic(): SettingsPublicDto {
  return {
    endpoint: getSetting(K_ENDPOINT) || null,
    modelName: getSetting(K_MODEL) || null,
    hasKey: hasStoredKey(),
    dataDisclosureAccepted: getSetting(K_DISCLOSURE) === '1',
    defaultAudience: getDefaultAudience(),
    updatedAt: getSetting(K_UPDATED_AT) || null
  }
}

/** 加密失败 / 不可用 / 结果异常一律视为保存失败，不得宣称成功 */
async function encryptKey(apiKey: string): Promise<string> {
  const cipher = getSecretCipher()
  let available: boolean
  try {
    available = await cipher.isAvailable()
  } catch {
    available = false
  }
  if (!available) throw coded('E_SAVE_FAILED', KEY_NOT_SAVED_SAFELY)

  let encrypted: Buffer
  try {
    encrypted = await cipher.encrypt(apiKey)
  } catch {
    throw coded('E_SAVE_FAILED', KEY_NOT_SAVED_SAFELY)
  }
  // 防御：后端退化成明文时拒绝落盘
  if (!encrypted || encrypted.length === 0 || encrypted.includes(Buffer.from(apiKey, 'utf8'))) {
    throw coded('E_SAVE_FAILED', KEY_NOT_SAVED_SAFELY)
  }
  return encrypted.toString('base64')
}

export async function saveSettings(input: SettingsSaveInput): Promise<SettingsPublicDto> {
  if (!input || typeof input !== 'object') throw validation('参数无效')
  if (input.dataDisclosureAccepted !== true) throw validation('请先确认数据送出说明')
  const endpoint = validateEndpoint(input.endpoint)
  const modelName = validateModelName(input.modelName)

  let ciphertextB64: string | null = null
  if (input.apiKey !== undefined) {
    ciphertextB64 = await encryptKey(validateApiKey(input.apiKey))
  } else if (!hasStoredKey()) {
    throw validation('密钥不能为空')
  }

  const db = getDb()
  const ts = nowIso()
  db.transaction(() => {
    setSetting(K_ENDPOINT, endpoint)
    setSetting(K_MODEL, modelName)
    setSetting(K_DISCLOSURE, '1')
    if (ciphertextB64 !== null) setSetting(K_CIPHERTEXT, ciphertextB64)
    setSetting(K_UPDATED_AT, ts)
  })()

  return getSettingsPublic()
}

/** 只清密文；endpoint / modelName / 知识库 / 对话保留 */
export function deleteModelKey(): { deleted: true } {
  const db = getDb()
  db.transaction(() => {
    clearSetting(K_CIPHERTEXT)
    setSetting(K_UPDATED_AT, nowIso())
  })()
  return { deleted: true }
}

export interface ModelCredentials {
  endpoint: string
  modelName: string
  apiKey: string
}

/**
 * 仅 Main 内部使用（测试连接、后续学习请求）；不挂 IPC。
 * 未配置完整返回 null；已存密文无法解开时抛 E_MODEL_NOT_CONFIGURED。
 */
export async function getModelCredentials(): Promise<ModelCredentials | null> {
  const endpoint = getSetting(K_ENDPOINT)
  const modelName = getSetting(K_MODEL)
  const stored = getSetting(K_CIPHERTEXT)
  if (!endpoint || !modelName || !stored || getSetting(K_DISCLOSURE) !== '1') return null

  const cipher = getSecretCipher()
  let plain: string
  let shouldReEncrypt: boolean
  try {
    const out = await cipher.decrypt(Buffer.from(stored, 'base64'))
    plain = out.plain
    shouldReEncrypt = out.shouldReEncrypt
  } catch {
    throw coded('E_MODEL_NOT_CONFIGURED', '已保存的密钥无法读取，请重新输入密钥')
  }
  if (!plain) throw coded('E_MODEL_NOT_CONFIGURED', '已保存的密钥无法读取，请重新输入密钥')

  if (shouldReEncrypt) {
    // 系统密钥已轮换：尽力用新密钥重新加密；失败不影响本次使用
    try {
      setSetting(K_CIPHERTEXT, await encryptKey(plain))
    } catch {
      /* ignore */
    }
  }
  return { endpoint, modelName, apiKey: plain }
}

function removePathQuiet(path: string): void {
  if (!existsSync(path)) return
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

/**
 * FR-SET-003：删除全部本地数据。无 confirm 入参（二次确认仅 UI）。
 * 成功仅当空库可重新打开；失败抛 E_DELETE_FAILED，不得伪造成功。
 */
export async function wipeAllLocalData(): Promise<{ wiped: true }> {
  try {
    cancelAllLearningRequests()
    try {
      await haltParsePipelineForWipe()
    } catch {
      /* 解析停不干净仍继续删盘 */
    }

    try {
      closeDatabase()
    } catch {
      /* 已关闭或损坏 */
    }

    const userData = app.getPath('userData')
    const dbPath = getDbPath()
    const filesDir = join(userData, 'files')

    try {
      removePathQuiet(dbPath)
      removePathQuiet(`${dbPath}-wal`)
      removePathQuiet(`${dbPath}-shm`)
      removePathQuiet(filesDir)
    } catch {
      throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
    }

    if (existsSync(dbPath) || existsSync(filesDir)) {
      throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
    }

    try {
      openDatabase()
      startParseService()
    } catch {
      throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
    }

    // 产品默认人群由 migrate 种子写入；模型配置键不存在 → hasKey=false
    const pub = getSettingsPublic()
    if (pub.hasKey || pub.endpoint || pub.modelName || pub.dataDisclosureAccepted) {
      throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
    }
    if (pub.defaultAudience !== 'self') {
      throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
    }

    return { wiped: true }
  } catch (err) {
    const e = err as { code?: string }
    if (e?.code === 'E_DELETE_FAILED') throw err
    throw coded('E_DELETE_FAILED', WIPE_FAILED_MESSAGE)
  }
}
