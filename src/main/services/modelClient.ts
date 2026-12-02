import { net } from 'electron'
import { getModelCredentials } from './settingsService'

/** 实现假设（待验证）：OpenAI 兼容 Chat Completions；超时约 15 秒；max_tokens 取极小值 */
export const TEST_TIMEOUT_MS = 15_000
export const TEST_MAX_TOKENS = 1
/** 学习流式请求超时（待验证） */
/** 默认 60s；门禁可通过 KM_LEARNING_TIMEOUT_MS（≥1000）缩短，不改变产品校验语义 */
export function learningTimeoutMs(): number {
  const n = Number(process.env.KM_LEARNING_TIMEOUT_MS)
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 60_000
}

export const LEARNING_TIMEOUT_MS = 60_000
const MAX_RESPONSE_BYTES = 1024 * 1024
const MAX_STREAM_BYTES = 2 * 1024 * 1024

/** 门禁用：记录学习/测试外发 origin（不含密钥） */
const outboundOriginsForCheck: string[] = []

export function clearOutboundOriginsForCheck(): void {
  outboundOriginsForCheck.length = 0
}

export function getOutboundOriginsForCheck(): string[] {
  return [...outboundOriginsForCheck]
}

function noteOutbound(url: URL): void {
  outboundOriginsForCheck.push(url.origin)
}

export type TestFailureCategory = 'network' | 'auth' | 'unavailable' | 'timeout' | 'invalid'

/** 错误标识均来自 PRD 第 13 章 */
const FAILURE: Record<TestFailureCategory, { code: string; message: string }> = {
  network: { code: 'E_NETWORK', message: '地址无法连接：请检查服务地址和网络' },
  auth: { code: 'E_MODEL_UNAVAILABLE', message: '认证失败：服务拒绝了该密钥，请检查或更换密钥' },
  unavailable: {
    code: 'E_MODEL_UNAVAILABLE',
    message: '服务返回异常：请检查服务地址和模型名'
  },
  timeout: {
    code: 'E_MODEL_TIMEOUT',
    message: `连接超时：服务在 ${TEST_TIMEOUT_MS / 1000} 秒内没有响应`
  },
  invalid: {
    code: 'E_OUTPUT_INVALID',
    message: '返回无法识别：请确认地址指向兼容 Chat Completions 的接口'
  }
}

export const NOT_CONFIGURED = {
  code: 'E_MODEL_NOT_CONFIGURED',
  message: '尚未配置模型：请先保存服务地址、模型名和密钥'
}

function fail(category: TestFailureCategory, extra = ''): Error {
  const f = FAILURE[category]
  return Object.assign(new Error(`${f.message}${extra}`), { code: f.code, category })
}

/** 日志脱敏：去掉授权头样式、常见 sk- 形态与已知密钥原文 */
export function redact(text: string, secrets: string[] = []): string {
  let out = text
  for (const s of secrets) {
    if (s) out = out.split(s).join('[REDACTED]')
  }
  return out
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/([?&](?:api[_-]?key|key|token|access_token)=)[^&\s]*/gi, '$1[REDACTED]')
}

/** 拼 /chat/completions；保留 endpoint 自带 query（如 api-version），但日志只用 safeTarget */
export function buildChatCompletionsUrl(endpoint: string): URL {
  const url = new URL(endpoint)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`
  url.hash = ''
  return url
}

/** 日志用目标：只有 origin + path，不含查询串与凭据 */
export function safeTarget(url: URL): string {
  return `${url.origin}${url.pathname}`
}

function hasChoices(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return false
  const first = choices[0] as { message?: unknown; text?: unknown } | null
  return Boolean(first && (typeof first.message === 'object' || typeof first.text === 'string'))
}

async function readLimited(res: Response): Promise<string | null> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * 测试连接：成功只返回 { okConnection: true }，不返回模型文本。
 * 响应体不进入任何错误信息或日志（含服务端回显的密钥）。
 */
export async function testModelConnection(): Promise<{ okConnection: true }> {
  const creds = await getModelCredentials()
  if (!creds) throw Object.assign(new Error(NOT_CONFIGURED.message), { code: NOT_CONFIGURED.code })

  const url = buildChatCompletionsUrl(creds.endpoint)
  noteOutbound(url)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, TEST_TIMEOUT_MS)

  const secrets = [creds.apiKey]
  try {
    let res: Response
    try {
      res = await net.fetch(url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`
        },
        body: JSON.stringify({
          model: creds.modelName,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: TEST_MAX_TOKENS,
          stream: false
        }),
        redirect: 'error',
        signal: controller.signal
      })
    } catch (err) {
      const category: TestFailureCategory = timedOut ? 'timeout' : 'network'
      console.warn(
        '[settings.test] request failed:',
        category,
        redact(err instanceof Error ? err.message : String(err), secrets),
        safeTarget(url)
      )
      throw fail(category)
    }

    if (res.status === 401 || res.status === 403) {
      console.warn('[settings.test] http', res.status, safeTarget(url))
      throw fail('auth')
    }
    if (!res.ok) {
      console.warn('[settings.test] http', res.status, safeTarget(url))
      throw fail('unavailable', `（HTTP ${res.status}）`)
    }

    let text: string | null
    try {
      text = await readLimited(res)
    } catch {
      throw fail(timedOut ? 'timeout' : 'network')
    }
    let parsed: unknown = null
    try {
      parsed = text === null ? null : JSON.parse(text)
    } catch {
      parsed = null
    }
    if (!hasChoices(parsed)) {
      console.warn('[settings.test] unrecognized response', safeTarget(url))
      throw fail('invalid')
    }
    return { okConnection: true }
  } finally {
    clearTimeout(timer)
  }
}

export interface ChatMessageParam {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface StreamChatInput {
  messages: ChatMessageParam[]
  /** 外部 AbortSignal（取消生成） */
  signal?: AbortSignal
  onDelta?: (text: string) => void
  timeoutMs?: number
  maxTokens?: number
}

/**
 * 学习用 Chat Completions：优先 stream:true（SSE）；若响应非 SSE 则整包当作一次完成。
 * 成功返回完整助手文本；失败抛带 code 的 Error（与 test 同类脱敏日志）。
 */
export async function streamChatCompletion(input: StreamChatInput): Promise<string> {
  const creds = await getModelCredentials()
  if (!creds) throw Object.assign(new Error(NOT_CONFIGURED.message), { code: NOT_CONFIGURED.code })

  const url = buildChatCompletionsUrl(creds.endpoint)
  noteOutbound(url)
  const timeoutMs = input.timeoutMs ?? learningTimeoutMs()
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const onAbort = (): void => controller.abort()
  if (input.signal) {
    if (input.signal.aborted) controller.abort()
    else input.signal.addEventListener('abort', onAbort, { once: true })
  }

  const secrets = [creds.apiKey]
  try {
    let res: Response
    try {
      res = await net.fetch(url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`,
          Accept: 'text/event-stream'
        },
        body: JSON.stringify({
          model: creds.modelName,
          messages: input.messages,
          stream: true,
          ...(typeof input.maxTokens === 'number' ? { max_tokens: input.maxTokens } : {})
        }),
        redirect: 'error',
        signal: controller.signal
      })
    } catch (err) {
      if (input.signal?.aborted) {
        throw Object.assign(new Error('已取消'), { code: 'E_CANCELLED' })
      }
      const category: TestFailureCategory = timedOut ? 'timeout' : 'network'
      console.warn(
        '[learning.chat] request failed:',
        category,
        redact(err instanceof Error ? err.message : String(err), secrets),
        safeTarget(url)
      )
      throw fail(category)
    }

    if (res.status === 401 || res.status === 403) {
      console.warn('[learning.chat] http', res.status, safeTarget(url))
      throw fail('auth')
    }
    if (!res.ok) {
      console.warn('[learning.chat] http', res.status, safeTarget(url))
      throw fail('unavailable', `（HTTP ${res.status}）`)
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    const isEventStream = contentType.includes('text/event-stream')

    if (!isEventStream) {
      const text = await readLimited(res)
      if (text === null) throw fail('invalid')
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw fail('invalid')
      }
      const content = extractNonStreamContent(parsed)
      if (!content) throw fail('invalid')
      input.onDelta?.(content)
      console.info(
        '[learning.chat] non-stream fallback',
        safeTarget(url),
        `chars=${content.length}`
      )
      return content
    }

    const assembled = await readSseContent(res, {
      onDelta: input.onDelta,
      signal: controller.signal,
      secrets
    })
    if (!assembled.trim()) throw fail('invalid')
    console.info('[learning.chat] stream done', safeTarget(url), `chars=${assembled.length}`)
    return assembled
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener('abort', onAbort)
  }
}

function extractNonStreamContent(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const choices = (body as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return null
  const first = choices[0] as {
    message?: { content?: unknown }
    text?: unknown
  }
  if (typeof first?.message?.content === 'string') return first.message.content
  if (typeof first?.text === 'string') return first.text
  return null
}

async function readSseContent(
  res: Response,
  opts: {
    onDelta?: (text: string) => void
    signal?: AbortSignal
    secrets: string[]
  }
): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) throw fail('invalid')
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let total = 0
  let assembled = ''

  try {
    for (;;) {
      if (opts.signal?.aborted) {
        await reader.cancel()
        throw Object.assign(new Error('已取消'), { code: 'E_CANCELLED' })
      }
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_STREAM_BYTES) {
        await reader.cancel()
        throw fail('invalid')
      }
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split(/\r?\n/)
      buffer = parts.pop() ?? ''
      for (const line of parts) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const data = trimmed.slice(5).trim()
        if (data === '[DONE]') continue
        try {
          const json = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string }; text?: string }>
          }
          const piece =
            json.choices?.[0]?.delta?.content ??
            (typeof json.choices?.[0]?.text === 'string' ? json.choices[0].text : '')
          if (piece) {
            assembled += piece
            opts.onDelta?.(piece)
          }
        } catch {
          // 忽略无法解析的 SSE 行；脱敏后不记正文
          console.warn(
            '[learning.chat] skip bad sse line',
            redact(trimmed.slice(0, 80), opts.secrets)
          )
        }
      }
    }
  } catch (err) {
    if ((err as { code?: string }).code === 'E_CANCELLED') throw err
    if (opts.signal?.aborted) {
      throw Object.assign(new Error('已取消'), { code: 'E_CANCELLED' })
    }
    throw err
  }

  return assembled
}
