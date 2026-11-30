import { PDFDocument } from 'pdf-lib'
import { extname } from 'path'

export const MAX_IMPORT_FILES = 10
export const MAX_FILE_BYTES = 50 * 1024 * 1024
export const MAX_PAGE_COUNT = 200

const PDF_MAGIC = Buffer.from('%PDF-')

export type PdfValidateOk = {
  ok: true
  pageCount: number | null
}

export type PdfValidateFail = {
  ok: false
  code:
    | 'E_FILE_TYPE'
    | 'E_FILE_EMPTY'
    | 'E_FILE_TOO_LARGE'
    | 'E_FILE_CORRUPT'
    | 'E_PDF_ENCRYPTED'
    | 'E_FILE_TOO_MANY_PAGES'
  message: string
}

export type PdfValidateResult = PdfValidateOk | PdfValidateFail

function fail(code: PdfValidateFail['code'], message: string): PdfValidateFail {
  return { ok: false, code, message }
}

function hasPdfMagic(bytes: Buffer): boolean {
  return bytes.length >= PDF_MAGIC.length && bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)
}

/** 扩展名 + 魔数；不打开结构 */
export function assertPdfIdentity(filePath: string, bytes: Buffer): PdfValidateFail | null {
  if (extname(filePath).toLowerCase() !== '.pdf' || !hasPdfMagic(bytes)) {
    return fail('E_FILE_TYPE', '首版只支持 PDF 文件')
  }
  return null
}

/**
 * 单文件校验顺序：扩展名 → 空 → 魔数 → 大小 → 打开/损坏 → 加密 → 页数上限。
 * 0 字节的 .pdf 须报 E_FILE_EMPTY，故空检查在魔数之前。
 * 页数读不出时 pageCount=null，允许继续（不得伪装成 0 页空内容通过）。
 */
export async function validatePdfBuffer(
  filePath: string,
  bytes: Buffer
): Promise<PdfValidateResult> {
  if (extname(filePath).toLowerCase() !== '.pdf') {
    return fail('E_FILE_TYPE', '首版只支持 PDF 文件')
  }

  if (bytes.length === 0) {
    return fail('E_FILE_EMPTY', '文件是空的，未导入')
  }

  if (!hasPdfMagic(bytes)) {
    return fail('E_FILE_TYPE', '首版只支持 PDF 文件')
  }

  if (bytes.length > MAX_FILE_BYTES) {
    return fail(
      'E_FILE_TOO_LARGE',
      `文件超过大小上限（${MAX_FILE_BYTES / (1024 * 1024)} MB），未导入`
    )
  }

  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false
    })
  } catch {
    return fail('E_FILE_CORRUPT', '无法读取该 PDF，文件可能已损坏')
  }

  if (doc.isEncrypted) {
    return fail('E_PDF_ENCRYPTED', '请使用未加密的 PDF；首版不能输入密码')
  }

  let pageCount: number | null
  try {
    pageCount = doc.getPageCount()
  } catch {
    pageCount = null
  }

  if (pageCount !== null && pageCount > MAX_PAGE_COUNT) {
    return fail('E_FILE_TOO_MANY_PAGES', `页数超过上限（${MAX_PAGE_COUNT} 页），未导入`)
  }

  return { ok: true, pageCount }
}
