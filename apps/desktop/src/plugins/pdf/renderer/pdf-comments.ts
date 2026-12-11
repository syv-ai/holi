import {
  commentThreads,
  glyphRuns,
  PDF_TEXT_MARKUP_SUBTYPES,
  type PdfAnnotationInput,
  type PdfCommentThread,
} from '../shared/pdf-comments'

export const ASK_AGENT_THREAD = 'holi:ask-agent-thread'
export const ASK_AGENT_PDF = 'holi:ask-agent-pdf'

interface Rect {
  origin: { x: number; y: number }
  size: { width: number; height: number }
}

interface StoreAnnotation {
  id: string
  type: number
  pageIndex: number
  rect: Rect
  segmentRects?: Rect[]
  author?: string
  created?: Date
  modified?: Date
  contents?: string
  inReplyToId?: string
  replyType?: number
  custom?: { text?: unknown }
}

interface AnnotationDocState {
  byUid?: Record<string, { object?: StoreAnnotation } | undefined>
  selectedUids?: string[]
}

const flat = (r: Rect) => ({
  x: r.origin.x,
  y: r.origin.y,
  width: r.size.width,
  height: r.size.height,
})

function docState(state: unknown, documentId: string): AnnotationDocState | undefined {
  return (
    state as {
      plugins?: { annotation?: { documents?: Record<string, AnnotationDocState | undefined> } }
    }
  )?.plugins?.annotation?.documents?.[documentId]
}

function objectsIn(state: unknown, documentId: string): StoreAnnotation[] {
  const byUid = docState(state, documentId)?.byUid ?? {}
  return Object.values(byUid).flatMap((t) => (t?.object === undefined ? [] : [t.object]))
}

const savedText = (a: StoreAnnotation): string | undefined =>
  typeof a.custom?.text === 'string' && a.custom.text.trim() !== '' ? a.custom.text : undefined

function toInput(a: StoreAnnotation, markedText: string | undefined): PdfAnnotationInput {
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
    ...(markedText === undefined ? {} : { markedText }),
  }
}

export function threadsInViewer(state: unknown, documentId: string): PdfCommentThread[] {
  return commentThreads(objectsIn(state, documentId).map((a) => toInput(a, savedText(a))))
}

export function selectedAnnotationId(state: unknown, documentId: string): string | null {
  const doc = docState(state, documentId)
  const uid = doc?.selectedUids?.[0]
  const object = uid === undefined ? undefined : doc?.byUid?.[uid]?.object
  if (object === undefined) return null
  return object.replyType === 2 && object.inReplyToId !== undefined ? object.inReplyToId : object.id
}

export function threadOf(threads: PdfCommentThread[], id: string | null): PdfCommentThread | null {
  if (id === null) return null
  return threads.find((t) => t.id === id || t.replies.some((r) => r.id === id)) ?? null
}

export interface GlyphEngine {
  getPageGlyphs(
    doc: unknown,
    page: unknown,
  ): {
    toPromise(): Promise<{ origin: Rect['origin']; size: Rect['size'] }[]>
  }
  getTextSlices(
    doc: unknown,
    slices: { pageIndex: number; charIndex: number; charCount: number }[],
  ): { toPromise(): Promise<string[]> }
}

export async function threadsForAsk(
  state: unknown,
  documentId: string,
  engine: GlyphEngine | null,
): Promise<PdfCommentThread[]> {
  const objects = objectsIn(state, documentId)
  const doc = (
    state as { core?: { documents?: Record<string, { document?: unknown } | undefined> } }
  )?.core?.documents?.[documentId]?.document as { pages?: { index: number }[] } | undefined
  const glyphs = new Map<number, Promise<ReturnType<typeof flat>[]>>()
  const recovered = async (a: StoreAnnotation): Promise<string | undefined> => {
    const saved = savedText(a)
    if (saved !== undefined || engine === null || doc === undefined) return saved
    if (!PDF_TEXT_MARKUP_SUBTYPES.includes(a.type)) return undefined
    const page = doc.pages?.find((p) => p.index === a.pageIndex)
    if (page === undefined) return undefined
    try {
      let pageGlyphs = glyphs.get(a.pageIndex)
      if (pageGlyphs === undefined) {
        pageGlyphs = engine
          .getPageGlyphs(doc, page)
          .toPromise()
          .then((gs) => gs.map((g) => flat({ origin: g.origin, size: g.size })))
        glyphs.set(a.pageIndex, pageGlyphs)
      }
      const runs = glyphRuns(await pageGlyphs, (a.segmentRects ?? [a.rect]).map(flat))
      if (runs.length === 0) return undefined
      const slices = await engine
        .getTextSlices(
          doc,
          runs.map((r) => ({ pageIndex: a.pageIndex, charIndex: r.start, charCount: r.count })),
        )
        .toPromise()
      return slices.join(' ')
    } catch {
      return undefined
    }
  }
  return commentThreads(await Promise.all(objects.map(async (a) => toInput(a, await recovered(a)))))
}
