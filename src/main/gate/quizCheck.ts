/**
 * 阶段 3 第二刀：练习自检（TC-QUIZ-01～05、08；TC-MAIN-05；TC-QUIZ-06 占位）
 */
import { spawn, type ChildProcess } from 'child_process'
import { app } from 'electron'
import { join } from 'path'
import { openDatabase, getDb } from '../db/connection'
import { upsertChunkFts } from '../db/ftsSync'
import { newId, nowIso } from '../db/ids'
import {
  checkPracticeCandidates,
  parsePracticeQuizOutput,
  type RawPracticeCandidate
} from '../ai/parsePracticeQuiz'
import { PRACTICE_SOURCE_LABEL } from '../../shared/ipc'
import { createConversation } from '../services/conversationService'
import { listNeedReview } from '../services/needReviewService'
import {
  applyCheckedCandidatesToSet,
  createPracticeSetShell,
  generatePractice,
  getPractice,
  pickPrimaryDocumentId,
  submitPracticeAnswer
} from '../services/practiceService'
import { saveSettings } from '../services/settingsService'
import type { RetrievalHitDto } from '../../shared/ipc'

const TEST_KEY = 'sk-TEST-QUIZ-0000'
const CHUNK_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CHUNK_ID_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef'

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

function seedDoc(opts?: {
  documentId?: string
  chunkId?: string
  fileName?: string
}): { documentId: string; chunkId: string; conversationId: string } {
  const db = getDb()
  const documentId = opts?.documentId ?? newId()
  const chapterId = newId()
  const chunkId = opts?.chunkId ?? CHUNK_ID
  const ts = nowIso()
  const fileName = opts?.fileName ?? '高中物理必修一.pdf'
  const text =
    '牛顿第二定律：物体加速度与合外力成正比，与质量成反比。公式可写成 F=ma。'
  db.transaction(() => {
    db.prepare(
      `INSERT INTO documents (
         id, file_name, content_hash, byte_size, page_count, status, warning,
         storage_path, active_generation, imported_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'ready', NULL, ?, 1, ?, ?)`
    ).run(documentId, fileName, `hash-${documentId}`, 1000, 10, `files/${documentId}/x.pdf`, ts, ts)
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
  return { documentId, chunkId, conversationId: conversation.id }
}

function makeHit(documentId: string, chunkId: string, fileName: string): RetrievalHitDto {
  return {
    chunkId,
    documentId,
    chapterId: null,
    pageStart: 2,
    pageEnd: 3,
    text: '牛顿第二定律片段',
    fileName
  }
}

export async function runQuizCheck(userData: string): Promise<boolean> {
  void userData
  openDatabase()
  process.env.KM_LEARNING_TIMEOUT_MS = '20000'

  await check('schema-v7', async () => {
    const ver = getDb().pragma('user_version', { simple: true }) as number
    const table = getDb()
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='practice_sets'`)
      .get() as { name: string } | undefined
    return [ver >= 7 && Boolean(table), `user_version=${ver} practice_sets=${table?.name}`]
  })

  await check('unit-pick-primary-document', async () => {
    const hits: RetrievalHitDto[] = [
      makeHit('doc-b', 'c1', 'b.pdf'),
      makeHit('doc-a', 'c2', 'a.pdf'),
      makeHit('doc-a', 'c3', 'a.pdf'),
      makeHit('doc-b', 'c4', 'b.pdf')
    ]
    const tied = pickPrimaryDocumentId(hits, null)
    // a 与 b 各 2；并列取字典序最小 → doc-a
    const scoped = pickPrimaryDocumentId(hits, ['doc-b'])
    return [tied === 'doc-a' && scoped === 'doc-b', `tied=${tied} scoped=${scoped}`]
  })

  await check('TC-QUIZ-01-basic-check-discard', async () => {
    const allowed = new Set([CHUNK_ID])
    const candidates: RawPracticeCandidate[] = [
      {
        type: 'single',
        stem: '',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
        explanation: null,
        knowledgePoint: null,
        chunkId: CHUNK_ID
      },
      {
        type: 'single',
        stem: '双正确语义用错误 index 表达',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 9,
        explanation: null,
        knowledgePoint: null,
        chunkId: CHUNK_ID
      },
      {
        type: 'single',
        stem: '无片段',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
        explanation: null,
        knowledgePoint: null,
        chunkId: 'missing-chunk'
      },
      {
        type: 'single',
        stem: '好题',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 1,
        explanation: 'ok',
        knowledgePoint: 'kp',
        chunkId: CHUNK_ID
      }
    ]
    const checked = checkPracticeCandidates(candidates, allowed)
    const shown = checked.filter((c) => c.checkStatus === 'shown')
    const discarded = checked.filter((c) => c.checkStatus === 'discarded')
    return [
      shown.length === 1 && discarded.length === 3,
      `shown=${shown.length} discarded=${discarded.map((d) => d.discardReason).join(',')}`
    ]
  })

  await check('TC-QUIZ-02-partial-pass-note', async () => {
    const { documentId, chunkId, conversationId } = seedDoc({ chunkId: newId() })
    const setId = createPracticeSetShell({
      conversationId,
      documentId,
      count: 5
    })
    const hits = [makeHit(documentId, chunkId, '高中物理必修一.pdf')]
    const candidates: RawPracticeCandidate[] = [
      {
        type: 'single',
        stem: '题1',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
        explanation: 'e',
        knowledgePoint: 'p1',
        chunkId
      },
      {
        type: 'single',
        stem: '题2',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 1,
        explanation: 'e',
        knowledgePoint: 'p2',
        chunkId
      },
      {
        type: 'single',
        stem: '',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
        explanation: null,
        knowledgePoint: null,
        chunkId
      }
    ]
    const set = applyCheckedCandidatesToSet(setId, documentId, hits, candidates, 5)
    const ok =
      set.actualCount === 2 &&
      Boolean(set.countNote?.includes('请求 5')) &&
      Boolean(set.countNote?.includes('现有 2')) &&
      set.status === 'ready'
    return [ok, `actual=${set.actualCount} note=${set.countNote} status=${set.status}`]
  })

  await check('TC-QUIZ-03-all-discarded-no-answer-page', async () => {
    const { documentId, chunkId, conversationId } = seedDoc({ chunkId: newId() })
    const setId = createPracticeSetShell({ conversationId, documentId, count: 3 })
    const hits = [makeHit(documentId, chunkId, '高中物理必修一.pdf')]
    const candidates: RawPracticeCandidate[] = [
      {
        type: 'single',
        stem: '',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 0,
        explanation: null,
        knowledgePoint: null,
        chunkId
      },
      {
        type: 'single',
        stem: '坏',
        options: ['A', 'B'],
        correctIndex: 0,
        explanation: null,
        knowledgePoint: null,
        chunkId
      }
    ]
    const set = applyCheckedCandidatesToSet(setId, documentId, hits, candidates, 3)
    const ok = set.status === 'failed' && set.actualCount === 0 && Boolean(set.failReason)
    return [ok, `status=${set.status} actual=${set.actualCount} reason=${set.failReason}`]
  })

  const mock = await startMock(CHUNK_ID)
  try {
    await saveSettings({
      endpoint: `http://127.0.0.1:${mock.port}/learn-ok`,
      modelName: 'mock-quiz',
      apiKey: TEST_KEY,
      dataDisclosureAccepted: true
    })

    await check('TC-QUIZ-08-no-forbidden-labels', async () => {
      const { conversationId } = seedDoc({ chunkId: CHUNK_ID })
      const set = await generatePractice({
        conversationId,
        count: 5,
        knowledgePoint: '牛顿第二定律'
      })
      const blob = JSON.stringify(set)
      const forbidden = ['AI 出题', '已核验的网络内容', '教材原题', '成绩单', 'http://', 'https://']
      const hit = forbidden.filter((f) => blob.includes(f))
      const allLabeled = set.questions
        .filter((q) => q.checkStatus === 'shown')
        .every((q) => q.sourceLabel === PRACTICE_SOURCE_LABEL)
      return [
        hit.length === 0 && allLabeled && set.actualCount > 0,
        `forbiddenHits=${hit.join('|') || 'none'} shown=${set.actualCount} labeled=${allLabeled}`
      ]
    })

    await check('TC-MAIN-05-generate-wrong-need-review', async () => {
      const before = listNeedReview().length
      const seeded = seedDoc({ chunkId: CHUNK_ID_B, fileName: '练习教材.pdf' })
      const set = await generatePractice({
        conversationId: seeded.conversationId,
        count: 5,
        knowledgePoint: '牛顿第二定律'
      })
      if (set.status === 'failed' || set.actualCount === 0) {
        return [false, `generate failed: ${set.failReason}`]
      }
      const single = set.questions.find((q) => q.type === 'single' && q.correctIndex != null)
      if (!single) return [false, 'no single question']
      const wrongIndex = single.correctIndex === 0 ? 1 : 0
      const submitted = await submitPracticeAnswer({
        questionId: single.id,
        answer: { selectedIndex: wrongIndex }
      })
      const nr = listNeedReview()
      const added = nr.some(
        (i) => i.sourceType === 'quiz' && i.conversationId === seeded.conversationId
      )
      const ok =
        submitted.attempt.result === 'wrong' &&
        submitted.question.sourceLabel === PRACTICE_SOURCE_LABEL &&
        added &&
        nr.length >= before + 1
      return [
        ok,
        `result=${submitted.attempt.result} needReview=${added} label=${submitted.question.sourceLabel}`
      ]
    })

    await check('TC-QUIZ-04-single-copy', async () => {
      const seeded = seedDoc({ chunkId: newId() })
      const setId = createPracticeSetShell({
        conversationId: seeded.conversationId,
        documentId: seeded.documentId,
        count: 3
      })
      const hits = [makeHit(seeded.documentId, seeded.chunkId, '高中物理必修一.pdf')]
      applyCheckedCandidatesToSet(
        setId,
        seeded.documentId,
        hits,
        [
          {
            type: 'single',
            stem: '对错文案题',
            options: ['对', '错', '不确定', '无关'],
            correctIndex: 0,
            explanation: '解析',
            knowledgePoint: '文案',
            chunkId: seeded.chunkId
          }
        ],
        3
      )
      const set = getPractice({ setId })
      const q = set.questions[0]!
      const wrong = await submitPracticeAnswer({
        questionId: q.id,
        answer: { selectedIndex: 1 }
      })
      // 第二题再测答对：再插一题
      const setId2 = createPracticeSetShell({
        conversationId: seeded.conversationId,
        documentId: seeded.documentId,
        count: 3
      })
      applyCheckedCandidatesToSet(
        setId2,
        seeded.documentId,
        hits,
        [
          {
            type: 'single',
            stem: '答对题',
            options: ['A', 'B', 'C', 'D'],
            correctIndex: 2,
            explanation: 'e',
            knowledgePoint: 'k',
            chunkId: seeded.chunkId
          }
        ],
        3
      )
      const q2 = getPractice({ setId: setId2 }).questions[0]!
      const right = await submitPracticeAnswer({
        questionId: q2.id,
        answer: { selectedIndex: 2 }
      })
      const noMastered =
        !JSON.stringify(wrong).includes('已掌握') && !JSON.stringify(right).includes('已掌握')
      return [
        wrong.attempt.result === 'wrong' &&
          right.attempt.result === 'correct' &&
          noMastered,
        `wrong=${wrong.attempt.result} right=${right.attempt.result}`
      ]
    })

    await check('TC-QUIZ-05-short-no-percent', async () => {
      const seeded = seedDoc({ chunkId: newId() })
      // 需要 mock 能引用该 chunk：把 chunk 文本带 id 进 prompt，mock 从 body 抽 id
      const setId = createPracticeSetShell({
        conversationId: seeded.conversationId,
        documentId: seeded.documentId,
        count: 3
      })
      const hits = [makeHit(seeded.documentId, seeded.chunkId, '高中物理必修一.pdf')]
      applyCheckedCandidatesToSet(
        setId,
        seeded.documentId,
        hits,
        [
          {
            type: 'short',
            stem: '简述牛顿第二定律',
            options: null,
            correctIndex: null,
            explanation: null,
            knowledgePoint: '第二定律',
            chunkId: seeded.chunkId
          }
        ],
        3
      )
      const q = getPractice({ setId }).questions[0]!
      const submitted = await submitPracticeAnswer({
        questionId: q.id,
        answer: { text: '力和加速度有关，但没提质量' }
      })
      const blob = JSON.stringify(submitted)
      const hasPercent = /\d+\s*%|正确率|百分/.test(blob)
      const ok =
        submitted.attempt.result === 'received_feedback' &&
        !hasPercent &&
        (submitted.attempt.feedback == null ||
          Boolean(submitted.attempt.feedback.disclaimer))
      return [
        ok,
        `result=${submitted.attempt.result} percent=${hasPercent} feedback=${Boolean(submitted.attempt.feedback)}`
      ]
    })

    await check('TC-QUIZ-06-review-entry-ready', async () => {
      // 真回顾见 check:review；此处回归确认 quiz 错题已写入 need_review
      const items = listNeedReview().filter((i) => i.sourceType === 'quiz')
      return [items.length >= 1, `quizNeedReview=${items.length}`]
    })

    await check('unit-parse-quiz-json', async () => {
      const raw = JSON.stringify({
        questions: [
          {
            type: 'single',
            stem: 's',
            options: ['a', 'b', 'c', 'd'],
            correct_index: 1,
            chunk_id: CHUNK_ID
          }
        ]
      })
      const parsed = parsePracticeQuizOutput(raw)
      return [parsed.length === 1 && parsed[0]!.correctIndex === 1, `n=${parsed.length}`]
    })
  } finally {
    mock.stop()
  }

  const failed = rows.filter((r) => r.result === 'FAIL')
  console.log('--- quiz check summary ---')
  for (const r of rows) console.log(`${r.result} ${r.id} ${r.note}`)
  console.log(failed.length ? `FAILED ${failed.length}/${rows.length}` : `ALL PASS ${rows.length}`)
  return failed.length === 0
}
