import { app, safeStorage } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createServer } from 'net'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import type { IpcResult, SettingsSaveInput } from '../../shared/ipc'
import { isModelConfigured } from '../../shared/modelConfig'
import { closeDatabase, getDb, openDatabase } from '../db/connection'
import { settingsHandlers } from '../ipc/settingsIpc'
import { createConversation, listConversations } from '../services/conversationService'
import { importFilePath, listDocuments } from '../services/documentService'
import { getModelCredentials } from '../services/settingsService'
import { testModelConnection } from '../services/modelClient'
import { setSecretCipherForCheck } from '../services/secretStore'

/** 可识别的测试密钥（TC-SEC-02）。只用于本地假服务，不是真实密钥 */
export const TEST_KEY = 'sk-TEST-LEAK-CHECK-0000'
const URL_SECRET = 'URLSECRET-4242'
const CHILD_RESULT = 'GATE_CHILD_RESULT'

type Result = 'PASS' | 'FAIL'
interface Row {
  id: string
  result: Result
  note: string
}
const rows: Row[] = []

function push(id: string, ok: boolean, note: string): void {
  rows.push({ id, result: ok ? 'PASS' : 'FAIL', note })
  console.log(ok ? 'PASS' : 'FAIL', id, note)
}

async function check(
  id: string,
  fn: () => Promise<[boolean, string]> | [boolean, string]
): Promise<void> {
  try {
    const [ok, note] = await fn()
    push(id, ok, note)
  } catch (err) {
    push(id, false, `exception: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// ---------- 控制台捕获（TC-SEC-02 要求检查控制台输出） ----------
const captured: string[] = []
const originals: Partial<
  Record<'log' | 'info' | 'warn' | 'error' | 'debug', (...a: unknown[]) => void>
> = {}

function hookConsole(): void {
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    originals[m] = console[m].bind(console)
    console[m] = (...args: unknown[]): void => {
      captured.push(
        args
          .map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : String(a)))
          .join(' ')
      )
      originals[m]!(...args)
    }
  }
}

function leaks(text: string): string[] {
  const found: string[] = []
  if (text.includes(TEST_KEY)) found.push('key')
  if (/Bearer\s/i.test(text)) found.push('Bearer')
  if (text.includes(URL_SECRET)) found.push('url-secret')
  return found
}

// ---------- 假服务 ----------
interface Mock {
  port: number
  lines: string[]
  child: ChildProcess
  stop: () => void
}

function startMock(): Promise<Mock> {
  const script = join(app.getAppPath(), 'scripts', 'mock-model-server.mjs')
  const child = spawn(process.execPath, [script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KM_MOCK_EXPECT_KEY: TEST_KEY },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const lines: string[] = []
  return new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('mock server start timeout')), 10_000)
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk
      let idx: number
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (line.startsWith('PORT ')) {
          clearTimeout(timer)
          resolve({ port: Number(line.slice(5)), lines, child, stop: () => child.kill() })
        } else if (line) lines.push(line)
      }
    })
    child.stderr!.resume()
    child.on('error', reject)
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => resolve(port))
    })
    s.on('error', reject)
  })
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

function save(
  input: Partial<SettingsSaveInput> & Record<string, unknown>
): Promise<IpcResult<unknown>> {
  return settingsHandlers.save(input as unknown as SettingsSaveInput)
}

function rawSetting(key: string): string | null {
  const row = getDb().prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
    { value: string } | undefined
  return row?.value ?? null
}

function describeErr(r: IpcResult<unknown>): string {
  return r.ok ? 'ok' : `${r.code} 「${r.message}」`
}

export async function runSettingsCheck(userData: string): Promise<boolean> {
  hookConsole()
  const fixtures = join(app.getAppPath(), 'fixtures', 'pdf')
  let mock: Mock | undefined
  try {
    openDatabase()
    mock = await startMock()
    const base = `http://127.0.0.1:${mock.port}`
    const m = mock

    await check('ENV-safeStorage', async () => {
      const available = await safeStorage.isAsyncEncryptionAvailable()
      return [
        available,
        `electron=${process.versions.electron} isAsyncEncryptionAvailable=${available}`
      ]
    })

    // ---- TC-SEC-03：不能保存的情形 ----
    await check('TC-SEC-03', async () => {
      const good = {
        endpoint: `${base}/ok`,
        modelName: 'm',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      }
      const cases: Array<[string, Record<string, unknown>]> = [
        ['未确认送出说明(false)', { ...good, dataDisclosureAccepted: false }],
        ['缺送出说明字段', { endpoint: good.endpoint, modelName: 'm', apiKey: TEST_KEY }],
        ['地址为空', { ...good, endpoint: '  ' }],
        ['模型名为空', { ...good, modelName: '' }],
        [
          '密钥为空(首次)',
          { endpoint: good.endpoint, modelName: 'm', dataDisclosureAccepted: true }
        ],
        ['密钥为空串', { ...good, apiKey: '   ' }],
        ['协议 ftp', { ...good, endpoint: 'ftp://example.com/v1' }],
        ['协议 file', { ...good, endpoint: 'file:///C:/x' }],
        ['协议 javascript', { ...good, endpoint: 'javascript:alert(1)' }],
        ['地址内嵌账号密码', { ...good, endpoint: 'https://user:pw@example.com/v1' }],
        ['密钥含换行', { ...good, apiKey: 'sk-abc\r\nX-Evil: 1' }]
      ]
      const bad: string[] = []
      for (const [name, input] of cases) {
        const r = await save(input)
        if (r.ok || r.code !== 'E_VALIDATION') bad.push(`${name} => ${describeErr(r)}`)
      }
      const after = settingsHandlers.get()
      const untouched =
        after.ok &&
        !after.data.endpoint &&
        !after.data.modelName &&
        !after.data.hasKey &&
        !after.data.dataDisclosureAccepted
      return [
        bad.length === 0 && untouched,
        `${cases.length} 种情形全部 E_VALIDATION 且未落盘=${untouched}${bad.length ? ' 异常:' + bad.join('; ') : ''}`
      ]
    })

    await check('SET-test-unconfigured', async () => {
      const before = m.lines.length
      const r = await settingsHandlers.test()
      return [
        !r.ok && r.code === 'E_MODEL_NOT_CONFIGURED' && m.lines.length === before,
        `${describeErr(r)}; 无请求发出=${m.lines.length === before}`
      ]
    })

    // ---- TC-SEC-01 ----
    await check('TC-SEC-01', async () => {
      const r = await save({
        endpoint: `${base}/ok`,
        modelName: 'check-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const g = settingsHandlers.get()
      const keysOfDto = g.ok ? Object.keys(g.data).sort().join(',') : ''
      const expectedKeys =
        'dataDisclosureAccepted,defaultAudience,endpoint,hasKey,modelName,updatedAt'
      const stored = rawSetting('key_ciphertext')
      const decoded = stored ? Buffer.from(stored, 'base64') : Buffer.alloc(0)
      const plainInDb = stored === TEST_KEY || decoded.includes(Buffer.from(TEST_KEY))
      const dbDump = JSON.stringify(getDb().prepare(`SELECT key, value FROM app_settings`).all())
      const roundTrip = (await getModelCredentials())?.apiKey === TEST_KEY
      const respLeak = leaks(JSON.stringify(r) + JSON.stringify(g))
      return [
        r.ok &&
          g.ok &&
          g.data.hasKey === true &&
          keysOfDto === expectedKeys &&
          respLeak.length === 0 &&
          !!stored &&
          !plainInDb &&
          !dbDump.includes(TEST_KEY) &&
          roundTrip &&
          isModelConfigured(g.data),
        `save/get 返回字段=[${keysOfDto}] 返回含密钥=${respLeak.length > 0} 库内密文长度=${decoded.length} 明文在库内=${plainInDb} 内部解密一致=${roundTrip} modelConfigured=${g.ok && isModelConfigured(g.data)}`
      ]
    })

    await check('SET-test-success', async () => {
      const before = m.lines.length
      const r = await settingsHandlers.test()
      const req = m.lines.slice(before).join(' | ')
      const only =
        r.ok && Object.keys(r.data).join(',') === 'okConnection' && r.data.okConnection === true
      return [
        only &&
          req.includes(
            'REQ ok method=POST path=chat/completions authOk=true model=check-model max_tokens=1 stream=false'
          ),
        `返回=${JSON.stringify(r)}; 假服务收到: ${req}`
      ]
    })

    // ---- TC-SEC-02：失败路径，检查 IPC 返回 / 控制台 / 落盘 ----
    const refusedPort = await freePort()
    const failCases: Array<{ id: string; endpoint: string; code: string; msgHas: string }> = [
      {
        id: 'echo401(服务回显密钥)',
        endpoint: `${base}/echo401`,
        code: 'E_MODEL_UNAVAILABLE',
        msgHas: '认证失败'
      },
      {
        id: 'http500(回显)',
        endpoint: `${base}/http500`,
        code: 'E_MODEL_UNAVAILABLE',
        msgHas: 'HTTP 500'
      },
      { id: 'drop(断开)', endpoint: `${base}/drop`, code: 'E_NETWORK', msgHas: '地址无法连接' },
      {
        id: 'refused(端口无服务)',
        endpoint: `http://127.0.0.1:${refusedPort}/v1`,
        code: 'E_NETWORK',
        msgHas: '地址无法连接'
      },
      {
        id: 'garbage(JSON 结构不对)',
        endpoint: `${base}/garbage`,
        code: 'E_OUTPUT_INVALID',
        msgHas: '返回无法识别'
      },
      {
        id: 'html(非 JSON)',
        endpoint: `${base}/html`,
        code: 'E_OUTPUT_INVALID',
        msgHas: '返回无法识别'
      },
      {
        id: 'echo401+查询串密钥',
        endpoint: `${base}/echo401?token=${URL_SECRET}`,
        code: 'E_MODEL_UNAVAILABLE',
        msgHas: '认证失败'
      },
      {
        id: 'slow(不响应→超时)',
        endpoint: `${base}/slow`,
        code: 'E_MODEL_TIMEOUT',
        msgHas: '连接超时'
      }
    ]
    for (const c of failCases) {
      await check(`TC-SEC-02-${c.id}`, async () => {
        const logStart = captured.length
        const t0 = Date.now()
        const s = await save({
          endpoint: c.endpoint,
          modelName: 'check-model',
          dataDisclosureAccepted: true
        })
        const r = await settingsHandlers.test()
        const ms = Date.now() - t0
        const logs = captured.slice(logStart).join('\n')
        // 保存时 endpoint 本身是用户输入，允许原样回显；这里检查「测试失败」产生的返回与日志
        const found = leaks(JSON.stringify(r) + '\n' + logs)
        const matches = !r.ok && r.code === c.code && r.message.includes(c.msgHas)
        return [
          s.ok && matches && found.length === 0,
          `${describeErr(r)} 耗时=${ms}ms 返回+控制台泄漏=${found.length ? found.join(',') : '无'}`
        ]
      })
    }

    await check('TC-SEC-02-disk-scan', () => {
      const hits: string[] = []
      let scanned = 0
      for (const f of walk(userData)) {
        try {
          const buf = readFileSync(f)
          scanned++
          if (buf.includes(Buffer.from(TEST_KEY))) hits.push(f.slice(userData.length))
        } catch {
          /* 被占用的文件跳过 */
        }
      }
      return [
        hits.length === 0,
        `扫描 userData 下 ${scanned} 个文件，含明文密钥的文件=${hits.length ? hits.join(',') : '无'}`
      ]
    })

    // ---- TC-SEC-04 ----
    await check('TC-SEC-04', async () => {
      // 先恢复到可用配置，再造资料与对话
      await save({ endpoint: `${base}/ok`, modelName: 'check-model', dataDisclosureAccepted: true })
      const imp = await importFilePath(join(fixtures, 'FX-TOC.pdf'))
      createConversation({})
      const docsBefore = listDocuments().length
      const convBefore = listConversations().length
      const reqBefore = m.lines.length

      const d = settingsHandlers.deleteKey()
      const g = settingsHandlers.get()
      const t = await settingsHandlers.test()
      const cred = await getModelCredentials()
      const docsAfter = listDocuments().length
      const convAfter = listConversations().length
      return [
        imp.ok &&
          d.ok &&
          g.ok &&
          g.data.hasKey === false &&
          g.data.endpoint === `${base}/ok` &&
          g.data.modelName === 'check-model' &&
          !isModelConfigured(g.data) &&
          cred === null &&
          rawSetting('key_ciphertext') === null &&
          !t.ok &&
          t.code === 'E_MODEL_NOT_CONFIGURED' &&
          m.lines.length === reqBefore &&
          docsAfter === docsBefore &&
          convAfter === convBefore &&
          docsBefore >= 1 &&
          convBefore >= 1,
        `hasKey=${g.ok && g.data.hasKey} modelConfigured=${g.ok && isModelConfigured(g.data)} endpoint/model 保留=${g.ok && !!g.data.endpoint && !!g.data.modelName} 资料 ${docsBefore}->${docsAfter} 对话 ${convBefore}->${convAfter}; 删除后测试=${describeErr(t)} 无请求发出=${m.lines.length === reqBefore}`
      ]
    })

    // ---- safeStorage 不可用 / 失败：不宣称保存成功 ----
    await check('SET-safeStorage-degrade', async () => {
      const updatedBefore = rawSetting('model_settings_updated_at')
      const variants: Array<[string, Parameters<typeof setSecretCipherForCheck>[0]]> = [
        [
          '不可用(isAsyncEncryptionAvailable=false)',
          {
            isAvailable: async () => false,
            encrypt: async () => Buffer.from('x'),
            decrypt: async () => ({ plain: '', shouldReEncrypt: false })
          }
        ],
        [
          '加密抛错',
          {
            isAvailable: async () => true,
            encrypt: async () => {
              throw new Error('boom')
            },
            decrypt: async () => ({ plain: '', shouldReEncrypt: false })
          }
        ],
        [
          '后端退化为明文',
          {
            isAvailable: async () => true,
            encrypt: async (p) => Buffer.from(p),
            decrypt: async (b) => ({ plain: b.toString(), shouldReEncrypt: false })
          }
        ]
      ]
      const detail: string[] = []
      let allOk = true
      try {
        for (const [name, cipher] of variants) {
          setSecretCipherForCheck(cipher)
          const r = await save({
            endpoint: `${base}/ok`,
            modelName: 'check-model',
            apiKey: TEST_KEY,
            dataDisclosureAccepted: true
          })
          const g = settingsHandlers.get()
          const good =
            !r.ok &&
            r.code === 'E_SAVE_FAILED' &&
            r.message.includes('未能安全保存') &&
            g.ok &&
            !g.data.hasKey &&
            !isModelConfigured(g.data) &&
            rawSetting('key_ciphertext') === null &&
            rawSetting('model_settings_updated_at') === updatedBefore
          if (!good) allOk = false
          detail.push(
            `${name}: ${describeErr(r)} hasKey=${g.ok && g.data.hasKey} modelConfigured=${g.ok && isModelConfigured(g.data)}`
          )
        }
      } finally {
        setSecretCipherForCheck(null)
      }
      return [allOk, detail.join('; ')]
    })

    // ---- 重启后仍在：重新保存，再由独立子进程读取 ----
    const saved = await save({
      endpoint: `${base}/ok`,
      modelName: 'check-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })
    push('SET-save-for-restart', saved.ok, describeErr(saved))
    closeDatabase()

    await check('SET-persist-restart', async () => {
      const childEnv = { ...process.env }
      delete childEnv.ELECTRON_RUN_AS_NODE
      const child = spawn(
        process.execPath,
        [
          app.getAppPath(),
          '--stage1-gate-child=settings-b',
          `--gate-user-data=${userData}`,
          `--gate-port=${m.port}`
        ],
        { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let out = ''
      child.stdout!.setEncoding('utf8')
      child.stdout!.on('data', (c: string) => (out += c))
      child.stderr!.resume()
      const code = await new Promise<number | null>((resolve) => child.on('exit', resolve))
      const line = out.split(/\r?\n/).find((l) => l.startsWith(CHILD_RESULT))
      if (!line) return [false, `子进程无结果 code=${code}`]
      const r = JSON.parse(line.slice(CHILD_RESULT.length + 1)) as Record<string, unknown>
      const childLeak = leaks(out)
      return [
        r.hasKey === true &&
          r.modelConfigured === true &&
          r.endpoint === `${base}/ok` &&
          r.modelName === 'check-model' &&
          r.ciphertextIsPlain === false &&
          r.decryptMatches === true &&
          r.testOk === true &&
          childLeak.length === 0,
        `重启后(新进程,同一 userData): ${JSON.stringify(r)} 子进程输出含密钥=${childLeak.length > 0}`
      ]
    })
  } catch (err) {
    push('CHECK', false, `自检中断：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    setSecretCipherForCheck(null)
    closeDatabase()
    mock?.stop()
  }

  // 最终：整次运行的全部控制台输出再扫一遍
  const finalLeak = leaks(captured.join('\n'))
  push(
    'TC-SEC-02-console-total',
    finalLeak.length === 0,
    `整次自检的控制台输出共 ${captured.length} 条，泄漏=${finalLeak.length ? finalLeak.join(',') : '无'}`
  )

  const allPass = rows.length > 0 && rows.every((r) => r.result === 'PASS')
  console.table(rows)
  console.log('模型设置自检结论:', allPass ? 'ALL PASS' : 'NOT PASS')
  return allPass
}

/** 子进程：同一 userData 重新启动后读取配置（模拟「重启后配置仍在」） */
export async function runSettingsPhaseB(port: number): Promise<number> {
  openDatabase()
  try {
    const g = settingsHandlers.get()
    const stored = getDb()
      .prepare(`SELECT value FROM app_settings WHERE key = 'key_ciphertext'`)
      .get() as { value: string } | undefined
    const decoded = stored ? Buffer.from(stored.value, 'base64') : Buffer.alloc(0)
    const creds = await getModelCredentials()
    let testOk = false
    try {
      testOk = (await testModelConnection()).okConnection === true
    } catch {
      testOk = false
    }
    const result = {
      hasKey: g.ok ? g.data.hasKey : null,
      modelConfigured: g.ok ? isModelConfigured(g.data) : null,
      endpoint: g.ok ? g.data.endpoint : null,
      modelName: g.ok ? g.data.modelName : null,
      ciphertextIsPlain:
        !stored || stored.value === TEST_KEY || decoded.includes(Buffer.from(TEST_KEY)),
      decryptMatches: creds?.apiKey === TEST_KEY,
      testOk,
      port
    }
    console.log(`${CHILD_RESULT} ${JSON.stringify(result)}`)
    return 0
  } finally {
    closeDatabase()
  }
}
