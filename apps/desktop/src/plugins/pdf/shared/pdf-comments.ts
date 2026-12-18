export interface PdfAnnotationInput {
  id: string
  subtype: number
  pageIndex: number
  rect: { x: number; y: number; width: number; height: number }
  author?: string
  created?: Date
  modified?: Date
  contents?: string
  inReplyToId?: string
  replyType?: number
  markedText?: string
}

type PdfMarkKind =
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'note'
  | 'free text'
  | 'ink'
  | 'shape'
  | 'stamp'
  | 'caret'
  | 'redaction'

interface PdfComment {
  id: string
  author: string | null
  created: Date | null
  modified: Date | null
  text: string
}

export interface PdfCommentThread extends PdfComment {
  page: number
  kind: PdfMarkKind
  markedText: string | null
  replies: PdfComment[]
}

const TEXT = 1
const REPLY_GROUP = 2

const KINDS: Record<number, PdfMarkKind> = {
  1: 'note',
  3: 'free text',
  4: 'shape',
  5: 'shape',
  6: 'shape',
  7: 'shape',
  8: 'shape',
  9: 'highlight',
  10: 'underline',
  11: 'squiggly',
  12: 'strikeout',
  13: 'stamp',
  14: 'caret',
  15: 'ink',
  28: 'redaction',
}

export const PDF_TEXT_MARKUP_SUBTYPES: readonly number[] = [9, 10, 11, 12]

const time = (d: Date | undefined): number => d?.getTime() ?? 0

const comment = (a: PdfAnnotationInput): PdfComment => ({
  id: a.id,
  author: a.author !== undefined && a.author.trim() !== '' ? a.author : null,
  created: a.created ?? null,
  modified: a.modified ?? null,
  text: a.contents ?? '',
})

export function commentThreads(annotations: PdfAnnotationInput[]): PdfCommentThread[] {
  const replies = new Map<string, PdfAnnotationInput[]>()
  for (const a of annotations) {
    if (a.subtype !== TEXT || a.inReplyToId === undefined) continue
    const list = replies.get(a.inReplyToId) ?? []
    list.push(a)
    replies.set(a.inReplyToId, list)
  }

  const roots = annotations.filter((a) => {
    const kind = KINDS[a.subtype]
    if (kind === undefined || a.inReplyToId === undefined) return kind !== undefined
    return a.subtype !== TEXT && a.replyType !== REPLY_GROUP
  })

  const groupText = new Map<string, string>()
  for (const a of annotations) {
    if (a.replyType !== REPLY_GROUP || a.inReplyToId === undefined) continue
    if (a.markedText === undefined || a.markedText.trim() === '') continue
    if (!groupText.has(a.inReplyToId)) groupText.set(a.inReplyToId, a.markedText)
  }

  roots.sort(
    (a, b) =>
      a.pageIndex - b.pageIndex ||
      a.rect.y - b.rect.y ||
      a.rect.x - b.rect.x ||
      time(a.created) - time(b.created),
  )

  return roots.map((a) => ({
    ...comment(a),
    page: a.pageIndex + 1,
    kind: KINDS[a.subtype]!,
    markedText:
      a.markedText !== undefined && a.markedText.trim() !== ''
        ? a.markedText
        : (groupText.get(a.id) ?? null),
    replies: (replies.get(a.id) ?? [])
      .slice()
      .sort((x, y) => time(x.created) - time(y.created))
      .map(comment),
  }))
}

function minute(d: Date, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}

function byline(c: PdfComment, timeZone: string | undefined): string {
  const who = c.author ?? 'Unknown'
  return c.created === null ? who : `${who}, ${minute(c.created, timeZone)}`
}

const quoted = (text: string): string[] =>
  text === '' ? ['  (no comment)'] : text.split(/\r\n|\r|\n/).map((line) => `  > ${line}`.trimEnd())

export function formatCommentThreads(
  path: string,
  threads: PdfCommentThread[],
  opts: { timeZone?: string } = {},
): string {
  if (threads.length === 0) return `No comments in ${path}.`
  const blocks = threads.map((t) => {
    const on = t.markedText === null ? '' : ` on "${t.markedText.replace(/\s+/g, ' ').trim()}"`
    const lines = [
      `Page ${t.page}, ${t.kind}${on}`,
      `  ${byline(t, opts.timeZone)}`,
      ...quoted(t.text),
    ]
    for (const r of t.replies) lines.push(`  Reply, ${byline(r, opts.timeZone)}`, ...quoted(r.text))
    return lines.join('\n')
  })
  const count = threads.length === 1 ? '1 comment' : `${threads.length} comments`
  return [`[From ${path}, ${count}]`, ...blocks].join('\n\n')
}

const shellWord = (path: string): string =>
  /^[\w./-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`

export function pdfAskHeader(path: string, commentCount: number): string {
  if (commentCount === 0) return `[From ${path}]`
  const count = commentCount === 1 ? '1 comment' : `${commentCount} comments`
  return `[From ${path}, ${count}: holi pdf comments ${shellWord(path)}]`
}

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString())

const commentJson = (c: PdfComment) => ({
  id: c.id,
  author: c.author,
  created: iso(c.created),
  modified: iso(c.modified),
  text: c.text,
})

export function commentThreadsJson(path: string, threads: PdfCommentThread[]) {
  return {
    path,
    threads: threads.map((t) => ({
      id: t.id,
      page: t.page,
      kind: t.kind,
      markedText: t.markedText,
      author: t.author,
      created: iso(t.created),
      modified: iso(t.modified),
      text: t.text,
      replies: t.replies.map(commentJson),
    })),
  }
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}

export function glyphRuns(glyphs: Box[], rects: Box[]): { start: number; count: number }[] {
  const runs: { start: number; count: number }[] = []
  let next = -1
  glyphs.forEach((g, i) => {
    if (g.width === 0 && g.height === 0) {
      if (next === i) next = i + 1
      return
    }
    const cx = g.x + g.width / 2
    const cy = g.y + g.height / 2
    const inside = rects.some(
      (r) => cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height,
    )
    const last = runs[runs.length - 1]
    if (inside && last !== undefined && next === i) last.count = i - last.start + 1
    else if (inside) runs.push({ start: i, count: 1 })
    next = inside ? i + 1 : -1
  })
  return runs
}
