/**
 * 生成 fixtures/pdf 下阶段 1 门禁夹具（自造短文，无版权教材）。
 * 运行：node scripts/generate-fixtures.mjs（等价 pnpm fixtures:gen）
 *
 * 依赖：
 * - 中文字体：默认 C:\Windows\Fonts\NotoSansSC-VF.ttf（SIL OFL），可用 KM_FIXTURE_CJK_FONT 覆盖；
 *   pdfkit 只嵌入用到字形的子集。
 * - FX-ENCRYPT：python + pypdf（scripts/encrypt-pdf.py），可用 KM_PYTHON 指定解释器。
 * 体积大的夹具（FX-LARGE / FX-SLOW）不入库，见 scripts/generate-gate-fixtures.mjs。
 */
import { spawnSync } from 'child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import {
  PDFArray,
  PDFDocument as PdfLibDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  StandardFonts,
  rgb
} from 'pdf-lib'

const require = createRequire(import.meta.url)
const PDFDocument = require('pdfkit')

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = join(__dirname, '../fixtures/pdf')
const cjkFont = process.env.KM_FIXTURE_CJK_FONT ?? 'C:\\Windows\\Fonts\\NotoSansSC-VF.ttf'
const python = process.env.KM_PYTHON ?? 'python'
export const ENCRYPT_FIXTURE_PASSWORD = 'fixture'

if (!existsSync(cjkFont)) {
  throw new Error(`缺少中文字体 ${cjkFont}；请安装 Noto Sans SC 或设置 KM_FIXTURE_CJK_FONT`)
}

mkdirSync(outDir, { recursive: true })

/** @param {string} name @returns {string} */
function outPath(name) {
  return join(outDir, name)
}

/**
 * @param {(doc: any) => void} draw
 * @returns {Promise<Buffer>}
 */
function renderPdfkit(draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ autoFirstPage: false, pdfVersion: '1.4' })
    const chunks = []
    doc.on('data', (c) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
    doc.registerFont('cjk', cjkFont)
    draw(doc)
    doc.end()
  })
}

/**
 * @param {{ title: string, content: string }[]} items
 * @returns {Promise<void>}
 */
async function writeFxToc(items) {
  const buf = await renderPdfkit((doc) => {
    items.forEach((item, i) => {
      doc.addPage()
      doc.outline.addItem(item.title, { page: i })
      doc.font('cjk').fontSize(16).text(item.title)
      doc.moveDown()
      doc.font('cjk').fontSize(12).text(item.content)
    })
  })
  writeFileSync(outPath('FX-TOC.pdf'), buf)
}

/** @param {string} text @param {number} width @returns {string[]} */
function wrapText(text, width) {
  const words = text.split(/\s+/)
  const lines = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (next.length > width) {
      if (line) lines.push(line)
      line = w
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

/**
 * @param {{ title: string, content: string }[]} items
 * @returns {Promise<void>}
 */
async function writeFxNoToc(items) {
  const pdf = await PdfLibDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  for (const item of items) {
    const page = pdf.addPage([595, 842])
    page.drawText(item.title, { x: 72, y: 750, size: 16, font, color: rgb(0, 0, 0) })
    let y = 700
    for (const line of wrapText(item.content, 72)) {
      page.drawText(line, { x: 72, y, size: 12, font, color: rgb(0, 0, 0) })
      y -= 16
    }
  }
  writeFileSync(outPath('FX-NOTOC.pdf'), await pdf.save())
}

/** 明文 PDF → pypdf RC4-128 加密；生成后用 pdf-lib 复核 isEncrypted @returns {Promise<void>} */
async function writeFxEncrypt() {
  const pdf = await PdfLibDocument.create()
  const page = pdf.addPage()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  page.drawText('KnowMate encrypted fixture. Public password: fixture.', {
    x: 72,
    y: 700,
    size: 14,
    font
  })

  const work = mkdtempSync(join(tmpdir(), 'km-fx-encrypt-'))
  try {
    const plain = join(work, 'plain.pdf')
    const encrypted = join(work, 'encrypted.pdf')
    writeFileSync(plain, await pdf.save())
    const res = spawnSync(
      python,
      [join(__dirname, 'encrypt-pdf.py'), plain, encrypted, ENCRYPT_FIXTURE_PASSWORD],
      { encoding: 'utf8' }
    )
    if (res.status !== 0) {
      throw new Error(`加密失败（需要 python + pypdf）：${res.error?.message ?? res.stderr}`)
    }
    const check = await PdfLibDocument.load(readFileSync(encrypted), { ignoreEncryption: true })
    if (!check.isEncrypted) throw new Error('FX-ENCRYPT 生成后 pdf-lib 读到 isEncrypted=false')
    copyFileSync(encrypted, outPath('FX-ENCRYPT.pdf'))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** @returns {Promise<void>} */
async function writeFxScan() {
  const pdf = await PdfLibDocument.create()
  pdf.addPage([595, 842])
  pdf.addPage([595, 842])
  writeFileSync(outPath('FX-SCAN.pdf'), await pdf.save())
}

/**
 * 3 页中文文本；第 2 页在页树中换成「Count=1、Kids 指向不存在对象」的 Pages 节点，
 * pdfjs 取第 2 页时抛错（真实的单页抽取失败），第 1、3 页正常。
 * 原第 2 页对象（含「摩擦系数」）作为孤儿对象留在文件里，用于断言失败页不被召回。
 * @returns {Promise<void>}
 */
async function writeFxPartial() {
  const buf = await renderPdfkit((doc) => {
    const pages = [
      ['第一节 匀速运动', '匀速直线运动的速度保持不变，位移与时间成正比。'],
      ['第二节 摩擦', '摩擦系数专用词只出现在这一页，这一页会被破坏。'],
      ['第三节 加速度', '加速度描述速度变化快慢，单位是米每二次方秒。']
    ]
    for (const [title, body] of pages) {
      doc.addPage()
      doc.font('cjk').fontSize(14).text(title)
      doc.font('cjk').fontSize(12).text(body)
    }
  })

  const lib = await PdfLibDocument.load(buf)
  const ctx = lib.context
  const rootRef = lib.catalog.get(PDFName.of('Pages'))
  const root = lib.catalog.Pages()
  const kids = root.lookup(PDFName.of('Kids'), PDFArray)
  const brokenRef = ctx.nextRef()
  ctx.assign(
    brokenRef,
    ctx.obj({ Type: 'Pages', Kids: [PDFRef.of(99999, 0)], Count: 1, Parent: rootRef })
  )
  root.set(PDFName.of('Kids'), ctx.obj([kids.get(0), brokenRef, kids.get(2)]))
  root.set(PDFName.of('Count'), PDFNumber.of(3))
  writeFileSync(outPath('FX-PARTIAL.pdf'), await lib.save({ useObjectStreams: false }))
}

writeFileSync(outPath('FX-EMPTY.pdf'), Buffer.alloc(0))

await writeFxToc([
  {
    title: '第一章 运动学',
    content: '匀速直线运动的速度保持不变。变速运动需要加速度来描述速度变化。'
  },
  {
    title: '第二章 牛顿定律',
    content: '牛顿第二定律说明物体的加速度与所受合外力成正比，与质量成反比。'
  },
  {
    title: '第三章 能量',
    content: '机械能守恒在只有保守力做功时成立。能量守恒是物理学的基本定律之一。'
  }
])

await writeFxNoToc([
  {
    title: 'Chapter 1 Kinematics',
    content: 'Uniform motion keeps speed constant. This PDF has no bookmarks for TC-EX-02.'
  },
  {
    title: 'Chapter 2 Dynamics',
    content: 'Forces change velocity. Headings in body text infer structure.'
  }
])

await writeFxEncrypt()
await writeFxScan()
await writeFxPartial()

copyFileSync(outPath('FX-TOC.pdf'), outPath('FX-DUP.pdf'))

writeFileSync(outPath('FX-CORRUPT.pdf'), Buffer.from('%PDF-1.4\ncorrupt trailer'))
writeFileSync(outPath('not-pdf.txt'), 'hello')

console.log('Fixtures written to', outDir)
