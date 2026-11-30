declare module 'pdfjs-dist/legacy/build/pdf.mjs' {
  export function getDocument(src: {
    data: Uint8Array
    isEvalSupported?: boolean
    useSystemFonts?: boolean
    disableFontFace?: boolean
    verbosity?: number
  }): {
    promise: Promise<{
      numPages: number
      getPage: (n: number) => Promise<{
        getTextContent: () => Promise<{ items: Array<{ str?: string; hasEOL?: boolean }> }>
        cleanup: () => void
      }>
      getOutline: () => Promise<Array<{
        title: string
        dest: unknown
        items?: unknown[]
      }> | null>
      getPageIndex: (ref: unknown) => Promise<number>
    }>
    destroy?: () => Promise<void>
  }
}
