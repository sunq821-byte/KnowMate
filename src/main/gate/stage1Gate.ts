import { app } from 'electron'
import { execFileSync, spawn } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { PDFDocument } from 'pdf-lib'
import { closeDatabase, getDb, openDatabase } from '../db/connection'
import {
  importFilePath,
  listChapters,
  listDocuments,
  reparseDocumentById,
  resolveDuplicate
} from '../services/documentService'
import { extractPdfFromPath } from '../services/pdfExtract'
import { cancelParse, kickParseQueue, startParseService } from '../services/parsePipeline'
import { searchRetrieval } from '../services/retrievalService'
import { getDefaultAudience, setDefaultAudience } from '../services/appSettingsService'
import { isGateTempPath, type GateMode } from './gateMode'
import { runLearningCheck } from './learningCheck'
import { runQuizCheck } from './quizCheck'
import { runReviewCheck } from './reviewCheck'
import { runSelfExplainCheck } from './selfExplainCheck'
import { runSettingsCheck, runSettingsPhaseB } from './settingsCheck'
import { runStage2Gate } from './stage2Check'
import { runStage3Gate } from './stage3Check'
import { runWipeCheck } from './wipeCheck'

type GateResult = 'PASS' | 'FAIL' | 'BLOCKED'

interface GateRow {
  id: string
  result: GateResult
  note: string
}

interface CaseOutcome {
  ok: boolean
  note: string
}

interface GateFixtures {
  largeSize: string
  largePages: string
  slow: string
}

/** 与 scripts/generate-gate-fixtures.mjs 中 SLOW_TOKEN 一致 */
const SLOW_TOKEN = 'slowfixture'
const IN_PROGRESS = ['queued', 'parsing', 'indexing']
const CHILD_READY = 'GATE_CHILD_READY'
const CHILD_RESULT = 'GATE_CHILD_RESULT'

const MANUAL_ITEMS = [
  'TC-MAIN-01：设置页 UI 选择「在校学生」并重启后仍显示（门禁内以 setDefaultAudience 等价代替）'
]

const report: GateRow[] = []

function push(id: string, result: GateResult, note: string): void {
  report.push({ id, result, note })
  console.log(result, id, note)
}

/** 单个用例抛错只记 FAIL，不中断后续用例 */
async function check(id: string, fn: () => Promise<CaseOutcome> | CaseOutcome): Promise<void> {
  try {
    const { ok, note } = await fn()
    push(id, ok ? 'PASS' : 'FAIL', note)
  } catch (err) {
    push(id, 'FAIL', `exception: ${err instanceof Error ? err.message : String(err)}`)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function docStatus(documentId: string): string | undefined {
  const row = getDb().prepare(`SELECT status FROM documents WHERE id = ?`).get(documentId) as
    { status: string } | undefined
  return row?.status
}

async function waitDocumentStatus(documentId: string, timeoutMs: number): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = docStatus(documentId)
    if (st && !IN_PROGRESS.includes(st)) return st
    await sleep(50)
  }
  throw new Error(`timeout waiting document ${documentId}`)
}

/** 轮询到 parsing / indexing；若先到终态则抛错（说明夹具不够慢） */
async function waitInProgress(documentId: string, timeoutMs: number): Promise<string> {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = docStatus(documentId)
    if (st === 'parsing' || st === 'indexing') return st
    if (st && st !== 'queued') throw new Error(`解析在进入 parsing 前已结束：${st}`)
    await sleep(1)
  }
  throw new Error(`timeout waiting parsing ${documentId}`)
}

function count(sql: string, ...params: unknown[]): number {
  return (
    getDb()
      .prepare(sql)
      .get(...params) as { n: number }
  ).n
}

function latestTask(documentId: string): {
  status: string
  error_code: string | null
  failed_pages: string | null
} {
  return getDb()
    .prepare(
      `SELECT status, error_code, failed_pages FROM parse_tasks
       WHERE document_id = ? ORDER BY rowid DESC LIMIT 1`
    )
    .get(documentId) as { status: string; error_code: string | null; failed_pages: string | null }
}

function fixtureRoot(): string {
  return join(app.getAppPath(), 'fixtures', 'pdf')
}

function generateGateFixtures(outDir: string): GateFixtures {
  const script = join(app.getAppPath(), 'scripts', 'generate-gate-fixtures.mjs')
  const out = execFileSync(process.execPath, [script, outDir], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    encoding: 'utf8'
  })
  const last = out.trim().split(/\r?\n/).pop() ?? ''
  return JSON.parse(last) as GateFixtures
}

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

/** 以同一 Electron 可执行文件启动门禁子进程；killOn 出现在 stdout 时强制结束 */
function runGateChild(
  args: string[],
  opts: { killOn?: string; timeoutMs: number }
): Promise<{ stdout: string; code: number | null; killed: boolean }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [app.getAppPath(), ...args], {
      env: childEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let stdout = ''
    let killed = false
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`gate child timeout: ${args.join(' ')}`))
    }, opts.timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (opts.killOn && !killed && stdout.includes(opts.killOn)) {
        killed = true
        // Windows 上为 TerminateProcess：不走任何退出清理，等价「结束进程」
        child.kill('SIGKILL')
      }
    })
    child.stderr.resume()
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolvePromise({ stdout, code, killed })
    })
  })
}

async function caseEx01(fixtures: string, gen: GateFixtures): Promise<void> {
  const cases: Array<{ id: string; path: string; code: string }> = [
    { id: 'TC-EX-01-empty', path: join(fixtures, 'FX-EMPTY.pdf'), code: 'E_FILE_EMPTY' },
    { id: 'TC-EX-01-corrupt', path: join(fixtures, 'FX-CORRUPT.pdf'), code: 'E_FILE_CORRUPT' },
    { id: 'TC-EX-01-encrypt', path: join(fixtures, 'FX-ENCRYPT.pdf'), code: 'E_PDF_ENCRYPTED' },
    { id: 'TC-EX-01-not-pdf', path: join(fixtures, 'not-pdf.txt'), code: 'E_FILE_TYPE' },
    { id: 'TC-EX-01-too-large', path: gen.largeSize, code: 'E_FILE_TOO_LARGE' },
    { id: 'TC-EX-01-too-many-pages', path: gen.largePages, code: 'E_FILE_TOO_MANY_PAGES' }
  ]
  for (const c of cases) {
    await check(c.id, async () => {
      const docsBefore = count(`SELECT COUNT(*) AS n FROM documents`)
      const res = await importFilePath(c.path)
      const docsAfter = count(`SELECT COUNT(*) AS n FROM documents`)
      let extra = ''
      if (c.id === 'TC-EX-01-encrypt') {
        const enc = await PDFDocument.load(readFileSync(c.path), { ignoreEncryption: true })
        extra = ` pdf-lib.isEncrypted=${enc.isEncrypted}`
      }
      return {
        ok: !res.ok && res.code === c.code && docsAfter === docsBefore,
        note: `code=${res.code ?? 'ok'} documents ${docsBefore}->${docsAfter}${extra}`
      }
    })
  }
}

export async function runStage1Gate(root: string): Promise<boolean> {
  const fixtures = fixtureRoot()
  let tocDocumentId: string | undefined

  try {
    openDatabase()
    startParseService()

    const gen = generateGateFixtures(join(root, 'gen'))
    console.log('[gate] 生成夹具目录', join(root, 'gen'))

    await caseEx01(fixtures, gen)

    await check('TC-MAIN-01', async () => {
      // 等价代替：设置页 UI 选人群改为直接调用 Main 服务；UI 步骤见手工项
      setDefaultAudience('student')
      const outline = (await extractPdfFromPath(join(fixtures, 'FX-TOC.pdf'))).outline.length
      const imp = await importFilePath(join(fixtures, 'FX-TOC.pdf'))
      kickParseQueue()
      if (!imp.ok || !imp.documentId) return { ok: false, note: `import ${imp.code}` }
      tocDocumentId = imp.documentId
      const st = await waitDocumentStatus(imp.documentId, 120_000)
      const chs = listChapters(imp.documentId)
      const allToc = chs.length >= 3 && chs.every((c) => c.sourceType === 'toc')
      const inLibrary = listDocuments().some((d) => d.id === imp.documentId)
      const workspaces = count(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%workspace%'`
      )
      const aud = getDefaultAudience()
      const hits = searchRetrieval({ query: '牛顿' }).hits.filter(
        (h) => h.documentId === imp.documentId
      ).length
      return {
        ok:
          outline >= 3 &&
          st === 'ready' &&
          allToc &&
          inLibrary &&
          workspaces === 0 &&
          aud === 'student' &&
          hits > 0,
        note: `outline=${outline} status=${st} chapters=${chs.length} allToc=${allToc} inLibrary=${inLibrary} workspaceTables=${workspaces} audience=${aud}(setDefaultAudience 等价代替) 中文检索牛顿=${hits}`
      }
    })

    await check('FR-IDX-002-expand', () => {
      if (!tocDocumentId) return { ok: false, note: '无 FX-TOC 基线' }
      const chs = listChapters(tocDocumentId)
      const ch2 = chs.find((c) => c.title.includes('第二章'))
      const ch3 = chs.find((c) => c.title.includes('第三章'))
      if (!ch2 || !ch3) return { ok: false, note: '未解析出第二/三章' }
      const scope = {
        kind: 'chapters' as const,
        items: [{ documentId: tocDocumentId, chapterId: ch2.id }]
      }
      const inScope = searchRetrieval({ query: '牛顿', scope })
      const wide = searchRetrieval({ query: '能量守恒', scope })
      const sameDoc = wide.hits.every((h) => h.documentId === tocDocumentId)
      const ok =
        !inScope.expanded &&
        inScope.hits.length > 0 &&
        inScope.hits.every((h) => h.chapterId === ch2.id) &&
        wide.expanded &&
        wide.hits.some((h) => h.chapterId === ch3.id) &&
        sameDoc &&
        (wide.expandedTo ?? []).some((e) => e.chapterId === ch3.id)
      return {
        ok,
        note: `本章命中=${inScope.hits.length}(expanded=${inScope.expanded}) 扩大命中=${wide.hits.length} expanded=${wide.expanded} sameDoc=${sameDoc} note=${wide.expansionNote ?? ''}`
      }
    })

    await check('TC-EX-07', async () => {
      if (!tocDocumentId) return { ok: false, note: '无 FX-TOC 基线' }
      const dupPath = join(fixtures, 'FX-DUP.pdf')
      const dup = await importFilePath(dupPath)
      const choice =
        !dup.ok &&
        dup.code === 'E_DUPLICATE_FILE' &&
        dup.needsDuplicateChoice === true &&
        dup.duplicateOfDocumentId === tocDocumentId

      const tasksBefore = count(`SELECT COUNT(*) AS n FROM parse_tasks`)
      const docsBefore = count(`SELECT COUNT(*) AS n FROM documents`)
      const open = await resolveDuplicate({ filePath: dupPath, action: 'open_existing' })
      const tasksAfterOpen = count(`SELECT COUNT(*) AS n FROM parse_tasks`)
      const docsAfterOpen = count(`SELECT COUNT(*) AS n FROM documents`)
      const openOk =
        open.ok &&
        open.documentId === tocDocumentId &&
        tasksAfterOpen === tasksBefore &&
        docsAfterOpen === docsBefore

      const asNew = await resolveDuplicate({ filePath: dupPath, action: 'import_as_new' })
      let newSt = 'n/a'
      if (asNew.ok && asNew.documentId) newSt = await waitDocumentStatus(asNew.documentId, 120_000)
      const tasksAfterNew = count(`SELECT COUNT(*) AS n FROM parse_tasks`)
      const docsAfterNew = count(`SELECT COUNT(*) AS n FROM documents`)
      const newOk =
        asNew.ok &&
        !!asNew.documentId &&
        asNew.documentId !== tocDocumentId &&
        tasksAfterNew === tasksAfterOpen + 1 &&
        docsAfterNew === docsAfterOpen + 1 &&
        newSt === 'ready'
      return {
        ok: choice && openOk && newOk,
        note: `choice=${choice} open_existing: tasks ${tasksBefore}->${tasksAfterOpen} docs ${docsBefore}->${docsAfterOpen}; import_as_new: tasks->${tasksAfterNew} docs->${docsAfterNew} status=${newSt}`
      }
    })

    await check('TC-EX-02', async () => {
      const imp = await importFilePath(join(fixtures, 'FX-NOTOC.pdf'))
      kickParseQueue()
      if (!imp.ok || !imp.documentId) return { ok: false, note: `import ${imp.code}` }
      const st = await waitDocumentStatus(imp.documentId, 120_000)
      const chs = listChapters(imp.documentId)
      const marked = chs.length > 0 && chs.every((c) => c.sourceType !== 'toc')
      const warning = listDocuments().find((d) => d.id === imp.documentId)?.warning
      return {
        ok: (st === 'ready' || st === 'partial') && marked && !!warning,
        note: `status=${st} chapters=${chs.map((c) => c.sourceType).join(',')} warning=${warning}`
      }
    })

    await check('TC-EX-03', async () => {
      const imp = await importFilePath(join(fixtures, 'FX-SCAN.pdf'))
      kickParseQueue()
      if (!imp.ok || !imp.documentId) return { ok: false, note: `import ${imp.code}` }
      const st = await waitDocumentStatus(imp.documentId, 120_000)
      const chunks = count(`SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?`, imp.documentId)
      return {
        ok: st === 'no_text' && chunks === 0 && latestTask(imp.documentId).status === 'no_text',
        note: `status=${st} chunks=${chunks} task=${latestTask(imp.documentId).status}`
      }
    })

    await check('TC-EX-04', async () => {
      const imp = await importFilePath(join(fixtures, 'FX-PARTIAL.pdf'))
      kickParseQueue()
      if (!imp.ok || !imp.documentId) return { ok: false, note: `import ${imp.code}` }
      const st = await waitDocumentStatus(imp.documentId, 120_000)
      const task = latestTask(imp.documentId)
      const failed = JSON.parse(task.failed_pages ?? '[]') as number[]
      const page2Chunks = count(
        `SELECT COUNT(*) AS n FROM chunks WHERE document_id = ? AND page_start <= 2 AND page_end >= 2`,
        imp.documentId
      )
      const scope = { kind: 'documents' as const, documentIds: [imp.documentId] }
      const failedHits = searchRetrieval({ query: '摩擦系数', scope }).hits.length
      const okHits = searchRetrieval({ query: '加速度', scope }).hits.length
      return {
        ok:
          st === 'partial' &&
          task.error_code === 'E_PARSE_PARTIAL' &&
          failed.includes(2) &&
          page2Chunks === 0 &&
          failedHits === 0 &&
          okHits > 0,
        note: `status=${st} error=${task.error_code} failedPages=${JSON.stringify(failed)} 失败页chunks=${page2Chunks} 失败页词命中=${failedHits} 成功页命中=${okHits}`
      }
    })

    await check('TC-EX-05', async () => {
      const imp = await importFilePath(gen.slow)
      kickParseQueue()
      if (!imp.ok || !imp.documentId) return { ok: false, note: `import ${imp.code}` }
      const seen = await waitInProgress(imp.documentId, 30_000)
      cancelParse(imp.documentId)
      const st = await waitDocumentStatus(imp.documentId, 60_000)
      const task = latestTask(imp.documentId)
      const chunks = count(`SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?`, imp.documentId)
      const fts = count(
        `SELECT COUNT(*) AS n FROM chunks_fts WHERE document_id = ?`,
        imp.documentId
      )
      const hits = searchRetrieval({ query: SLOW_TOKEN }).hits.length
      return {
        ok:
          st === 'cancelled' &&
          task.status === 'cancelled' &&
          chunks === 0 &&
          fts === 0 &&
          hits === 0,
        note: `cancel 时状态=${seen} 终态=${st} task=${task.status} chunks=${chunks} fts=${fts} 检索命中=${hits}`
      }
    })

    await check('TC-EX-06', async () => {
      const childData = join(root, 'interrupt-userData')
      mkdirSync(childData, { recursive: true })
      const a = await runGateChild(
        [
          '--stage1-gate-child=interrupt-a',
          `--gate-user-data=${childData}`,
          `--gate-fixture=${gen.slow}`
        ],
        { killOn: CHILD_READY, timeoutMs: 60_000 }
      )
      if (!a.killed) return { ok: false, note: `阶段 A 未进入 parsing 就退出 code=${a.code}` }
      const b = await runGateChild(
        ['--stage1-gate-child=interrupt-b', `--gate-user-data=${childData}`],
        { timeoutMs: 60_000 }
      )
      const line = b.stdout.split(/\r?\n/).find((l) => l.startsWith(CHILD_RESULT))
      if (!line) return { ok: false, note: `阶段 B 无结果 code=${b.code}` }
      const r = JSON.parse(line.slice(CHILD_RESULT.length + 1)) as {
        beforeDoc: string
        afterDoc: string
        afterTask: string
        afterError: string | null
        chunks: number
        fts: number
        hits: number
      }
      return {
        ok:
          IN_PROGRESS.includes(r.beforeDoc) &&
          r.afterDoc === 'interrupted' &&
          r.afterTask === 'interrupted' &&
          r.afterError === 'E_PARSE_INTERRUPTED' &&
          r.chunks === 0 &&
          r.fts === 0 &&
          r.hits === 0,
        note: `阶段A 强制结束(killed=${a.killed}); 阶段B 重启前=${r.beforeDoc} 重启后 doc=${r.afterDoc} task=${r.afterTask} error=${r.afterError} chunks=${r.chunks} fts=${r.fts} 检索命中=${r.hits}`
      }
    })

    await check('TC-DATA-02', async () => {
      if (!tocDocumentId) return { ok: false, note: '无 FX-TOC 基线' }
      const id = tocDocumentId
      const docRow = getDb()
        .prepare(`SELECT storage_path, status, active_generation FROM documents WHERE id = ?`)
        .get(id) as { storage_path: string; status: string; active_generation: number }
      const scope = { kind: 'documents' as const, documentIds: [id] }
      const before = searchRetrieval({ query: '牛顿', scope }).hits.map((h) => h.chunkId)
      // 用损坏文件覆盖落盘副本，使重新解析必然失败（门禁临时 userData 内）
      copyFileSync(
        join(fixtures, 'FX-CORRUPT.pdf'),
        join(app.getPath('userData'), docRow.storage_path)
      )
      reparseDocumentById(id)
      const st = await waitDocumentStatus(id, 120_000)
      const task = latestTask(id)
      const gen2 = (
        getDb().prepare(`SELECT active_generation FROM documents WHERE id = ?`).get(id) as {
          active_generation: number
        }
      ).active_generation
      const after = searchRetrieval({ query: '牛顿', scope }).hits.map((h) => h.chunkId)
      const sameHits = before.length > 0 && before.every((c) => after.includes(c))
      return {
        ok:
          docRow.status === 'ready' &&
          task.status === 'failed' &&
          st === docRow.status &&
          gen2 === docRow.active_generation &&
          sameHits,
        note: `旧状态=${docRow.status} gen=${docRow.active_generation}; reparse task=${task.status}(${task.error_code}) 文档状态=${st} gen=${gen2}; 旧索引命中 before=${before.length} after=${after.length}`
      }
    })
  } catch (err) {
    push('GATE', 'FAIL', `门禁中断：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    closeDatabase()
  }

  const allowStage2 = report.length > 0 && report.every((r) => r.result === 'PASS')
  console.table(report)
  console.log('手工项（不计入自动结论，报告中单列）：')
  for (const m of MANUAL_ITEMS) console.log(' -', m)
  console.log(
    '自动门禁结论:',
    allowStage2 ? 'ALL PASS' : 'NOT PASS',
    '| 允许进入阶段 2:',
    allowStage2 ? 'YES（仍需手工项通过）' : 'NO'
  )
  return allowStage2
}

/** TC-EX-06 阶段 A：导入慢夹具，进入 parsing 后通知父进程并等待被强制结束 */
async function runInterruptPhaseA(fixturePath: string): Promise<number> {
  openDatabase()
  startParseService()
  const imp = await importFilePath(fixturePath)
  if (!imp.ok || !imp.documentId) {
    console.log('GATE_CHILD_ERROR import', imp.code)
    return 1
  }
  kickParseQueue()
  const st = await waitInProgress(imp.documentId, 30_000)
  console.log(`${CHILD_READY} ${imp.documentId} ${st}`)
  return new Promise<never>(() => {})
}

/** TC-EX-06 阶段 B：同一 userData 重启，跑启动恢复后输出状态 */
function runInterruptPhaseB(): number {
  openDatabase()
  try {
    const doc = getDb()
      .prepare(`SELECT id, status FROM documents ORDER BY imported_at DESC LIMIT 1`)
      .get() as { id: string; status: string } | undefined
    if (!doc) {
      console.log('GATE_CHILD_ERROR no document')
      return 1
    }
    startParseService()
    const task = latestTask(doc.id)
    const result = {
      beforeDoc: doc.status,
      afterDoc: docStatus(doc.id),
      afterTask: task.status,
      afterError: task.error_code,
      chunks: count(`SELECT COUNT(*) AS n FROM chunks WHERE document_id = ?`, doc.id),
      fts: count(`SELECT COUNT(*) AS n FROM chunks_fts WHERE document_id = ?`, doc.id),
      hits: searchRetrieval({ query: SLOW_TOKEN }).hits.length
    }
    console.log(`${CHILD_RESULT} ${JSON.stringify(result)}`)
    return 0
  } finally {
    closeDatabase()
  }
}

/**
 * 先尽量同步删除；Chromium 在本进程存活期间占用 userData 内文件（Local State 等），
 * 删不净时启动分离的清理进程，待本进程退出后再删。
 */
function removeGateRoot(root: string): void {
  if (!isGateTempPath(root)) {
    console.warn('[gate] 拒绝删除非门禁临时目录:', root)
    return
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  } catch {
    /* 由退出后清理进程处理 */
  }
  if (!existsSync(root)) {
    console.log('[gate] 临时目录已删除:', root)
    return
  }
  const script = `
const fs = require('fs')
const pid = ${process.pid}
const root = ${JSON.stringify(root)}
const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
let n = 0
const tick = () => {
  if (alive() && n++ < 300) return setTimeout(tick, 200)
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }) } catch {}
}
tick()`
  spawn(process.execPath, ['-e', script], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  }).unref()
  console.log('[gate] 临时目录被 Chromium 占用，已安排进程退出后删除:', root)
}

/** 门禁入口：返回进程退出码（0 = 自动门禁全部 PASS；1 = 其他） */
export async function runGate(mode: GateMode): Promise<number> {
  try {
    switch (mode.kind) {
      case 'invalid':
        console.error('[gate] 参数无效:', mode.reason)
        return 1
      case 'interrupt-a':
        return await runInterruptPhaseA(mode.fixturePath)
      case 'interrupt-b':
        return runInterruptPhaseB()
      case 'main': {
        try {
          return (await runStage1Gate(mode.root)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'settings-main': {
        try {
          return (await runSettingsCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'settings-b':
        return await runSettingsPhaseB(mode.port)
      case 'learning-main': {
        try {
          return (await runLearningCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'stage2-main': {
        try {
          return (await runStage2Gate(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'self-explain-main': {
        try {
          return (await runSelfExplainCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'quiz-main': {
        try {
          return (await runQuizCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'review-main': {
        try {
          return (await runReviewCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'stage3-main': {
        try {
          return (await runStage3Gate(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
      case 'wipe-main': {
        try {
          return (await runWipeCheck(mode.userData)) ? 0 : 1
        } finally {
          removeGateRoot(mode.root)
        }
      }
    }
  } catch (err) {
    console.error('[gate] 未处理异常:', err)
    return 1
  }
}
