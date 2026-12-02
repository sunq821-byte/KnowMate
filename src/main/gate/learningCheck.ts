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
import { WEB_REFERENCE_LABEL } from '../../shared/ipc'
import { askDirect, cancelLearning } from '../services/learningOrchestrator'
import {
  insertAssistantMessage,
  listMessages,
  REPLY_SAVE_FAILED_CODE,
  REPLY_SAVE_FAILED_MESSAGE,
  repairOrphanUserMessages
} from '../services/messageService'
import { createConversation, setConversationAudience } from '../services/conversationService'
import { saveSettings, deleteModelKey } from '../services/settingsService'
import { assertAllowedExternalUrl } from '../services/shellService'
import { getActiveSession, listItems } from '../services/skillSessionService'
import { resolveLearningIntent } from '../ai/resolveLearningIntent'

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

    // ---- TC-EX-11：回复落库失败须可见「未保存」，不得伪装成功 ----
    await check('TC-EX-11-reply-save-failed', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      closeDatabase()
      let code = ''
      let msg = ''
      try {
        insertAssistantMessage({
          conversationId: conv.id,
          content: '不应落库的成功假象',
          learningMode: 'direct',
          resultType: 'answered',
          requestId: newId()
        })
      } catch (err) {
        code = (err as { code?: string }).code ?? ''
        msg = err instanceof Error ? err.message : String(err)
      }
      openDatabase()
      const ok = code === REPLY_SAVE_FAILED_CODE && msg.includes(REPLY_SAVE_FAILED_MESSAGE)
      return [ok, `code=${code} msg=${msg}`]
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

    // ---- user_version≥5 / skill_sessions（阶段 3 起可为 6+）----
    await check('DB-v5-skill_sessions', async () => {
      const ver = getDb().pragma('user_version', { simple: true }) as number
      const web = getDb()
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='web_references'`)
        .get() as { name: string } | undefined
      const skill = getDb()
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='skill_sessions'`)
        .get() as { name: string } | undefined
      const items = getDb()
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='skill_session_items'`)
        .get() as { name: string } | undefined
      return [
        ver >= 5 && Boolean(web) && Boolean(skill) && Boolean(items),
        `user_version=${ver} web=${web?.name} skill=${skill?.name} items=${items?.name}`
      ]
    })

    // ---- 意图解析 ----
    await check('INTENT-resolve', async () => {
      const a = resolveLearningIntent({
        content: '学习这一节',
        audience: 'professional'
      })
      const b = resolveLearningIntent({
        content: '用费曼学习法直接告诉我',
        audience: 'professional'
      })
      const reviewOk = resolveLearningIntent({
        learningMode: 'review',
        content: '回顾',
        audience: 'self'
      })
      const reviewFromContent = resolveLearningIntent({
        content: '复习牛顿第二定律',
        audience: 'self'
      })
      const reviewAccepted =
        reviewOk.mode === 'review' && reviewFromContent.mode === 'review'
      return [
        a.mode === 'simon' &&
          a.usedAudienceDefault &&
          a.action === 'continue' &&
          b.mode === 'feynman' &&
          b.action === 'direct_answer' &&
          !b.usedAudienceDefault &&
          reviewAccepted,
        `a=${a.mode}/${a.action}/def=${a.usedAudienceDefault} b=${b.mode}/${b.action} review=${reviewAccepted}`
      ]
    })

    // ---- FR-IDX-003：insufficient 后未要求一般知识 → 不走 AI 说明 ----
    await check('FR-IDX-003-no-auto-gk', async () => {
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      // 避免与种子「第二定律」等词撞上 CJK bigram（如「第二」）
      const acceptedEmpty = askDirect({
        conversationId,
        content: '完全无关的紫麒麟量子舞蹈甲乙丙丁',
        learningMode: 'direct'
      })
      const insuf = await waitAssistant(conversationId, acceptedEmpty.requestId)
      if (insuf?.resultType !== 'insufficient') {
        return [false, `expected insufficient got ${insuf?.resultType}`]
      }
      const acceptedNormal = askDirect({
        conversationId,
        content: '学习牛顿第二定律',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, acceptedNormal.requestId)
      return [
        a?.resultType === 'answered' && (a.webReferences?.length ?? 0) === 0,
        `result=${a?.resultType} webRefs=${a?.webReferences?.length ?? 0}`
      ]
    })

    // ---- TC-CITE-07：明确要求一般知识 + 有效链接 ----
    await check('TC-CITE-07-gk-ok', async () => {
      const acceptedEmpty = askDirect({
        conversationId,
        content: '完全无关的外星文明紫麒麟量子舞蹈甲乙丙丁戊',
        learningMode: 'direct'
      })
      const insuf = await waitAssistant(conversationId, acceptedEmpty.requestId)
      if (insuf?.resultType !== 'insufficient') {
        return [false, `precondition insufficient failed: ${insuf?.resultType}`]
      }
      await saveSettings({
        endpoint: `${base}/learn-gk-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const accepted = askDirect({
        conversationId,
        content: '用一般知识说说',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, accepted.requestId)
      const noVerifiedClaim = !`${a?.content ?? ''}`.includes('已核验的网络内容')
      const labelsOk = (a?.webReferences ?? []).every((w) => w.label === WEB_REFERENCE_LABEL)
      const ok =
        a?.resultType === 'general_knowledge' &&
        (a.citations?.length ?? 0) === 0 &&
        (a.webReferences?.length ?? 0) >= 1 &&
        a.webReferences.every((w) => /^https?:\/\//i.test(w.url)) &&
        labelsOk &&
        noVerifiedClaim
      return [
        Boolean(ok),
        `result=${a?.resultType} cites=${a?.citations?.length} web=${a?.webReferences?.length} labelOk=${labelsOk}`
      ]
    })

    // ---- TC-CITE-07：无有效链接 → 不展示 general_knowledge ----
    await check('TC-CITE-07-gk-nolink', async () => {
      // 空检索不调模型；先切回 learn-ok 以免干扰后续
      await saveSettings({
        endpoint: `${base}/learn-ok`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const acceptedEmpty = askDirect({
        conversationId,
        content: '完全无关的紫麒麟量子舞蹈己庚辛壬癸',
        learningMode: 'direct'
      })
      const insuf = await waitAssistant(conversationId, acceptedEmpty.requestId)
      if (insuf?.resultType !== 'insufficient') {
        return [false, `precondition insufficient failed: ${insuf?.resultType}`]
      }
      await saveSettings({
        endpoint: `${base}/learn-gk-nolink`,
        modelName: 'learn-model',
        apiKey: TEST_KEY,
        dataDisclosureAccepted: true
      })
      const accepted = askDirect({
        conversationId,
        content: '结合网络用一般知识补充一下',
        learningMode: 'direct'
      })
      const a = await waitAssistant(conversationId, accepted.requestId)
      const ok =
        a?.resultType === 'failed' &&
        (a.webReferences?.length ?? 0) === 0 &&
        (a.citations?.length ?? 0) === 0 &&
        (a.content ?? '').includes('不展示一般知识')
      return [
        Boolean(ok),
        `result=${a?.resultType} web=${a?.webReferences?.length} content=${(a?.content ?? '').slice(0, 40)}`
      ]
    })

    // ---- openExternal：仅 http(s) ----
    await check('SHELL-openExternal-reject', async () => {
      const bad = ['file:///tmp/x', 'javascript:alert(1)', 'data:text/html,hi', '', 'not-a-url']
      const rejects = bad.every((u) => {
        try {
          assertAllowedExternalUrl(u)
          return false
        } catch (err) {
          return (err as { code?: string }).code === 'E_VALIDATION'
        }
      })
      let httpsOk = false
      try {
        httpsOk = assertAllowedExternalUrl('https://example.com/path').startsWith('https://')
      } catch {
        /* keep false */
      }
      return [rejects && httpsOk, `rejects=${rejects} httpsOk=${httpsOk}`]
    })

    await saveSettings({
      endpoint: `${base}/learn-ok`,
      modelName: 'learn-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    // ---- 费曼主路径：对齐 + 请复述 ----
    await check('FR-SKILL-003-feynman-align', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const accepted = askDirect({
        conversationId: conv.id,
        content: '用费曼学习法学习牛顿第二定律',
        learningMode: 'feynman'
      })
      const a = await waitAssistant(conv.id, accepted.requestId)
      const session = getActiveSession(conv.id)
      const invites = /用自己的话|复述/.test(a?.content ?? '')
      const ok =
        a?.resultType === 'answered' &&
        a.learningMode === 'feynman' &&
        (a.citations?.length ?? 0) >= 1 &&
        invites &&
        session?.skill === 'feynman' &&
        session.current_step === 'await_retell'
      return [
        Boolean(ok),
        `result=${a?.resultType} step=${session?.current_step} cites=${a?.citations?.length} invite=${invites}`
      ]
    })

    // ---- TC-MAIN-03：费曼中直接看答案 → 完整讲解；再追问仍有出处 ----
    await check('TC-MAIN-03-feynman-direct', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const first = askDirect({
        conversationId: conv.id,
        content: '用费曼学习法学习牛顿第二定律',
        learningMode: 'feynman'
      })
      const align = await waitAssistant(conv.id, first.requestId)
      if (align?.resultType !== 'answered') {
        return [false, `align failed: ${align?.resultType}`]
      }
      const direct = askDirect({
        conversationId: conv.id,
        content: '直接看答案',
        learningMode: 'feynman',
        skillAction: 'direct_answer'
      })
      const a = await waitAssistant(conv.id, direct.requestId)
      const noRetellAsk = !/请用自己的话/.test(a?.content ?? '')
      const session = getActiveSession(conv.id)
      const follow = askDirect({
        conversationId: conv.id,
        content: '加速度和质量是什么关系？',
        learningMode: 'direct'
      })
      const b = await waitAssistant(conv.id, follow.requestId)
      const ok =
        a?.resultType === 'answered' &&
        (a.citations?.length ?? 0) >= 1 &&
        noRetellAsk &&
        session === null &&
        b?.resultType === 'answered' &&
        (b.citations?.length ?? 0) >= 1
      return [
        Boolean(ok),
        `direct=${a?.resultType} cites=${a?.citations?.length} follow=${b?.resultType} session=${session?.id ?? 'none'}`
      ]
    })

    // ---- 西蒙主路径：知识点列表 + 单点 ----
    await check('FR-SKILL-004-simon-list', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      const accepted = askDirect({
        conversationId: conv.id,
        content: '用西蒙学习法学习这一节',
        learningMode: 'simon'
      })
      const a = await waitAssistant(conv.id, accepted.requestId, 30_000)
      const session = getActiveSession(conv.id)
      const items = session ? listItems(session.id) : []
      const hasAi = items.some((i) => i.sourceType === 'ai_organized')
      const aiLabeled = /AI 整理/.test(a?.content ?? '')
      const ok =
        a?.resultType === 'answered' &&
        a.learningMode === 'simon' &&
        (a.citations?.length ?? 0) >= 1 &&
        items.length >= 2 &&
        items.some((i) => i.itemStatus === 'active') &&
        (!hasAi || aiLabeled) &&
        !/六个月/.test(a?.content ?? '')
      return [
        Boolean(ok),
        `result=${a?.resultType} items=${items.length} active=${items.find((i) => i.itemStatus === 'active')?.title}`
      ]
    })

    // ---- TC-MAIN-07：在职默认西蒙说明；再说费曼+直接告诉我 → 不拆点 ----
    await check('TC-MAIN-07-audience-override', async () => {
      const conv = createConversation({ scope: { kind: 'library' } })
      setConversationAudience({ conversationId: conv.id, audience: 'professional' })
      const first = askDirect({
        conversationId: conv.id,
        content: '学习这一节'
      })
      const a = await waitAssistant(conv.id, first.requestId, 30_000)
      const defaultNote = /未指定学习方法|人群默认/.test(a?.content ?? '')
      const simonOk = a?.learningMode === 'simon' && a.resultType === 'answered' && defaultNote

      const second = askDirect({
        conversationId: conv.id,
        content: '用费曼学习法直接告诉我'
      })
      const b = await waitAssistant(conv.id, second.requestId)
      const noPointList =
        !/points/.test(b?.content ?? '') &&
        !/本次知识点：/.test(b?.content ?? '') &&
        !/先从第/.test(b?.content ?? '')
      const ok =
        simonOk &&
        b?.resultType === 'answered' &&
        b.learningMode === 'feynman' &&
        (b.citations?.length ?? 0) >= 1 &&
        noPointList
      return [
        Boolean(ok),
        `aMode=${a?.learningMode} note=${defaultNote} bMode=${b?.learningMode} cites=${b?.citations?.length} noList=${noPointList}`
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
  console.log('学习自检结论（费曼/西蒙）:', allPass ? 'ALL PASS' : 'NOT PASS')
  return allPass
}
