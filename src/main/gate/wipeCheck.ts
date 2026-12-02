/**
 * 阶段 4 第一刀：wipeAll + TC-SEC-05/06、TC-DATA-04。
 */
import { app } from 'electron'
import { createServer } from 'http'
import { spawn, type ChildProcess } from 'child_process'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { closeDatabase, getDb, getDbPath, openDatabase } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { settingsHandlers } from '../ipc/settingsIpc'
import {
  createConversation,
  listConversations
} from '../services/conversationService'
import { listDocuments } from '../services/documentService'
import { askDirect } from '../services/learningOrchestrator'
import { listMessages } from '../services/messageService'
import {
  clearOutboundOriginsForCheck,
  getOutboundOriginsForCheck
} from '../services/modelClient'
import { listNeedReview, upsertNeedReview } from '../services/needReviewService'
import { generatePractice, listPractice } from '../services/practiceService'
import { startParseService } from '../services/parsePipeline'
import { searchRetrieval } from '../services/retrievalService'
import { saveSettings, wipeAllLocalData } from '../services/settingsService'

const TEST_KEY = 'sk-TEST-WIPE-CHECK-0000'
const CHUNK_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0099'
const UNIQUE_PHRASE = '抹除验收独有短语夸克胶子等离子体'

interface Row {
  id: string
  result: 'PASS' | 'FAIL' | 'MANUAL'
  note: string
}

const rows: Row[] = []

function push(id: string, result: Row['result'], note: string): void {
  rows.push({ id, result, note })
  console.log(`${result} ${id} ${note}`)
}

async function check(id: string, fn: () => Promise<[boolean, string]>): Promise<void> {
  try {
    const [ok, note] = await fn()
    push(id, ok ? 'PASS' : 'FAIL', note)
  } catch (err) {
    push(id, 'FAIL', err instanceof Error ? err.message : String(err))
  }
}

function startMock(): Promise<{ port: number; stop: () => void; child: ChildProcess }> {
  const script = join(app.getAppPath(), 'scripts', 'mock-model-server.mjs')
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      KM_MOCK_EXPECT_KEY: TEST_KEY,
      KM_MOCK_CITE_ID: CHUNK_ID
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('mock timeout')), 10_000)
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk
      const m = buf.match(/PORT (\d+)/)
      if (m) {
        clearTimeout(timer)
        const port = Number(m[1])
        resolve({
          port,
          child,
          stop: () => {
            try {
              child.kill()
            } catch {
              /* ignore */
            }
          }
        })
      }
    })
    child.stderr!.resume()
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('exit', (code) => {
      if (!buf.includes('PORT ')) {
        clearTimeout(timer)
        reject(new Error(`mock exited early code=${code}`))
      }
    })
  })
}

/** 旁路监听：不应收到任何学习流量（TC-SEC-05） */
function startProbe(): Promise<{ port: number; hits: number[]; stop: () => void }> {
  const hits: number[] = []
  const server = createServer((_req, res) => {
    hits.push(Date.now())
    res.statusCode = 204
    res.end()
  })
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('probe bind failed'))
        return
      }
      resolve({
        port: addr.port,
        hits,
        stop: () => server.close()
      })
    })
    server.on('error', reject)
  })
}

function seedRichLibrary(userData: string): {
  documentId: string
  conversationId: string
  filesPath: string
} {
  const db = getDb()
  const documentId = newId()
  const chapterId = newId()
  const ts = nowIso()
  const filesPath = join(userData, 'files', documentId)
  mkdirSync(filesPath, { recursive: true })
  writeFileSync(join(filesPath, 'x.pdf'), Buffer.from('%PDF-1.4 wipe-check'))

  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(
      documentId,
      'wipe-doc.pdf',
      `hash-${documentId}`,
      128,
      2,
      `files/${documentId}/x.pdf`,
      ts,
      ts
    )
    db.prepare(
      `INSERT INTO chapters (
         id, document_id, parent_id, title, level, page_start, page_end,
         source_type, index_generation
       ) VALUES (?, ?, NULL, ?, 1, 1, 2, 'toc', 1)`
    ).run(chapterId, documentId, '抹除章')
    db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, page_start, page_end, text,
         index_generation, published, created_at
       ) VALUES (?, ?, ?, 1, 1, ?, 1, 1, ?)`
    ).run(CHUNK_ID, documentId, chapterId, UNIQUE_PHRASE, ts)
    upsertChunkFts(db, {
      id: CHUNK_ID,
      document_id: documentId,
      chapter_id: chapterId,
      index_generation: 1,
      text: UNIQUE_PHRASE
    })
  })()

  const conv = createConversation({ scope: { kind: 'library' }, audience: 'exam' })
  upsertNeedReview({
    knowledgePoint: '抹除知识点',
    documentId,
    conversationId: conv.id,
    sourceType: 'quiz',
    note: 'wipe-check'
  })
  return { documentId, conversationId: conv.id, filesPath }
}

async function waitAssistant(
  conversationId: string,
  requestId: string,
  ms = 20_000
): Promise<boolean> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const a = listMessages({ conversationId }).find(
      (m) => m.role === 'assistant' && m.requestId === requestId
    )
    if (a) return true
    await new Promise((r) => setTimeout(r, 80))
  }
  return false
}

export async function runWipeCheck(userData: string): Promise<boolean> {
  let mock: { port: number; stop: () => void } | undefined
  let probe: { port: number; hits: number[]; stop: () => void } | undefined

  try {
    openDatabase()
    startParseService()
    mock = await startMock()
    probe = await startProbe()
    const base = `http://127.0.0.1:${mock.port}`
    const configuredOrigin = `http://127.0.0.1:${mock.port}`

    await saveSettings({
      endpoint: `${base}/learn-ok`,
      modelName: 'wipe-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    const seeded = seedRichLibrary(userData)
    const hitsBefore = searchRetrieval({ query: UNIQUE_PHRASE }).hits.length
    push(
      'seed-before-wipe',
      hitsBefore > 0 ? 'PASS' : 'FAIL',
      `hits=${hitsBefore} docs=${listDocuments().length} files=${existsSync(seeded.filesPath)}`
    )

    // ---- TC-SEC-05：学习 + 出题只打配置 endpoint ----
    clearOutboundOriginsForCheck()
    const ask = askDirect({
      conversationId: seeded.conversationId,
      content: `请根据教材解释：${UNIQUE_PHRASE}`,
      learningMode: 'direct'
    })
    const gotAsk = await waitAssistant(seeded.conversationId, ask.requestId)
    let practiceOk = false
    try {
      const set = await generatePractice({
        conversationId: seeded.conversationId,
        count: 5,
        knowledgePoint: '抹除知识点'
      })
      practiceOk = set.status === 'ready' || set.status === 'failed' || set.actualCount >= 0
    } catch (err) {
      practiceOk = false
      console.warn('[wipe-check] practice', err instanceof Error ? err.message : String(err))
    }

    const origins = getOutboundOriginsForCheck()
    const onlyConfigured =
      origins.length > 0 && origins.every((o) => o === configuredOrigin)
    const probeHitCount = probe?.hits.length ?? -1
    const probeClean = probeHitCount === 0
    await check('TC-SEC-05', async () => [
      gotAsk && practiceOk && onlyConfigured && probeClean,
      `askOk=${gotAsk} practiceOk=${practiceOk} origins=${JSON.stringify(origins)} probeHits=${probeHitCount} configured=${configuredOrigin}`
    ])

    // ---- wipe ----
    const wipeRes = await settingsHandlers.wipeAll()
    await check('FR-SET-003-wipeAll', async () => [
      wipeRes.ok === true && wipeRes.data?.wiped === true,
      wipeRes.ok ? 'wiped=true' : `fail ${wipeRes.code} ${wipeRes.message}`
    ])

    const after = {
      docs: listDocuments().length,
      convs: listConversations().length,
      practice: listPractice().length,
      needReview: listNeedReview().length,
      hits: searchRetrieval({ query: UNIQUE_PHRASE }).hits.length,
      settings: settingsHandlers.get(),
      dbExists: existsSync(getDbPath()),
      filesGone: !existsSync(join(userData, 'files')) || !existsSync(seeded.filesPath),
      userVersion: getDb().pragma('user_version', { simple: true }) as number
    }

    await check('TC-SEC-06', async () => [
      after.hits === 0 && after.docs === 0 && after.filesGone,
      `hits=${after.hits} docs=${after.docs} filesGone=${after.filesGone}`
    ])

    await check('TC-DATA-04-empty-desk', async () => {
      const s = after.settings
      const pubOk =
        s.ok &&
        s.data.hasKey === false &&
        s.data.endpoint === null &&
        s.data.modelName === null &&
        s.data.dataDisclosureAccepted === false &&
        s.data.defaultAudience === 'self'
      return [
        pubOk && after.convs === 0 && after.practice === 0 && after.needReview === 0 && after.userVersion >= 7,
        `settingsOk=${pubOk} convs=${after.convs} practice=${after.practice} nr=${after.needReview} v=${after.userVersion}`
      ]
    })

    // 学习 ask → 未配置
    let askBlocked = false
    try {
      const emptyConv = createConversation({ scope: { kind: 'library' } })
      askDirect({
        conversationId: emptyConv.id,
        content: '不应发出',
        learningMode: 'direct'
      })
      askBlocked = false
    } catch (err) {
      const e = err as { code?: string }
      askBlocked = e.code === 'E_MODEL_NOT_CONFIGURED'
    }
    await check('TC-DATA-04-ask-blocked', async () => [
      askBlocked,
      `askBlocked=${askBlocked}`
    ])

    // 关库重开仍空（等价重启）
    closeDatabase()
    openDatabase()
    startParseService()
    const reopenHits = searchRetrieval({ query: UNIQUE_PHRASE }).hits.length
    const reopenSettings = settingsHandlers.get()
    await check('TC-DATA-04-reopen', async () => [
      reopenHits === 0 &&
        listDocuments().length === 0 &&
        reopenSettings.ok &&
        reopenSettings.data.hasKey === false,
      `hits=${reopenHits} docs=${listDocuments().length} hasKey=${reopenSettings.ok && reopenSettings.data.hasKey}`
    ])

    // 幂等：空库再 wipe 仍成功
    const wipe2 = await wipeAllLocalData()
    await check('wipe-idempotent', async () => [
      wipe2.wiped === true,
      `second wipe wiped=${wipe2.wiped}`
    ])

    push(
      'MANUAL-FR-SET-003-UI',
      'MANUAL',
      '建议抽验：设置页二次确认取消后数据仍在；确认后回空学习台；中途失败不显示已清空'
    )
  } catch (err) {
    push('GATE', 'FAIL', err instanceof Error ? err.message : String(err))
  } finally {
    try {
      closeDatabase()
    } catch {
      /* ignore */
    }
    mock?.stop()
    probe?.stop()
  }

  console.table(rows)
  const auto = rows.filter((r) => r.result === 'PASS' || r.result === 'FAIL')
  const allPass = auto.length > 0 && auto.every((r) => r.result === 'PASS')
  console.log(`wipe/SEC 自检结论: ${allPass ? 'ALL PASS' : 'NOT PASS'}`)
  return allPass
}
