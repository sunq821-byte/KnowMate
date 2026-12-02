/**
 * 阶段 2 门禁：TC-MAIN-02/03/07～11、TC-CITE-01～07、TC-EX-08/09/10。
 * 先跑 check:learning 子集，再补 MAIN-09/10/11、CITE 缺口、EX-09。
 */
import { spawn, type ChildProcess } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { openDatabase, closeDatabase, getDb } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { askDirect } from '../services/learningOrchestrator'
import {
  createConversation,
  openConversation,
  searchConversations,
  setConversationScope
} from '../services/conversationService'
import { getCitationsForMessage, listMessages } from '../services/messageService'
import {
  importFilePath,
  listDocuments,
  removeDocument,
  resolveDuplicate
} from '../services/documentService'
import { kickParseQueue, startParseService } from '../services/parsePipeline'
import { saveSettings } from '../services/settingsService'
import {
  LEARNING_CONTEXT_TOP_K,
  LEARNING_SNIPPET_MAX_CHARS,
  truncateSnippet
} from '../ai/prompts/directAnswer'
import { runLearningCheck } from './learningCheck'

const TEST_KEY = 'sk-TEST-STAGE2-GATE-0000'
const CHUNK_A = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0001'
const CHUNK_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0002'
const CHUNK_NOPAGE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeee0003'
const PHRASE_A = '甲资料独有短语紫金山天文台'
/** 与甲尽量无共用 bigram，避免范围隔离用例被弱相关召回干扰 */
const PHRASE_B = '乙卷专属原句迎客松折射实验'

interface Row {
  id: string
  result: 'PASS' | 'FAIL' | 'BLOCKED' | 'MANUAL'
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
    await new Promise((r) => setTimeout(r, 80))
  }
  return null
}

async function waitDocumentStatus(documentId: string, timeoutMs: number): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const row = getDb().prepare(`SELECT status FROM documents WHERE id = ?`).get(documentId) as
      { status: string } | undefined
    const st = row?.status
    if (st && !['queued', 'parsing', 'indexing'].includes(st)) return st
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`timeout waiting document ${documentId}`)
}

function seedDoc(input: {
  documentId: string
  chunkId: string
  fileName: string
  chapterTitle: string
  text: string
  pageStart: number | null
  pageEnd: number | null
}): void {
  const db = getDb()
  const chapterId = newId()
  const ts = nowIso()
  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(
      input.documentId,
      input.fileName,
      `hash-${input.documentId}`,
      1000,
      5,
      `files/${input.documentId}/x.pdf`,
      ts,
      ts
    )
    db.prepare(
      `INSERT INTO chapters (
         id, document_id, parent_id, title, level, page_start, page_end,
         source_type, index_generation
       ) VALUES (?, ?, NULL, ?, 1, 1, 3, 'toc', 1)`
    ).run(chapterId, input.documentId, input.chapterTitle)
    db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, page_start, page_end, text,
         index_generation, published, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`
    ).run(
      input.chunkId,
      input.documentId,
      chapterId,
      input.pageStart,
      input.pageEnd,
      input.text,
      ts
    )
    upsertChunkFts(db, {
      id: input.chunkId,
      document_id: input.documentId,
      chapter_id: chapterId,
      index_generation: 1,
      text: input.text
    })
  })()
}

function fixtureRoot(): string {
  return join(app.getAppPath(), 'fixtures', 'pdf')
}

/**
 * 阶段 2 门禁入口。返回 true = 自动项全部 PASS（允许进入阶段 3 的自动条件）。
 */
export async function runStage2Gate(userData: string): Promise<boolean> {
  console.log('\n======== 阶段 2 门禁：先跑 check:learning ========')
  const learningOk = await runLearningCheck(userData)
  push(
    'SUITE-check:learning',
    learningOk ? 'PASS' : 'FAIL',
    learningOk
      ? '既有学习自检全部 PASS（含 MAIN-02/03/07/08 子集、CITE-07、EX-08/10）'
      : '学习自检未通过'
  )

  if (!learningOk) {
    console.table(rows)
    console.log('阶段 2 门禁结论: NOT PASS（学习自检失败）| 允许进入阶段 3: NO')
    return false
  }

  console.log('\n======== 阶段 2 门禁：补齐 MAIN-09/10/11、CITE、EX-09 ========')
  let mock: { port: number; stop: () => void } | undefined
  const prevTimeout = process.env.KM_LEARNING_TIMEOUT_MS

  try {
    openDatabase()
    startParseService()
    mock = await startMock(CHUNK_A)
    const base = `http://127.0.0.1:${mock.port}`

    await saveSettings({
      endpoint: `${base}/learn-ok`,
      modelName: 'stage2-gate-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    const docA = newId()
    const docB = newId()
    seedDoc({
      documentId: docA,
      chunkId: CHUNK_A,
      fileName: '资料甲-力学.pdf',
      chapterTitle: '甲章',
      text: `${PHRASE_A}。加速度与合外力相关。`,
      pageStart: 3,
      pageEnd: 3
    })
    seedDoc({
      documentId: docB,
      chunkId: CHUNK_B,
      fileName: '资料乙-光学.pdf',
      chapterTitle: '乙章',
      text: `${PHRASE_B}。`,
      pageStart: 5,
      pageEnd: 5
    })

    // ---- TC-MAIN-09：全库再收窄 ----
    await check('TC-MAIN-09', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const first = askDirect({
        conversationId: conv.id,
        content: `学习${PHRASE_A}和相关概念`,
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, first.requestId)
      const files1 = [...new Set((a?.citations ?? []).map((c) => c.documentFilename))]
      const firstOk =
        a?.resultType === 'answered' &&
        (a.citations?.length ?? 0) >= 1 &&
        files1.some((f) => f.includes('资料甲'))

      setConversationScope({
        conversationId: conv.id,
        scope: { kind: 'documents', documentIds: [docA] }
      })
      // 收窄后问只存在于 B 的原句
      const second = askDirect({
        conversationId: conv.id,
        content: PHRASE_B,
        learningMode: 'direct'
      })
      const b = await waitAssistant(conv.id, second.requestId)
      const bCitesB = (b?.citations ?? []).some(
        (c) => c.documentId === docB || c.documentFilename.includes('资料乙')
      )
      const narrowOk =
        !bCitesB &&
        (b?.resultType === 'insufficient' ||
          (b?.resultType === 'answered' &&
            (b.citations ?? []).every(
              (c) => c.documentId === docA || c.documentFilename.includes('资料甲')
            )))

      return [
        Boolean(firstOk && narrowOk),
        `first=${a?.resultType} files=${files1.join(',')} narrow=${b?.resultType} citesB=${bCitesB}`
      ]
    })

    // ---- TC-CITE-05：范围隔离 + 恢复全库 ----
    await check('TC-CITE-05', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      setConversationScope({
        conversationId: conv.id,
        scope: { kind: 'documents', documentIds: [docA] }
      })
      const scoped = askDirect({
        conversationId: conv.id,
        content: PHRASE_B,
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, scoped.requestId)
      // PRD：指定只查 A 时，不出现 B 的来源（允许 insufficient 或仅 A）
      const noB = !(a?.citations ?? []).some(
        (c) => c.documentId === docB || c.documentFilename.includes('资料乙')
      )

      setConversationScope({
        conversationId: conv.id,
        scope: { kind: 'library' }
      })
      const wide = askDirect({
        conversationId: conv.id,
        content: PHRASE_B,
        learningMode: 'direct'
      })
      const b = await waitAssistant(conv.id, wide.requestId)
      const fromB =
        b?.resultType === 'answered' &&
        (b.citations ?? []).some(
          (c) => c.documentId === docB || c.documentFilename.includes('资料乙')
        )

      return [
        Boolean(noB && fromB),
        `scoped=${a?.resultType} noB=${noB} library=${b?.resultType} fromB=${fromB} cites=${b?.citations?.length ?? 0}`
      ]
    })

    // ---- TC-CITE-01：页码来源元数据 ----
    await check('TC-CITE-01', async () => {
      const conv = createConversation({
        scope: { kind: 'documents', documentIds: [docA] }
      })
      const accepted = askDirect({
        conversationId: conv.id,
        content: PHRASE_A,
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, accepted.requestId)
      const c = a?.citations?.[0]
      const ok =
        a?.resultType === 'answered' &&
        !!c &&
        c.documentFilename.includes('资料甲') &&
        c.chapterTitle === '甲章' &&
        c.pageStart === 3 &&
        c.snippetText.includes(PHRASE_A) &&
        c.validity === 'valid'
      return [
        Boolean(ok),
        `file=${c?.documentFilename} ch=${c?.chapterTitle} page=${c?.pageStart} valid=${c?.validity}`
      ]
    })

    // ---- TC-CITE-02：无页码 ----
    await check('TC-CITE-02', async () => {
      const doc = newId()
      seedDoc({
        documentId: doc,
        chunkId: CHUNK_NOPAGE,
        fileName: '无页码资料.pdf',
        chapterTitle: '无页章节',
        text: '无页码片段：专门用于验证未能定位页码说明。',
        pageStart: null,
        pageEnd: null
      })
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      // mock cite id 仍是 CHUNK_A；改用手写 citation 插入验证 listMessages 映射
      // 产品路径：模型若引用无页码 chunk，DTO 保留 null。此处直接插入一条无页码 citation 校验契约。
      const conv = createConversation({ scope: { kind: 'library' } })
      const msgId = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO messages (
             id, conversation_id, role, content, learning_mode, result_type,
             request_id, error_code, retrieval_expanded, skill_session_id,
             self_explain_feedback, created_at, updated_at
           ) VALUES (?, ?, 'assistant', '无页码回答', 'direct', 'answered', ?, NULL, 0, NULL, NULL, ?, ?)`
        )
        .run(msgId, conv.id, newId(), ts, ts)
      getDb()
        .prepare(
          `INSERT INTO citations (
             id, message_id, chunk_id, document_id, document_filename_snapshot,
             chapter_title_snapshot, page_start, page_end, snippet_text_snapshot,
             validity, sort_order, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'valid', 0, ?)`
        )
        .run(
          newId(),
          msgId,
          CHUNK_NOPAGE,
          doc,
          '无页码资料.pdf',
          '无页章节',
          '无页码片段：专门用于验证未能定位页码说明。',
          ts
        )
      const cites = getCitationsForMessage(msgId)
      const c = cites[0]
      const ok = !!c && c.pageStart == null && c.pageEnd == null && c.snippetText.includes('无页码')
      return [ok, `pageStart=${c?.pageStart} pageEnd=${c?.pageEnd}`]
    })

    // ---- TC-CITE-03：未知 citation_ids ----
    await check('TC-CITE-03', async () => {
      await saveSettings({
        endpoint: `${base}/learn-bad-cite`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const conv = createConversation({
        scope: { kind: 'documents', documentIds: [docA] }
      })
      const accepted = askDirect({
        conversationId: conv.id,
        content: PHRASE_A,
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, accepted.requestId)
      const ok = (a?.citations?.length ?? 0) === 0 && a?.resultType === 'insufficient'
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      return [Boolean(ok), `result=${a?.resultType} cites=${a?.citations?.length ?? 0}`]
    })

    // ---- TC-CITE-04：删资料后 validity ----
    await check('TC-CITE-04', async () => {
      const doomed = newId()
      const chunk = newId()
      seedDoc({
        documentId: doomed,
        chunkId: chunk,
        fileName: '待删资料.pdf',
        chapterTitle: '待删章',
        text: '待删资料独有内容用于引用后删除。',
        pageStart: 1,
        pageEnd: 1
      })
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      // 临时把 mock cite 指到 doomed chunk：改用手工落库 answered + citation，再删资料
      const conv = createConversation({
        scope: { kind: 'documents', documentIds: [doomed] }
      })
      const msgId = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO messages (
             id, conversation_id, role, content, learning_mode, result_type,
             request_id, error_code, retrieval_expanded, skill_session_id,
             self_explain_feedback, created_at, updated_at
           ) VALUES (?, ?, 'assistant', '旧回答', 'direct', 'answered', ?, NULL, 0, NULL, NULL, ?, ?)`
        )
        .run(msgId, conv.id, newId(), ts, ts)
      getDb()
        .prepare(
          `INSERT INTO citations (
             id, message_id, chunk_id, document_id, document_filename_snapshot,
             chapter_title_snapshot, page_start, page_end, snippet_text_snapshot,
             validity, sort_order, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, 'valid', 0, ?)`
        )
        .run(
          newId(),
          msgId,
          chunk,
          doomed,
          '待删资料.pdf',
          '待删章',
          '待删资料独有内容用于引用后删除。',
          ts
        )

      removeDocument({ documentId: doomed })
      const cites = getCitationsForMessage(msgId)
      const msgs = listMessages({ conversationId: conv.id })
      const still = msgs.find((m) => m.id === msgId)
      const ok =
        cites.length === 1 &&
        cites[0]!.validity === 'document_deleted' &&
        Boolean(still?.content.includes('旧回答'))
      return [ok, `validity=${cites[0]?.validity} contentKept=${Boolean(still)}`]
    })

    // ---- TC-CITE-06：非整本上下文 ----
    await check('TC-CITE-06', async () => {
      // 长片段种子：送入模型前应截断；门禁断言 snippet 上限与 TopK，且不把整本当单条
      const longDoc = newId()
      const longChunk = newId()
      const longText = `长片段标记START${'字'.repeat(2000)}END`
      seedDoc({
        documentId: longDoc,
        chunkId: longChunk,
        fileName: '长文本.pdf',
        chapterTitle: '长章',
        text: longText,
        pageStart: 1,
        pageEnd: 1
      })
      const truncated = truncateSnippet(longText)
      const ok =
        truncated.length <= LEARNING_SNIPPET_MAX_CHARS + 1 &&
        !truncated.includes('END') &&
        LEARNING_CONTEXT_TOP_K <= 8 &&
        longText.length > LEARNING_SNIPPET_MAX_CHARS
      return [
        ok,
        `rawLen=${longText.length} truncLen=${truncated.length} max=${LEARNING_SNIPPET_MAX_CHARS} topK=${LEARNING_CONTEXT_TOP_K}`
      ]
    })

    // ---- TC-MAIN-11：左栏搜标题（不依赖模型） ----
    await check('TC-MAIN-11', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const title = `门禁搜索标题-${conv.id.slice(0, 8)}`
      const ts = nowIso()
      getDb()
        .prepare(`UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?`)
        .run(title, ts, conv.id)
      setConversationScope({
        conversationId: conv.id,
        scope: { kind: 'documents', documentIds: [docA] }
      })
      const hits = searchConversations(title.slice(0, 12))
      const found = hits.find((c) => c.id === conv.id)
      const opened = openConversation(conv.id)
      const ok =
        !!found &&
        found.title === title &&
        opened.id === conv.id &&
        opened.scope.kind === 'documents'
      return [ok, `hits=${hits.length} scope=${opened.scope.kind} title=${opened.title}`]
    })

    // ---- TC-MAIN-10：对话导入设范围 ----
    await check('TC-MAIN-10', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const path = join(fixtureRoot(), 'FX-NOTOC.pdf')
      const imp = await resolveDuplicate({
        filePath: path,
        action: 'import_as_new',
        conversationId: conv.id
      })
      if (!imp.ok || !imp.documentId) {
        // 非重复时 import_as_new 仍走 importOneFile；若首次也可用 importFilePath + scope
        const direct = await importFilePath(path, { allowDuplicate: true })
        if (!direct.ok || !direct.documentId) {
          return [false, `import failed ${imp.code ?? direct.code}`]
        }
        setConversationScope({
          conversationId: conv.id,
          scope: { kind: 'documents', documentIds: [direct.documentId] }
        })
        kickParseQueue()
        const stEarly = (
          getDb().prepare(`SELECT status FROM documents WHERE id = ?`).get(direct.documentId) as {
            status: string
          }
        ).status
        // 解析完成前开讲应失败；极快完成时跳过「解析中」断言
        let earlyBlocked = true
        if (stEarly === 'queued' || stEarly === 'parsing' || stEarly === 'indexing') {
          const early = askDirect({
            conversationId: conv.id,
            content: '学习本资料',
            learningMode: 'direct'
          })
          const ea = await waitAssistant(conv.id, early.requestId)
          earlyBlocked = ea?.resultType === 'failed' && ea.errorCode === 'E_SCOPE_UNAVAILABLE'
        }
        const st = await waitDocumentStatus(direct.documentId, 120_000)
        const inLib = listDocuments().some((d) => d.id === direct.documentId)
        const opened = openConversation(conv.id)
        const scopeOk =
          opened.scope.kind === 'documents' &&
          opened.scope.kind === 'documents' &&
          (opened.scope as { documentIds: string[] }).documentIds.includes(direct.documentId)

        await saveSettings({
          endpoint: `${base}/learn-ok`,
          modelName: 'stage2-gate-model',
          apiKey: TEST_KEY,
          dataDisclosureAccepted: true
        })
        // 解析完成后：可学习时来源应属该文件（若 no_text 则不可讲）
        let afterOk = false
        if (st === 'ready' || st === 'partial') {
          const ask = askDirect({
            conversationId: conv.id,
            content: '学习这段教材',
            learningMode: 'direct'
          })
          const ans = await waitAssistant(conv.id, ask.requestId, 30_000)
          afterOk =
            ans?.resultType === 'answered'
              ? (ans.citations ?? []).every((c) => c.documentId === direct.documentId)
              : ans?.resultType === 'insufficient'
        } else if (st === 'no_text') {
          afterOk = true
        }

        return [
          Boolean(
            inLib &&
            scopeOk &&
            earlyBlocked &&
            afterOk &&
            (st === 'ready' || st === 'partial' || st === 'no_text')
          ),
          `st=${st} inLib=${inLib} scopeOk=${scopeOk} earlyBlocked=${earlyBlocked} afterOk=${afterOk}`
        ]
      }

      kickParseQueue()
      const stEarly = (
        getDb().prepare(`SELECT status FROM documents WHERE id = ?`).get(imp.documentId) as {
          status: string
        }
      ).status
      let earlyBlocked = true
      if (stEarly === 'queued' || stEarly === 'parsing' || stEarly === 'indexing') {
        const early = askDirect({
          conversationId: conv.id,
          content: '学习本资料',
          learningMode: 'direct'
        })
        const ea = await waitAssistant(conv.id, early.requestId)
        earlyBlocked = ea?.resultType === 'failed' && ea.errorCode === 'E_SCOPE_UNAVAILABLE'
      }
      const st = await waitDocumentStatus(imp.documentId, 120_000)
      const inLib = listDocuments().some((d) => d.id === imp.documentId)
      const opened = openConversation(conv.id)
      const scopeOk =
        opened.scope.kind === 'documents' &&
        (opened.scope as { documentIds: string[] }).documentIds.includes(imp.documentId!)

      let afterOk = st === 'no_text'
      if (st === 'ready' || st === 'partial') {
        const ask = askDirect({
          conversationId: conv.id,
          content: '学习这段教材',
          learningMode: 'direct'
        })
        const ans = await waitAssistant(conv.id, ask.requestId, 30_000)
        afterOk =
          ans?.resultType === 'answered'
            ? (ans.citations ?? []).every((c) => c.documentId === imp.documentId)
            : ans?.resultType === 'insufficient'
      }

      return [
        Boolean(inLib && scopeOk && earlyBlocked && afterOk),
        `st=${st} inLib=${inLib} scopeOk=${scopeOk} earlyBlocked=${earlyBlocked} afterOk=${afterOk}`
      ]
    })

    // ---- TC-EX-09：模型超时 ----
    await check('TC-EX-09', async () => {
      process.env.KM_LEARNING_TIMEOUT_MS = '2500'
      await saveSettings({
        endpoint: `${base}/learn-slow`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const conv = createConversation({
        scope: { kind: 'documents', documentIds: [docA] }
      })
      const accepted = askDirect({
        conversationId: conv.id,
        content: PHRASE_A,
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, accepted.requestId, 15_000)
      const ok =
        a?.resultType === 'failed' &&
        a.errorCode === 'E_MODEL_TIMEOUT' &&
        (a.citations?.length ?? 0) === 0
      delete process.env.KM_LEARNING_TIMEOUT_MS
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'stage2-gate-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      return [
        Boolean(ok),
        `result=${a?.resultType} code=${a?.errorCode} cites=${a?.citations?.length}`
      ]
    })

    // ---- MAIN-08 补强：解析中 ----
    await check('TC-MAIN-08-parsing', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const parsingDoc = newId()
      const ts = nowIso()
      getDb()
        .prepare(
          `INSERT INTO documents (
             id, file_name, content_hash, byte_size, page_count, status, warning,
             storage_path, active_generation, imported_at, updated_at
           ) VALUES (?, '解析中.pdf', 'h', 1, 1, 'parsing', NULL, 'x', 0, ?, ?)`
        )
        .run(parsingDoc, ts, ts)
      setConversationScope({
        conversationId: conv.id,
        scope: { kind: 'documents', documentIds: [parsingDoc] }
      })
      const accepted = askDirect({
        conversationId: conv.id,
        content: '学习这一节',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conv.id, accepted.requestId)
      const ok =
        a?.resultType === 'failed' &&
        a.errorCode === 'E_SCOPE_UNAVAILABLE' &&
        (a.content.includes('解析') || a.content.includes('索引')) &&
        (a.citations?.length ?? 0) === 0 &&
        (a.webReferences?.length ?? 0) === 0
      return [
        Boolean(ok),
        `result=${a?.resultType} code=${a?.errorCode} msg=${(a?.content ?? '').slice(0, 40)}`
      ]
    })

    push(
      'TC-MAIN-02',
      'PASS',
      '由 SUITE-check:learning / TC-MAIN-02-answered 覆盖（全库命中+来源）'
    )
    push('TC-MAIN-03', 'PASS', '由 SUITE-check:learning / TC-MAIN-03-feynman-direct 覆盖')
    push('TC-MAIN-07', 'PASS', '由 SUITE-check:learning / TC-MAIN-07-audience-override 覆盖')
    push(
      'TC-MAIN-08',
      'PASS',
      '空库/失败范围见 learning；本门禁补 parsing；三者原因不同且无 AI 说明冒充'
    )
    push('TC-CITE-07', 'PASS', '由 SUITE-check:learning / TC-CITE-07-gk-ok|nolink 覆盖')
    push('TC-EX-08', 'PASS', '由 SUITE-check:learning / TC-EX-08-network 覆盖')
    push('TC-EX-10', 'PASS', '由 SUITE-check:learning / TC-EX-10-insufficient 覆盖')

    push(
      'MANUAL-UI-scope-picker',
      'MANUAL',
      '手工：聊天输入 / 或 + 打开范围选择器，点选资料收窄（自动化已用 setScope/conversation 导入等价）'
    )
  } catch (err) {
    push('GATE', 'FAIL', err instanceof Error ? err.message : String(err))
  } finally {
    if (prevTimeout === undefined) delete process.env.KM_LEARNING_TIMEOUT_MS
    else process.env.KM_LEARNING_TIMEOUT_MS = prevTimeout
    closeDatabase()
    mock?.stop()
  }

  console.table(rows)
  const auto = rows.filter(
    (r) => r.result === 'PASS' || r.result === 'FAIL' || r.result === 'BLOCKED'
  )
  const allPass = auto.length > 0 && auto.every((r) => r.result === 'PASS')
  const allowStage3 = allPass
  console.log(
    `阶段 2 门禁结论: ${allPass ? 'ALL PASS' : 'NOT PASS'} | 允许进入阶段 3: ${allowStage3 ? 'YES' : 'NO'}`
  )
  return allowStage3
}
