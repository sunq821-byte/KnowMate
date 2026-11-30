/**
 * 运行时生成不入库的门禁夹具，写到调用方给定的临时目录。
 * 运行：node scripts/generate-gate-fixtures.mjs <outDir>
 * 门禁（pnpm gate:stage1）以 ELECTRON_RUN_AS_NODE=1 调用本脚本，结束后删除 outDir。
 *
 * 输出（stdout 最后一行为 JSON 路径表）：
 * - FX-LARGE-SIZE.pdf：有效 PDF，体积 > 50 MB → E_FILE_TOO_LARGE
 * - FX-LARGE-PAGES.pdf：201 页 → E_FILE_TOO_MANY_PAGES
 * - FX-SLOW.pdf：190 页英文正文（≤ 200 页上限），解析耗时足以在 parsing 中取消 / 结束进程
 */
import { mkdirSync, statSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const LARGE_BYTES = 51 * 1024 * 1024
const MANY_PAGES = 201
const SLOW_PAGES = 190
const SLOW_LINES_PER_PAGE = 100
export const SLOW_TOKEN = 'slowfixture'

const outArg = process.argv[2]
if (!outArg) {
  console.error('usage: node scripts/generate-gate-fixtures.mjs <outDir>')
  process.exit(2)
}
const outDir = resolve(outArg)
mkdirSync(outDir, { recursive: true })

/** @returns {Promise<string>} */
async function writeLargeSize() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  pdf.addPage().drawText('FX-LARGE-SIZE padding fixture', { x: 72, y: 700, size: 14, font })
  pdf.context.register(pdf.context.stream(new Uint8Array(LARGE_BYTES)))
  const path = join(outDir, 'FX-LARGE-SIZE.pdf')
  writeFileSync(path, await pdf.save({ useObjectStreams: false }))
  if (statSync(path).size <= 50 * 1024 * 1024) throw new Error('FX-LARGE-SIZE 未超过 50 MB')
  return path
}

/** @returns {Promise<string>} */
async function writeLargePages() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= MANY_PAGES; i++) {
    pdf.addPage([300, 300]).drawText(`page ${i}`, { x: 20, y: 260, size: 12, font })
  }
  const path = join(outDir, 'FX-LARGE-PAGES.pdf')
  writeFileSync(path, await pdf.save())
  return path
}

/** @returns {Promise<string>} */
async function writeSlow() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= SLOW_PAGES; i++) {
    const page = pdf.addPage([595, 842])
    page.drawText(`Chapter ${i} ${SLOW_TOKEN}`, { x: 40, y: 800, size: 14, font })
    for (let l = 0; l < SLOW_LINES_PER_PAGE; l++) {
      page.drawText(
        `${SLOW_TOKEN} page ${i} line ${l} velocity momentum energy friction torque inertia`,
        { x: 40, y: 780 - l * 7.6, size: 6, font }
      )
    }
  }
  const path = join(outDir, 'FX-SLOW.pdf')
  writeFileSync(path, await pdf.save())
  return path
}

const result = {
  largeSize: await writeLargeSize(),
  largePages: await writeLargePages(),
  slow: await writeSlow()
}
console.log(JSON.stringify(result))
