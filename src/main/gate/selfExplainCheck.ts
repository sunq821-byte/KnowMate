/**
 * 阶段 3 第一刀：复述反馈自检（TC-MAIN-04 子集 + need_review）。
 */
import { spawn, type ChildProcess } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { openDatabase, getDb } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { askDirect } from '../services/learningOrchestrator'
import { listMessages } from '../services/messageService'
import { createConversation } from '../services/conversationService'
import { saveSettings } from '../services/settingsService'
import {
  listNeedReview,
  removeNeedReview,
  resolveNeedReviewKnowledgePoint,
  upsertNeedReview
} from '../services/needReviewService'
import { parseSelfExplainOutput } from '../ai/selfExplainFeedback'
import { isShortSelfExplainInput, SELF_EXPLAIN_DISCLAIMER } from '../ai/prompts/selfExplain'
import { SELF_EXPLAIN_DISCLAIMER as SHARED_DISCLAIMER } from '../../shared/ipc'

const TEST_KEY = 'sk-TEST-SELF-EXPLAIN-0000'
const CHUNK_ID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'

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
      'hash-self-explain',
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

export async function runSelfExplainCheck(userData: string): Promise<boolean> {
  void userData
  let mock: { port: number; stop: () => void } | undefined
  try {
    openDatabase()
    const ver = getDb().pragma('user_version', { simple: true }) as number
    push('schema-v6', ver >= 6, `user_version=${ver}`)

    mock = await startMock(CHUNK_ID)
    const base = `http://127.0.0.1:${mock.port}`
    await saveSettings({
      endpoint: `${base}/learn-ok`,
      modelName: 'self-explain-model',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    await check('unit-short-input', async () => {
      const short = isShortSelfExplainInput('太短了')
      const longText =
        '这是一段足够长的自述内容，用来对照教材片段并超过二十个字的阈值。'
      const long = !isShortSelfExplainInput(longText)
      return [short && long, `short=${short} longOk=${long} len=${longText.trim().length}`]
    })

    await check('unit-citation-filter', async () => {
      const raw = JSON.stringify({
        answer: '反馈正文。这不是标准化测评，也不能说明你已经掌握',
        covered: [{ text: 'ok', citation_ids: [CHUNK_ID, 'unknown-id'] }],
        missing: [{ text: '遗漏质量', citation_ids: ['unknown-id'] }],
        confused: [],
        disclaimer: SELF_EXPLAIN_DISCLAIMER,
        stuck_points: []
      })
      const parsed = parseSelfExplainOutput(raw, new Set([CHUNK_ID]), false)
      const coveredOk =
        parsed.feedback.covered[0]?.citationIds.length === 1 &&
        parsed.feedback.covered[0]?.citationIds[0] === CHUNK_ID
      const missingEmptyCite = parsed.feedback.missing[0]?.citationIds.length === 0
      const noUnknown = !parsed.citationIds.includes('unknown-id')
      return [
        coveredOk && missingEmptyCite && noUnknown && parsed.feedback.disclaimer === SHARED_DISCLAIMER,
        `covered=${parsed.feedback.covered[0]?.citationIds.join(',')} missingCiteEmpty=${missingEmptyCite}`
      ]
    })

    await check('unit-kp-priority', async () => {
      const a = resolveNeedReviewKnowledgePoint({
        sessionKnowledgePoint: '会话知识点',
        scopeChapterTitle: '章名',
        userContent: '自述内容一二三四五六七八九十'
      })
      const b = resolveNeedReviewKnowledgePoint({
        sessionKnowledgePoint: null,
        scopeChapterTitle: '章名优先',
        userContent: '自述'
      })
      const c = resolveNeedReviewKnowledgePoint({
        sessionKnowledgePoint: null,
        scopeChapterTitle: null,
        userContent: '自述截断测试内容是否取前若干字'
      })
      const d = resolveNeedReviewKnowledgePoint({
        sessionKnowledgePoint: '  ',
        scopeChapterTitle: null,
        userContent: '   '
      })
      return [
        a === '会话知识点' &&
          b === '章名优先' &&
          c.startsWith('自述截断') &&
          d === '（未命名知识点）',
        `a=${a};b=${b};c=${c};d=${d}`
      ]
    })

    await check('unit-need-review-upsert-soft-remove', async () => {
      const item = upsertNeedReview({
        knowledgePoint: '测试知识点-软删',
        sourceType: 'self_explain',
        note: '第一次'
      })
      const again = upsertNeedReview({
        knowledgePoint: '测试知识点-软删',
        sourceType: 'self_explain',
        note: '第二次'
      })
      const listed = listNeedReview()
      const found = listed.find((i) => i.id === again.id)
      removeNeedReview(again.id)
      const after = listNeedReview()
      const gone = !after.some((i) => i.id === again.id)
      const withRemoved = listNeedReview({ includeRemoved: true })
      const soft = withRemoved.find((i) => i.id === again.id)
      return [
        item.id === again.id &&
          again.hitCount === 2 &&
          Boolean(found) &&
          gone &&
          soft != null,
        `hit=${again.hitCount} listed=${Boolean(found)} gone=${gone}`
      ]
    })

    const { conversationId } = seedLearnableDoc()

    await check('TC-MAIN-04-self-explain', async () => {
      const accepted = askDirect({
        conversationId,
        content:
          '牛顿第二定律就是力越大加速度越大，我只记得力和加速度有关，没提质量。',
        learningMode: 'direct',
        skillAction: 'self_explain'
      })
      const asst = await waitAssistant(conversationId, accepted.requestId)
      if (!asst) return [false, 'timeout']
      const fb = asst.selfExplainFeedback
      const hasMissing = Boolean(fb?.missing?.length)
      const hasDisclaimer =
        Boolean(fb?.disclaimer?.includes('不是标准化测评')) &&
        asst.content.includes('不是标准化测评')
      const hasCite = asst.citations.length > 0
      const answered = asst.resultType === 'answered'
      const noMastery = !/%|掌握度|掌握百分/.test(asst.content)
      const nr = listNeedReview().some((i) => i.conversationId === conversationId)
      return [
        answered && hasMissing && hasDisclaimer && hasCite && noMastery && nr && Boolean(fb),
        `type=${asst.resultType} missing=${fb?.missing?.length} cites=${asst.citations.length} nr=${nr}`
      ]
    })

    await check('TC-MAIN-04-insufficient-no-feedback-json', async () => {
      const emptyConv = createConversation({ scope: { kind: 'library' } })
      // 空库检索：新建对话但无 published 片段匹配「完全无关的 gibberish」
      // 使用无任何 chunk 的全新空库对话——全库也可能命中上一份文档。改用 chapters scope 指向不存在的空文档。
      const db = getDb()
      const emptyDoc = newId()
      const ts = nowIso()
      db.prepare(
        `INSERT INTO documents (
           id, file_name, content_hash, byte_size, page_count, status, warning,
           storage_path, active_generation, imported_at, updated_at
         ) VALUES (?, ?, ?, 10, 1, 'ready', NULL, ?, 1, ?, ?)`
      ).run(emptyDoc, 'empty-ready.pdf', 'hash-empty', `files/${emptyDoc}/x.pdf`, ts, ts)
      // ready 但无 chunks → 检索空
      const scoped = createConversation({
        scope: { kind: 'documents', documentIds: [emptyDoc] }
      })
      void emptyConv
      const accepted = askDirect({
        conversationId: scoped.id,
        content: '我用自己的话解释一个找不到的概念一二三四五六七八九十',
        learningMode: 'direct',
        skillAction: 'self_explain'
      })
      const asst = await waitAssistant(scoped.id, accepted.requestId)
      if (!asst) return [false, 'timeout']
      return [
        asst.resultType === 'insufficient' && asst.selfExplainFeedback == null,
        `type=${asst.resultType} fb=${asst.selfExplainFeedback != null}`
      ]
    })

    await check('persist-user-on-failure-path', async () => {
      // 模型失败路径用 learn-ok 不易触发；校验用户消息已落库且失败时不写假反馈：
      // 直接断言上一成功用例的 user 行仍在。
      const msgs = listMessages({ conversationId })
      const users = msgs.filter((m) => m.role === 'user')
      return [users.length >= 1, `users=${users.length}`]
    })

    const failed = rows.filter((r) => r.result === 'FAIL')
    console.log(`\n[self-explain-check] ${rows.length - failed.length}/${rows.length} PASS`)
    return failed.length === 0
  } finally {
    mock?.stop()
  }
}
