import { app } from 'electron'
import { mkdirSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { isAbsolute, join, relative, resolve } from 'path'

export const GATE_DIR_PREFIX = 'km-stage1-gate-'

export type GateMode =
  | { kind: 'main'; root: string; userData: string }
  | { kind: 'interrupt-a'; userData: string; fixturePath: string }
  | { kind: 'interrupt-b'; userData: string }
  | { kind: 'settings-main'; root: string; userData: string }
  | { kind: 'settings-b'; userData: string; port: number }
  | { kind: 'learning-main'; root: string; userData: string }
  | { kind: 'stage2-main'; root: string; userData: string }
  | { kind: 'self-explain-main'; root: string; userData: string }
  | { kind: 'quiz-main'; root: string; userData: string }
  | { kind: 'review-main'; root: string; userData: string }
  | { kind: 'stage3-main'; root: string; userData: string }
  | { kind: 'wipe-main'; root: string; userData: string }
  | { kind: 'invalid'; reason: string }

function argValue(argv: string[], name: string): string | undefined {
  const prefix = `--${name}=`
  return argv.find((a) => a.startsWith(prefix))?.slice(prefix.length)
}

/** 门禁目录必须位于系统临时目录下的 km-stage1-gate-* 中，避免指向真实 userData */
export function isGateTempPath(p: string): boolean {
  const rel = relative(resolve(tmpdir()), resolve(p))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false
  return rel.split(/[\\/]/)[0]!.startsWith(GATE_DIR_PREFIX)
}

/**
 * 仅未打包时识别门禁参数；打包版忽略门禁开关，按正常启动。
 * 须在 app ready 之前调用，以便 userData 在 Chromium 初始化前就指向临时目录。
 */
export function resolveGateMode(argv: string[] = process.argv): GateMode | null {
  if (app.isPackaged) return null

  const child = argValue(argv, 'stage1-gate-child')
  if (child) {
    const userData = argValue(argv, 'gate-user-data')
    if (!userData || !isGateTempPath(userData)) {
      return { kind: 'invalid', reason: '--gate-user-data 缺失或不在临时门禁目录内' }
    }
    if (child === 'interrupt-a') {
      const fixturePath = argValue(argv, 'gate-fixture')
      if (!fixturePath) return { kind: 'invalid', reason: 'interrupt-a 缺少 --gate-fixture' }
      return { kind: 'interrupt-a', userData, fixturePath }
    }
    if (child === 'interrupt-b') return { kind: 'interrupt-b', userData }
    if (child === 'settings-b') {
      const port = Number(argValue(argv, 'gate-port'))
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { kind: 'invalid', reason: 'settings-b 缺少有效的 --gate-port' }
      }
      return { kind: 'settings-b', userData, port }
    }
    return { kind: 'invalid', reason: `未知的门禁子进程 ${child}` }
  }

  if (
    argv.includes('--stage1-gate') ||
    argv.includes('--settings-check') ||
    argv.includes('--learning-check') ||
    argv.includes('--stage2-gate') ||
    argv.includes('--self-explain-check') ||
    argv.includes('--quiz-check') ||
    argv.includes('--review-check') ||
    argv.includes('--stage3-gate') ||
    argv.includes('--wipe-check')
  ) {
    const root = mkdtempSync(join(tmpdir(), GATE_DIR_PREFIX))
    const userData = join(root, 'userData')
    mkdirSync(userData, { recursive: true })
    const kind = argv.includes('--wipe-check')
      ? 'wipe-main'
      : argv.includes('--stage3-gate')
        ? 'stage3-main'
        : argv.includes('--review-check')
          ? 'review-main'
          : argv.includes('--quiz-check')
            ? 'quiz-main'
            : argv.includes('--self-explain-check')
              ? 'self-explain-main'
              : argv.includes('--stage2-gate')
                ? 'stage2-main'
                : argv.includes('--learning-check')
                  ? 'learning-main'
                  : argv.includes('--settings-check')
                    ? 'settings-main'
                    : 'main'
    return { kind, root, userData }
  }

  return null
}
