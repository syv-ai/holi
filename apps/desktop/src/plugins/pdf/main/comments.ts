import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { init } from '@embedpdf/pdfium'
import { PdfiumNative } from '@embedpdf/engines/pdfium'
import type { PdfAnnotationObject, PdfDocumentObject, PdfPageObject, Rect } from '@embedpdf/models'
import {
  commentThreads,
  glyphRuns,
  PDF_TEXT_MARKUP_SUBTYPES,
  type PdfAnnotationInput,
  type PdfCommentThread,
} from '../shared/pdf-comments'
import { vaultRelPath } from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'
import { typedVaultPath } from '../../../main/plugin-api'

type PdfCommentsResult =
  | { ok: true; threads: PdfCommentThread[] }
  | { ok: false; reason: 'not-found' | 'not-pdf' | 'password' }

const PASSWORD = 4

const arrayBuffer = (b: Buffer): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

let enginePromise: Promise<PdfiumNative> | null = null
let opened = 0

function engine(): Promise<PdfiumNative> {
  enginePromise ??= (async () => {
    const wasm = createRequire(__filename).resolve('@embedpdf/pdfium/pdfium.wasm')
    const mod = await init({ wasmBinary: arrayBuffer(await readFile(wasm)) })
    mod.PDFiumExt_Init()
    return new PdfiumNative(mod)
  })()
  enginePromise.catch(() => {
    enginePromise = null
  })
  return enginePromise
}

const flat = (r: Rect) => ({
  x: r.origin.x,
  y: r.origin.y,
  width: r.size.width,
  height: r.size.height,
})

const codeOf = (error: unknown): number | undefined =>
  (error as { reason?: { code?: unknown } } | null)?.reason?.code as number | undefined

/** @public */
export async function readPdfComments(absPath: string): Promise<PdfCommentsResult> {
  let bytes: Buffer
  try {
    bytes = await readFile(absPath)
  } catch {
    return { ok: false, reason: 'not-found' }
  }
  const pdfium = await engine()
  let doc: PdfDocumentObject
  try {
    doc = await pdfium
      .openDocumentBuffer({
        id: `comments:${++opened}:${absPath}`,
        content: arrayBuffer(bytes),
      })
      .toPromise()
  } catch (error) {
    return { ok: false, reason: codeOf(error) === PASSWORD ? 'password' : 'not-pdf' }
  }
  try {
    const input: PdfAnnotationInput[] = []
    for (const page of doc.pages) {
      const annotations = await pdfium.getPageAnnotations(doc, page).toPromise()
      const markedText = markedTextReader(pdfium, doc, page)
      for (const a of annotations) input.push(await toInput(a, markedText))
    }
    return { ok: true, threads: commentThreads(input) }
  } finally {
    await pdfium.closeDocument(doc).toPromise()
  }
}

function markedTextReader(pdfium: PdfiumNative, doc: PdfDocumentObject, page: PdfPageObject) {
  let glyphs: Promise<{ x: number; y: number; width: number; height: number }[]> | null = null
  return async (a: PdfAnnotationObject): Promise<string | undefined> => {
    const custom = (a.custom as { text?: unknown } | undefined)?.text
    if (typeof custom === 'string' && custom.trim() !== '') return custom
    if (!PDF_TEXT_MARKUP_SUBTYPES.includes(a.type)) return undefined
    const rects = 'segmentRects' in a && Array.isArray(a.segmentRects) ? a.segmentRects : [a.rect]
    glyphs ??= pdfium
      .getPageGlyphs(doc, page)
      .toPromise()
      .then((gs) => gs.map((g) => flat({ origin: g.origin, size: g.size })))
    const runs = glyphRuns(await glyphs, rects.map(flat))
    if (runs.length === 0) return undefined
    const slices = await pdfium
      .getTextSlices(
        doc,
        runs.map((r) => ({ pageIndex: page.index, charIndex: r.start, charCount: r.count })),
      )
      .toPromise()
    return slices.join(' ')
  }
}

async function toInput(
  a: PdfAnnotationObject,
  markedText: (a: PdfAnnotationObject) => Promise<string | undefined>,
): Promise<PdfAnnotationInput> {
  const text = await markedText(a)
  return {
    id: a.id,
    subtype: a.type,
    pageIndex: a.pageIndex,
    rect: flat(a.rect),
    ...(a.author === undefined ? {} : { author: a.author }),
    ...(a.created === undefined ? {} : { created: a.created }),
    ...(a.modified === undefined ? {} : { modified: a.modified }),
    ...(a.contents === undefined ? {} : { contents: a.contents }),
    ...(a.inReplyToId === undefined ? {} : { inReplyToId: a.inReplyToId }),
    ...(a.replyType === undefined ? {} : { replyType: a.replyType }),
    ...(text === undefined ? {} : { markedText: text }),
  }
}

export async function pdfCommentsInVault(
  root: string,
  typed: string,
): Promise<{ ok: true; path: string; threads: PdfCommentThread[] } | { ok: false; error: string }> {
  const rel = typedVaultPath(root, typed)
  let path: string
  let abs: string
  try {
    path = vaultRelPath(rel)
    abs = await resolveRelative(root, path)
  } catch {
    return { ok: false, error: `${typed} is not a path inside this vault` }
  }
  if (!path.toLowerCase().endsWith('.pdf')) return { ok: false, error: `${path} is not a PDF` }
  const result = await readPdfComments(abs)
  if (result.ok) return { ok: true, path, threads: result.threads }
  const why = {
    'not-found': 'not found',
    'not-pdf': 'is not a PDF PDFium can open',
    password: 'is password-protected',
  }[result.reason]
  return { ok: false, error: `${path} ${why}` }
}
