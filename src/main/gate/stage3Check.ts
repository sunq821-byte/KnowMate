/**
 * 阶段 3 整包门禁：TC-MAIN-04～06、TC-QUIZ-01～08。
 * 各套件以子进程隔离（避免固定 chunk id 冲突）；MAIN-06 本进程关库重开。
 */
import { spawn } from 'child_process'
import { app } from 'electron'
import { closeDatabase, getDb, openDatabase } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import { getDefaultAudience, setDefaultAudience } from '../services/appSettingsService'
import {
  createConversation,
  resolveLastConversationId
} from '../services/conversationService'
import { listDocuments } from '../services/documentService'
import { insertAssistantMessage, insertUserMessage } from '../services/messageService'
import { upsertNeedReview, listNeedReview } from '../services/needReviewService'
import { createPracticeSetShell, listPractice } from '../services/practiceService'
import { createSession } from '../services/skillSessionService'
import { SELF_EXPLAIN_DISCLAIMER } from '../../shared/ipc'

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

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

/** 子进程跑独立门禁开关（各自临时 userData） */
function runChildCheck(flag: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [app.getAppPath(), flag], {
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      process.stdout.write(chunk)
    })
    child.stderr?.on('data', (chunk: string) => {
      process.stderr.write(chunk)
    })
    child.on('error', (err) => {
      console.error(`[stage3-gate] spawn ${flag} failed:`, err)
      resolve(false)
    })
    child.on('exit', (code) => {
      resolve(code === 0)
    })
  })
}

function seedPersistFixtures(): {
  documentId: string
  conversationId: string
  practiceSetId: string
} {
  const db = getDb()
  const documentId = newId()
  const chapterId = newId()
  const chunkId = newId()
  const ts = nowIso()
  const text = '门禁持久化用片段：牛顿第二定律。'
  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(
      documentId,
      'persist-gate.pdf',
      `hash-${documentId}`,
      100,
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
    ).run(chapterId, documentId, '持久化章')
    db.prepare(
      `INSERT INTO chunks (
         id, document_id, chapter_id, page_start, page_end, text,
         index_generation, published, created_at
       ) VALUES (?, ?, ?, 1, 1, ?, 1, 1, ?)`
    ).run(chunkId, documentId, chapterId, text, ts)
    upsertChunkFts(db, {
      id: chunkId,
      document_id: documentId,
      chapter_id: chapterId,
      index_generation: 1,
      text
    })
  })()

  setDefaultAudience('student')
  const conv = createConversation({ scope: { kind: 'library' }, audience: 'exam' })
  const req = newId()
  insertUserMessage({
    conversationId: conv.id,
    content: '自述用于持久化',
    learningMode: 'direct',
    requestId: req
  })
  insertAssistantMessage({
    conversationId: conv.id,
    content: '对照反馈正文',
    learningMode: 'direct',
    resultType: 'answered',
    requestId: req,
    selfExplainFeedback: {
      covered: [{ text: '已覆盖力', citationIds: [] }],
      missing: [{ text: '遗漏质量', citationIds: [] }],
      confused: [],
      disclaimer: SELF_EXPLAIN_DISCLAIMER
    },
    citations: []
  })
  upsertNeedReview({
    knowledgePoint: '持久化知识点',
    documentId,
    conversationId: conv.id,
    sourceType: 'quiz',
    note: '门禁'
  })
  const practiceSetId = createPracticeSetShell({
    conversationId: conv.id,
    documentId,
    count: 5,
    status: 'ready',
    knowledgePoint: '持久化知识点'
  })
  createSession({
    conversationId: conv.id,
    skill: 'review',
    audience: 'exam',
    currentStep: 'completed',
    usedAudienceDefault: false,
    knowledgePoint: '持久化知识点',
    documentId
  })

  return { documentId, conversationId: conv.id, practiceSetId }
}

async function runMain06Persist(): Promise<[boolean, string]> {
  openDatabase()
  const seeded = seedPersistFixtures()
  const before = {
    audience: getDefaultAudience(),
    last: resolveLastConversationId(),
    docs: listDocuments().some((d) => d.id === seeded.documentId),
    needReview: listNeedReview().some((i) => i.knowledgePoint === '持久化知识点'),
    practice: listPractice().some((s) => s.id === seeded.practiceSetId),
    reviewSessions: (
      getDb()
        .prepare(
          `SELECT COUNT(*) AS n FROM skill_sessions WHERE skill='review' AND conversation_id=?`
        )
        .get(seeded.conversationId) as { n: number }
    ).n,
    feedback: (
      getDb()
        .prepare(
          `SELECT COUNT(*) AS n FROM messages
           WHERE conversation_id=? AND self_explain_feedback IS NOT NULL`
        )
        .get(seeded.conversationId) as { n: number }
    ).n,
    convAudience: (
      getDb()
        .prepare(`SELECT audience FROM conversations WHERE id=?`)
        .get(seeded.conversationId) as { audience: string | null }
    ).audience
  }
  closeDatabase()
  openDatabase()
  const after = {
    audience: getDefaultAudience(),
    last: resolveLastConversationId(),
    docs: listDocuments().some((d) => d.id === seeded.documentId),
    needReview: listNeedReview().some((i) => i.knowledgePoint === '持久化知识点'),
    practice: listPractice().some((s) => s.id === seeded.practiceSetId),
    reviewSessions: (
      getDb()
        .prepare(
          `SELECT COUNT(*) AS n FROM skill_sessions WHERE skill='review' AND conversation_id=?`
        )
        .get(seeded.conversationId) as { n: number }
    ).n,
    feedback: (
      getDb()
        .prepare(
          `SELECT COUNT(*) AS n FROM messages
           WHERE conversation_id=? AND self_explain_feedback IS NOT NULL`
        )
        .get(seeded.conversationId) as { n: number }
    ).n,
    convAudience: (
      getDb()
        .prepare(`SELECT audience FROM conversations WHERE id=?`)
        .get(seeded.conversationId) as { audience: string | null }
    ).audience,
    userVersion: getDb().pragma('user_version', { simple: true }) as number
  }
  closeDatabase()

  const ok =
    after.userVersion >= 7 &&
    after.audience === 'student' &&
    after.audience === before.audience &&
    after.docs &&
    after.needReview &&
    after.practice &&
    after.reviewSessions >= 1 &&
    after.feedback >= 1 &&
    after.convAudience === 'exam' &&
    after.last === seeded.conversationId

  return [
    ok,
    `audience=${after.audience} lastOk=${after.last === seeded.conversationId} docs=${after.docs} nr=${after.needReview} practice=${after.practice} reviewSess=${after.reviewSessions} feedback=${after.feedback} convAud=${after.convAudience} v=${after.userVersion}`
  ]
}

export async function runStage3Gate(_userData: string): Promise<boolean> {
  void _userData
  void app.getAppPath()

  console.log('\n======== 阶段 3 门禁：子进程 SUITE check:self-explain ========')
  const selfExplainOk = await runChildCheck('--self-explain-check')
  push(
    'SUITE-check:self-explain',
    selfExplainOk ? 'PASS' : 'FAIL',
    selfExplainOk ? '复述反馈自检全部 PASS（含 TC-MAIN-04）' : 'self-explain 子进程未通过'
  )

  console.log('\n======== 阶段 3 门禁：子进程 SUITE check:quiz ========')
  const quizOk = await runChildCheck('--quiz-check')
  push(
    'SUITE-check:quiz',
    quizOk ? 'PASS' : 'FAIL',
    quizOk
      ? '练习自检全部 PASS（含 QUIZ-01～05/08、MAIN-05）'
      : 'quiz 子进程未通过'
  )

  console.log('\n======== 阶段 3 门禁：子进程 SUITE check:review ========')
  const reviewOk = await runChildCheck('--review-check')
  push(
    'SUITE-check:review',
    reviewOk ? 'PASS' : 'FAIL',
    reviewOk ? '回顾自检全部 PASS（含 TC-QUIZ-06）' : 'review 子进程未通过'
  )

  console.log('\n======== 阶段 3 门禁：子进程 SUITE check:learning（QUIZ-07）========')
  const learningOk = await runChildCheck('--learning-check')
  push(
    'SUITE-check:learning',
    learningOk ? 'PASS' : 'FAIL',
    learningOk
      ? '学习自检全部 PASS（含费曼 direct_answer → TC-QUIZ-07）'
      : 'learning 子进程未通过'
  )

  console.log('\n======== 阶段 3 门禁：TC-MAIN-06 关库重开 ========')
  try {
    const [ok, note] = await runMain06Persist()
    push('TC-MAIN-06', ok ? 'PASS' : 'FAIL', note)
  } catch (err) {
    push('TC-MAIN-06', 'FAIL', err instanceof Error ? err.message : String(err))
  }
  push(
    'MANUAL-TC-MAIN-06-UI',
    'MANUAL',
    '建议抽验：退出应用再打开 → 知识库/人群/上次对话/需要再看/练习仍在（自动化已用关库重开等价）'
  )

  const map = (id: string, suiteOk: boolean, note: string): void => {
    push(id, suiteOk ? 'PASS' : 'FAIL', note)
  }
  map('TC-MAIN-04', selfExplainOk, '由 SUITE-check:self-explain 覆盖')
  map(
    'TC-MAIN-05',
    quizOk,
    '由 SUITE-check:quiz（生成 5 题、答错、need_review、回顾入口）覆盖'
  )
  map('TC-QUIZ-01', quizOk, '由 SUITE-check:quiz / TC-QUIZ-01 覆盖')
  map('TC-QUIZ-02', quizOk, '由 SUITE-check:quiz / TC-QUIZ-02 覆盖')
  map('TC-QUIZ-03', quizOk, '由 SUITE-check:quiz / TC-QUIZ-03 覆盖')
  map('TC-QUIZ-04', quizOk, '由 SUITE-check:quiz / TC-QUIZ-04 覆盖')
  map('TC-QUIZ-05', quizOk, '由 SUITE-check:quiz / TC-QUIZ-05 覆盖')
  map('TC-QUIZ-06', reviewOk, '由 SUITE-check:review / TC-QUIZ-06 覆盖')
  map(
    'TC-QUIZ-07',
    learningOk,
    '由 SUITE-check:learning / TC-MAIN-03-feynman-direct 覆盖'
  )
  map('TC-QUIZ-08', quizOk, '由 SUITE-check:quiz / TC-QUIZ-08 覆盖')

  console.table(rows)
  const auto = rows.filter(
    (r) => r.result === 'PASS' || r.result === 'FAIL' || r.result === 'BLOCKED'
  )
  const allPass = auto.length > 0 && auto.every((r) => r.result === 'PASS')
  const allowStage4 = allPass
  console.log(
    `阶段 3 门禁结论: ${allPass ? 'ALL PASS' : 'NOT PASS'} | 允许进入阶段 4: ${allowStage4 ? 'YES' : 'NO'}`
  )
  return allowStage4
}
