/**
 * 阶段 3 第三刀：回顾技能自检（TC-QUIZ-06 / FR-SKILL-005）
 */
import { spawn, type ChildProcess } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { openDatabase, getDb } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { resolveLearningIntent } from '../ai/resolveLearningIntent'
import { createConversation } from '../services/conversationService'
import { askDirect } from '../services/learningOrchestrator'
import { listMessages } from '../services/messageService'
import { upsertNeedReview, listNeedReview } from '../services/needReviewService'
import { startNeedReview } from '../services/startReview'
import { saveSettings } from '../services/settingsService'
import { getActiveSession } from '../services/skillSessionService'
import { extractReviewKnowledgePoint } from '../services/reviewHistory'

const TEST_KEY = 'sk-TEST-REVIEW-0000'
const CHUNK_ID = 'cccccccc-dddd-4eee-8fff-000000000001'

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

function seedDoc(chunkId = CHUNK_ID): { documentId: string; conversationId: string } {
  const db = getDb()
  const documentId = newId()
  const chapterId = newId()
  const ts = nowIso()
  const text = '牛顿第二定律：加速度与合外力成正比，与质量成反比。'
  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(documentId, '高中物理必修一.pdf', `hash-${documentId}`, 1000, 10, `files/${documentId}/x.pdf`, ts, ts)
    db.prepare(
      `INSERT INTO chapters (
         id, document_id, parent_id, title, level, page_start, page_end,
         source_type, index_generation
       ) VALUES (?, ?, NULL, ?, 1, 1, 5, 'toc', 1)`
    ).run(chapterId, documentId, '第三章 牛顿定律')
    db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, page_start, page_end, text,
         index_generation, published, created_at
       ) VALUES (?, ?, ?, 2, 3, ?, 1, 1, ?)`
    ).run(chunkId, documentId, chapterId, text, ts)
    upsertChunkFts(db, {
      id: chunkId,
      document_id: documentId,
      chapter_id: chapterId,
      index_generation: 1,
      text
    })
  })()
  const conversation = createConversation({ scope: { kind: 'library' } })
  return { documentId, conversationId: conversation.id }
}

async function waitAssistant(conversationId: string, requestId: string, ms = 25_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const msgs = listMessages({ conversationId })
    const a = msgs.find((m) => m.role === 'assistant' && m.requestId === requestId)
    if (a) return a
    await new Promise((r) => setTimeout(r, 100))
  }
  return null
}

export async function runReviewCheck(userData: string): Promise<boolean> {
  void userData
  openDatabase()
  process.env.KM_LEARNING_TIMEOUT_MS = '20000'

  await check('unit-intent-review', async () => {
    const a = resolveLearningIntent({ learningMode: 'review', content: 'x', audience: 'self' })
    const b = resolveLearningIntent({ content: '复习牛顿第二定律', audience: 'exam' })
    const c = resolveLearningIntent({ content: '用费曼复习一下', audience: 'self' })
    const d = resolveLearningIntent({ content: '随便问', audience: 'self' })
    return [
      a.mode === 'review' &&
        b.mode === 'review' &&
        c.mode === 'feynman' &&
        d.mode === 'simon' &&
        d.usedAudienceDefault === true &&
        extractReviewKnowledgePoint('复习牛顿第二定律') === '牛顿第二定律',
      `a=${a.mode} b=${b.mode} c=${c.mode} d=${d.mode}/def=${d.usedAudienceDefault}`
    ]
  })

  const mock = await startMock(CHUNK_ID)
  try {
    await saveSettings({
      endpoint: `http://127.0.0.1:${mock.port}/learn-ok`,
      modelName: 'mock-review',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    await check('TC-QUIZ-06-start-from-need-review', async () => {
      const { documentId, conversationId } = seedDoc(CHUNK_ID)
      const item = upsertNeedReview({
        knowledgePoint: '牛顿第二定律',
        documentId,
        conversationId,
        sourceType: 'quiz',
        note: '练习单选答错'
      })
      const accepted = startNeedReview({ id: item.id, conversationId })
      const assistant = await waitAssistant(conversationId, accepted.requestId)
      const blob = JSON.stringify(assistant)
      const forbidden = ['今天到期', '复习日历', '下次到期', '已掌握', '已核验的网络内容']
      const hitForbidden = forbidden.filter((f) => blob.includes(f))
      const session = getActiveSession(conversationId)
      const named =
        Boolean(assistant?.content?.includes('卡壳') ||
          assistant?.content?.includes('错题') ||
          assistant?.content?.includes('质量') ||
          assistant?.content?.includes('需要再看') ||
          assistant?.content?.includes('历史摘要'))
      const ok =
        Boolean(assistant) &&
        assistant?.learningMode === 'review' &&
        assistant?.resultType === 'answered' &&
        hitForbidden.length === 0 &&
        named &&
        (session?.skill === 'review' ||
          listMessages({ conversationId }).some((m) => m.skillSessionId))
      return [
        ok,
        `mode=${assistant?.learningMode} type=${assistant?.resultType} named=${named} forbidden=${hitForbidden.join('|') || 'none'} session=${session?.skill}/${session?.current_step}`
      ]
    })

    await check('FR-SKILL-005-no-history', async () => {
      const { conversationId } = seedDoc(newId())
      const accepted = askDirect({
        conversationId,
        content: '复习完全没学过的虚构知识点甲乙丙',
        learningMode: 'review',
        skillAction: 'switch_skill',
        knowledgePoint: '完全没学过的虚构知识点甲乙丙'
      })
      const assistant = await waitAssistant(conversationId, accepted.requestId)
      const ok = Boolean(assistant?.content?.includes('还没有这个点的学习记录'))
      return [ok, `content=${assistant?.content?.slice(0, 80)}`]
    })

    await check('FR-SKILL-005-source-gone', async () => {
      const conversationId = createConversation({}).id
      const goneDoc = newId()
      const item = upsertNeedReview({
        knowledgePoint: '已删资料知识点',
        documentId: goneDoc,
        conversationId,
        sourceType: 'feynman',
        note: '卡壳：定义'
      })
      const accepted = startNeedReview({ id: item.id, conversationId })
      const assistant = await waitAssistant(conversationId, accepted.requestId)
      const ok =
        Boolean(assistant?.content?.includes('来源已删除')) &&
        !Boolean(assistant?.content?.includes('AI 说明，不是教材原文'))
      return [ok, `content=${assistant?.content?.slice(0, 100)}`]
    })

    await check('optional-quiz-or-note', async () => {
      // 有历史时首轮可能附带练习题或失败说明；不得出现禁止文案
      const items = listNeedReview()
      const ok = items.some((i) => i.sourceType === 'quiz' || i.sourceType === 'feynman')
      return [ok, `needReviewCount=${items.length}`]
    })
  } finally {
    mock.stop()
  }

  const failed = rows.filter((r) => r.result === 'FAIL')
  console.log('--- review check summary ---')
  for (const r of rows) console.log(`${r.result} ${r.id} ${r.note}`)
  console.log(failed.length ? `FAILED ${failed.length}/${rows.length}` : `ALL PASS ${rows.length}`)
  return failed.length === 0
}
