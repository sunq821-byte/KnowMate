import { readFileSync } from 'fs'

/** 按页抽取结果；pageNumber 从 1 起 */
export interface ExtractedPage {
  pageNumber: number
  text: string
  ok: boolean
  error?: string
}

export interface OutlineNode {
  title: string
  pageStart: number | null
  children: OutlineNode[]
}

export interface PdfExtractResult {
  pageCount: number
  pages: ExtractedPage[]
  outline: OutlineNode[]
}

type PdfjsModule = {
  getDocument: (src: {
    data: Uint8Array
    isEvalSupported?: boolean
    useSystemFonts?: boolean
    disableFontFace?: boolean
    verbosity?: number
  }) => {
    promise: Promise<PdfDocumentProxy>
    destroy?: () => Promise<void>
  }
}

type PdfDocumentProxy = {
  numPages: number
  getPage: (n: number) => Promise<{
    getTextContent: () => Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>
    cleanup: () => void
  }>
  getOutline: () => Promise<PdfOutlineItem[] | null>
  getPageIndex: (ref: unknown) => Promise<number>
}

type PdfOutlineItem = {
  title: string
  dest: unknown
  items?: PdfOutlineItem[]
}

let pdfjsPromise: Promise<PdfjsModule> | null = null

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    // Electron Main / Node：必须用 legacy build
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs') as Promise<PdfjsModule>
  }
  return pdfjsPromise
}

function itemsToText(items: Array<{ str?: string; hasEOL?: boolean }>): string {
  const parts: string[] = []
  for (const item of items) {
    if (typeof item.str === 'string') {
      parts.push(item.str)
      if (item.hasEOL) parts.push('\n')
      else parts.push(' ')
    }
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

async function resolveOutlinePage(doc: PdfDocumentProxy, dest: unknown): Promise<number | null> {
  try {
    let target = dest
    if (typeof dest === 'string') {
      // named dest — pdfjs may not expose getDestination on all builds; skip
      return null
    }
    if (Array.isArray(dest) && dest.length > 0) {
      target = dest[0]
    }
    if (target == null) return null
    const index = await doc.getPageIndex(target)
    return index + 1
  } catch {
    return null
  }
}

async function mapOutline(
  doc: PdfDocumentProxy,
  items: PdfOutlineItem[] | null | undefined
): Promise<OutlineNode[]> {
  if (!items?.length) return []
  const out: OutlineNode[] = []
  for (const item of items) {
    const pageStart = await resolveOutlinePage(doc, item.dest)
    out.push({
      title: (item.title || '未命名').trim() || '未命名',
      pageStart,
      children: await mapOutline(doc, item.items)
    })
  }
  return out
}

/**
 * 打开落盘 PDF，按页抽文本并尽量读 outline 书签。
 * 单页失败记入 pages[].ok=false，不中断整本。
 */
export async function extractPdfFromPath(
  absPath: string,
  options?: {
    onPage?: (done: number, total: number) => void | Promise<void>
    shouldCancel?: () => boolean
  }
): Promise<PdfExtractResult> {
  const pdfjs = await loadPdfjs()
  const fileBytes = readFileSync(absPath)
  const data = new Uint8Array(fileBytes.buffer, fileBytes.byteOffset, fileBytes.byteLength)
  const loadingTask = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0
  })

  const doc = await loadingTask.promise
  const pageCount = doc.numPages
  const pages: ExtractedPage[] = []

  try {
    for (let n = 1; n <= pageCount; n++) {
      if (options?.shouldCancel?.()) {
        break
      }
      try {
        const page = await doc.getPage(n)
        const content = await page.getTextContent()
        const text = itemsToText(content.items)
        page.cleanup()
        pages.push({ pageNumber: n, text, ok: true })
      } catch (err) {
        pages.push({
          pageNumber: n,
          text: '',
          ok: false,
          error: err instanceof Error ? err.message : 'page extract failed'
        })
      }
      await options?.onPage?.(n, pageCount)
    }

    let outline: OutlineNode[] = []
    if (!options?.shouldCancel?.()) {
      try {
        outline = await mapOutline(doc, await doc.getOutline())
      } catch {
        outline = []
      }
    }

    return { pageCount, pages, outline }
  } finally {
    try {
      await loadingTask.destroy?.()
    } catch {
      /* ignore */
    }
  }
}
