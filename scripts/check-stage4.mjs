/**
 * 阶段 4 §16.1 签核：串跑既有自动门禁，不重复发明断言。
 * 顺序：stage1 → settings → stage2 → stage3 → wipe
 * 任一步非 0 退出即失败。
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** @type {{ flag: string, label: string }[]} */
const STEPS = [
  { flag: '--stage1-gate', label: 'gate:stage1' },
  { flag: '--settings-check', label: 'check:settings' },
  { flag: '--stage2-gate', label: 'check:stage2' },
  { flag: '--stage3-gate', label: 'check:stage3' },
  { flag: '--wipe-check', label: 'check:wipe' }
]

function childEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

/**
 * @param {{ flag: string, label: string }} step
 * @returns {Promise<number>}
 */
function runStep(step) {
  return new Promise((resolve) => {
    console.log(`\n========== stage4 → ${step.label} (${step.flag}) ==========\n`)
    const child = spawn(electronPath, ['.', step.flag], {
      cwd: root,
      env: childEnv(),
      stdio: 'inherit'
    })
    child.on('error', (err) => {
      console.error(`[check:stage4] spawn ${step.label} failed:`, err)
      resolve(1)
    })
    child.on('exit', (code, signal) => {
      if (signal) {
        console.error(`[check:stage4] ${step.label} killed by ${signal}`)
        resolve(1)
        return
      }
      resolve(code === 0 ? 0 : code ?? 1)
    })
  })
}

async function main() {
  console.log('[check:stage4] 串跑既有门禁（不新建断言）')
  const summary = []
  for (const step of STEPS) {
    const code = await runStep(step)
    summary.push({ label: step.label, code })
    if (code !== 0) {
      console.error(`\n[check:stage4] FAIL at ${step.label} (exit ${code})`)
      console.error(
        summary.map((s) => `${s.label}=${s.code === 0 ? 'PASS' : 'FAIL(' + s.code + ')'}`).join(' → ')
      )
      process.exit(code)
    }
  }
  console.log('\n[check:stage4] ALL PASS')
  console.log(summary.map((s) => `${s.label}=PASS`).join(' → '))
  process.exit(0)
}

main().catch((err) => {
  console.error('[check:stage4] unexpected:', err)
  process.exit(1)
})
