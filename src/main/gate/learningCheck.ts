/**
 * 直接解答自检（开发用）：临时 userData + 假模型 + 种子片段。
 * 覆盖 TC-MAIN-02/08 子集、检索空、停止、上下文非整本、孤儿修复相关前置。
 */
import { spawn, type ChildProcess } from 'child_process'
import { app } from 'electron'
import { createServer } from 'net'
import { join } from 'path'
import { openDatabase, closeDatabase, getDb } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { askDirect, cancelLearning } from '../services/learningOrchestrator'
import { listMessages, repairOrphanUserMessages } from '../services/messageService'
import { createConversation } from '../services/conversationService'
import { saveSettings, deleteModelKey } from '../services/settingsService'

const TEST_KEY = 'sk-TEST-LEARN-CHECK-0000'
const CHUNK_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

interface Row {
  id: string
  result: 'PASS' | 'FAIL'
  note: string
}

const rows: Row[] = []

function push(id: string, ok: boolean, note: string): void {
  rows.push({ id, result: ok ? 'PASS' : 'FAIL', note })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${note}`)
}

async function check(id: string, fn: () => Promise<[boolean, string]>): Promise<void> {
  try {
    const [ok, note] = await fn()
    push(id, ok, note)
  } catch (err) {
    push(id, false, err instanceof Error ? err.message : String(err))
  }
}

function startMock(
  citeId: string
): Promise<{ port: number; stop: () => void; child: ChildProcess }> {
  const script = join(app.getAppPath(), 'scripts', 'mock-model-server.mjs')
  const child = spawn(process.execPath, [script], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      KM_MOCK_EXPECT_KEY: TEST_KEY,
      KM_MOCK_CITE_ID: citeId
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('mock timeout')), 10_000)
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk
      const line = buf.split(/\r?\n/).find((l) => l.startsWith('PORT '))
      if (line) {
        clearTimeout(timer)
        resolve({
          port: Number(line.slice(5)),
          stop: () => child.kill(),
          child
        })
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

function seedLearnableDoc(): { documentId: string; conversationId: string } {
  const db = getDb()
  const documentId = newId()
  const chapterId = newId()
  const ts = nowIso()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(
      documentId,
      '高中物理必修一.pdf',
      'hash-learn-check',
      1000,
      10,
      `files/${documentId}/x.pdf`,
      ts,
      ts
    )
    db.prepare(
      `INSERT INTO chapters (
         id, document_id, parent_id, title, level, page_start, page_end,
         source_type, index_generation
       ) VALUES (?, ?, NULL, ?, 1, 1, 3, 'toc', 1)`
    ).run(chapterId, documentId, '牛顿运动定律')
    db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, page_start, page_end, text,
         index_generation, published, created_at
       ) VALUES (?, ?, ?, 2, 2, ?, 1, 1, ?)`
    ).run(
      CHUNK_ID,
      documentId,
      chapterId,
      '牛顿第二定律：物体加速度的大小跟作用力成正比，跟物体的质量成反比。',
      ts
    )
    upsertChunkFts(db, {
      id: CHUNK_ID,
      document_id: documentId,
      chapter_id: chapterId,
      index_generation: 1,
      text: '牛顿第二定律：物体加速度的大小跟作用力成正比，跟物体的质量成反比。'
    })
  })()
  const conv = createConversation({ scope: { kind: 'library' } })
  return { documentId, conversationId: conv.id }
}

async function waitAssistant(
  conversationId: string,
  requestId: string,
  ms = 20_000
): Promise<ReturnType<typeof listMessages>[number] | null> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const msgs = listMessages({ conversationId })
    const a = msgs.find((m) => m.role === 'assistant' && m.requestId === requestId)
    if (a) return a
    await new Promise((r) => setTimeout(r, 100))
  }
  return null
}

export async function runLearningCheck(userData: string): Promise<boolean> {
  void userData
  let mock: { port: number; stop: () => void } | undefined
  try {
    openDatabase()
    mock = await startMock(CHUNK_ID)
    const base = `http://127.0.0.1:${mock.port}`

    await saveSettings({
      endpoint: `${base}/learn-ok`,
      modelName: 'learn-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    // ---- 未配置：删密钥后 ask 应失败且不落库 ----
    await check('TC-MAIN-model-required', async () => {
      deleteModelKey()
      const empty = createConversation({ scope: { kind: 'library' } })
      const before = listMessages({ conversationId: empty.id }).length
      let code = ''
      try {
        askDirect({
          conversationId: empty.id,
          content: '学习牛顿第二定律',
          learningMode: 'direct'
        })
      } catch (err) {
        code = (err as { code?: string }).code ?? ''
      }
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const after = listMessages({ conversationId: empty.id }).length
      return [
        code === 'E_MODEL_NOT_CONFIGURED' && before === after,
        `code=${code} msgs ${before}->${after}`
      ]
    })

    // ---- 无资料 ----
    await check('TC-MAIN-08-empty-library', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      // 确保没有可学习资料：此库若已有种子，用新空库不方便；检查是否有 ready 文档
      const n = (
        getDb()
          .prepare(
            `SELECT COUNT(*) AS n FROM documents WHERE status IN ('ready','partial') AND active_generation > 0`
          )
          .get() as { n: number }
      ).n
      if (n > 0) {
        // 已有种子时：用一个仅失败资料的对话范围模拟
        const badDoc = newId()
        const ts = nowIso()
        getDb()
          .prepare(
            `INSERT INTO documents (
               id, file_name, content_hash, byte_size, page_count, status, warning,
               storage_path, active_generation, imported_at, updated_at
             ) VALUES (?, 'bad.pdf', 'h', 1, 1, 'failed', NULL, 'x', 0, ?, ?)`
          )
          .run(badDoc, ts, ts)
        getDb()
          .prepare(`UPDATE conversations SET scope_kind = 'documents' WHERE id = ?`)
          .run(conv.id)
        getDb()
          .prepare(
            `INSERT INTO conversation_scopes (conversation_id, document_id, chapter_id)
             VALUES (?, ?, '')`
          )
          .run(conv.id, badDoc)
      }
      const accepted = askDirect({
        conversationId: conv.id,
        content: '学习牛顿第二定律',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, accepted.requestId)
      return [
        a?.resultType === 'failed' && a.errorCode === 'E_SCOPE_UNAVAILABLE',
        `result=${a?.resultType} code=${a?.errorCode} cites=${a?.citations.length ?? -1}`
      ]
    })

    const { conversationId } = seedLearnableDoc()

    // ---- 命中 + 来源（TC-MAIN-02 / CITE）----
    await check('TC-MAIN-02-answered', async () => {
      const accepted = askDirect({
        conversationId,
        content: '学习牛顿第二定律',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, accepted.requestId)
      const ok =
        a?.resultType === 'answered' &&
        (a.citations?.length ?? 0) >= 1 &&
        a.citations.every((c) => c.validity === 'valid') &&
        a.citations.some((c) => c.documentFilename.includes('物理')) &&
        a.citations.some((c) => c.snippetText.includes('第二定律'))
      return [
        Boolean(ok),
        `result=${a?.resultType} cites=${a?.citations.length} file=${a?.citations[0]?.documentFilename}`
      ]
    })

    // ---- 检索空（TC-EX-10）----
    await check('TC-EX-10-insufficient', async () => {
      const accepted = askDirect({
        conversationId,
        content: '完全无关的外星文明紫麒麟量子舞蹈',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, accepted.requestId)
      return [
        a?.resultType === 'insufficient' && (a.citations?.length ?? 0) === 0,
        `result=${a?.resultType} cites=${a?.citations.length} code=${a?.errorCode}`
      ]
    })

    // ---- 停止（半截不成 answered）----
    await check('STOP-stopped', async () => {
      await saveSettings({
        endpoint: `${base}/learn-slow`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const accepted = askDirect({
        conversationId,
        content: '再讲一遍牛顿第二定律',
        learningMode: 'direct'
      })
      await new Promise((r) => setTimeout(r, 300))
      cancelLearning(accepted.requestId)
      const a = await waitAssistant(conversationId, accepted.requestId, 10_000)
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      return [
        a?.resultType === 'stopped' && (a.citations?.length ?? 0) === 0,
        `result=${a?.resultType} cites=${a?.citations.length}`
      ]
    })

    // ---- 断网（TC-EX-08）----
    await check('TC-EX-08-network', async () => {
      const dead = await freePort()
      await saveSettings({
        endpoint: `http://127.0.0.1:${dead}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const accepted = askDirect({
        conversationId,
        content: '学习牛顿第二定律',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, accepted.requestId)
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      return [
        a?.resultType === 'failed' && a.errorCode === 'E_NETWORK',
        `result=${a?.resultType} code=${a?.errorCode}`
      ]
    })

    // ---- 孤儿修复 ----
    await check('ORPHAN-repair', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const req = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO messages (
             id, conversation_id, role, content, learning_mode, result_type,
             request_id, error_code, retrieval_expanded, created_at, updated_at
           ) VALUES (?, ?, 'user', '孤儿问题', 'direct', NULL, ?, NULL, 0, ?, ?)`
        )
        .run(newId(), conv.id, req, ts, ts)
      const n = repairOrphanUserMessages()
      const msgs = listMessages({ conversationId: conv.id })
      const a = msgs.find((m) => m.role === 'assistant' && m.requestId === req)
      return [
        n >= 1 && a?.resultType === 'failed' && a.errorCode === 'E_REPLY_INTERRUPTED',
        `repaired=${n} result=${a?.resultType} code=${a?.errorCode}`
      ]
    })

    // ---- listMessages 仍可读 ----
    await check('LIST-messages', async () => {
      const msgs = listMessages({ conversationId })
      return [
        msgs.length >= 2 &&
          msgs.some((m) => m.role === 'user') &&
          msgs.some((m) => m.role === 'assistant'),
        `count=${msgs.length}`
      ]
    })
  } catch (err) {
    push('CHECK', false, err instanceof Error ? err.message : String(err))
  } finally {
    closeDatabase()
    mock?.stop()
  }

  console.table(rows)
  const allPass = rows.length > 0 && rows.every((r) => r.result === 'PASS')
  console.log('直接解答自检结论:', allPass ? 'ALL PASS' : 'NOT PASS')
  return allPass
}
