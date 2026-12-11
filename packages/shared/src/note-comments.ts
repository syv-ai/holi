import { formatRecord } from './app-store'
import { fileKind } from './file-kind'
import { isAgentSurfacePath } from './path-safety'
import { mentionedLogins, sameLogin } from './logins'

export const COMMENTS_DIR = '.holi/comments'

export function commentsPathFor(notePath: string): string {
  return `${COMMENTS_DIR}/${notePath}.json`
}

export function isCommentableNote(
  path: string,
  claims: readonly { match(path: string): boolean }[],
): boolean {
  return (
    fileKind(path) === 'markdown' && !claims.some((c) => c.match(path)) && !isAgentSurfacePath(path)
  )
}

export function notePathOfComments(path: string): string | null {
  if (!path.startsWith(`${COMMENTS_DIR}/`) || !path.endsWith('.json')) return null
  const note = path.slice(COMMENTS_DIR.length + 1, -'.json'.length)
  return note === '' ? null : note
}

export const ANCHOR_CONTEXT = 32

export interface CommentAnchor {
  quote: string
  prefix: string
  suffix: string
  line: number
}

export interface NoteComment {
  id: string
  author: string
  agent?: true
  at: string
  body: string
}

export interface CommentStatus {
  resolved: boolean
  by: string
  at: string
}

export interface CommentThread {
  id: string
  anchor: CommentAnchor
  comments: NoteComment[]
  status: CommentStatus | null
}

export interface CommentsFile {
  threads: Record<string, unknown>
  [key: string]: unknown
}

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

const objectOr = (v: unknown): Json => (isObject(v) ? v : {})

const str = (v: unknown): v is string => typeof v === 'string'

function readAnchor(v: unknown): CommentAnchor | null {
  if (!isObject(v) || !str(v.quote) || v.quote === '') return null
  const line = typeof v.line === 'number' && Number.isInteger(v.line) && v.line > 0 ? v.line : 1
  return {
    quote: v.quote,
    prefix: str(v.prefix) ? v.prefix : '',
    suffix: str(v.suffix) ? v.suffix : '',
    line,
  }
}

function readComment(v: unknown): Omit<NoteComment, 'id'> | null {
  if (!isObject(v) || !str(v.author) || !str(v.at) || !str(v.body)) return null
  return { author: v.author, at: v.at, body: v.body, ...(v.agent === true ? { agent: true } : {}) }
}

function readStatus(v: unknown): CommentStatus | null {
  if (!isObject(v) || typeof v.resolved !== 'boolean' || !str(v.by) || !str(v.at)) return null
  return { resolved: v.resolved, by: v.by, at: v.at }
}

function readThread(id: string, v: unknown): CommentThread | null {
  if (!isObject(v)) return null
  const anchor = readAnchor(v.anchor)
  if (anchor === null) return null
  const comments: NoteComment[] = []
  for (const [cid, c] of Object.entries(objectOr(v.comments))) {
    const comment = readComment(c)
    if (comment !== null) comments.push({ id: cid, ...comment })
  }
  if (comments.length === 0) return null
  return { id, anchor, comments: comments.sort(byTime), status: readStatus(v.status) }
}

export function parseCommentsFile(text: string): CommentsFile | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(raw)) return null
  if (raw.threads !== undefined && !isObject(raw.threads)) return null
  return { ...raw, threads: objectOr(raw.threads) }
}

export const emptyCommentsFile = (): CommentsFile => ({ threads: {} })

export function formatCommentsFile(file: CommentsFile): string {
  return formatRecord(file)
}

const byTime = (a: { at: string; id: string }, b: { at: string; id: string }): number =>
  a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0

export function commentThreads(file: CommentsFile): CommentThread[] {
  const threads = Object.entries(file.threads).flatMap(([id, t]) => readThread(id, t) ?? [])
  const opened = (t: CommentThread) => t.comments[0]?.at ?? ''
  return threads.sort(
    (a, b) =>
      a.anchor.line - b.anchor.line ||
      (opened(a) < opened(b) ? -1 : opened(a) > opened(b) ? 1 : 0) ||
      (a.id < b.id ? -1 : 1),
  )
}

export const isResolved = (t: { status: CommentStatus | null }): boolean =>
  t.status?.resolved === true

export function withThread(
  file: CommentsFile,
  id: string,
  anchor: CommentAnchor,
  comment: NoteComment,
): CommentsFile {
  const { id: cid, ...rest } = comment
  return { ...file, threads: { ...file.threads, [id]: { anchor, comments: { [cid]: rest } } } }
}

function withThreadEdit(
  file: CommentsFile,
  threadId: string,
  edit: (thread: Json) => Json,
): CommentsFile | null {
  const thread = file.threads[threadId]
  if (!isObject(thread) || readThread(threadId, thread) === null) return null
  return { ...file, threads: { ...file.threads, [threadId]: edit(thread) } }
}

export function withReply(
  file: CommentsFile,
  threadId: string,
  comment: NoteComment,
): CommentsFile | null {
  const { id: cid, ...rest } = comment
  return withThreadEdit(file, threadId, (t) => ({
    ...t,
    comments: { ...objectOr(t.comments), [cid]: rest },
  }))
}

export function withStatus(
  file: CommentsFile,
  threadId: string,
  status: CommentStatus,
): CommentsFile | null {
  return withThreadEdit(file, threadId, (t) => ({ ...t, status }))
}

function lineStarts(doc: string): number[] {
  const out = [0]
  for (let i = doc.indexOf('\n'); i !== -1; i = doc.indexOf('\n', i + 1)) out.push(i + 1)
  return out
}

function lineAt(starts: readonly number[], pos: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= pos) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

export function anchorAt(doc: string, from: number, to: number): CommentAnchor {
  return {
    quote: doc.slice(from, to),
    prefix: doc.slice(Math.max(0, from - ANCHOR_CONTEXT), from),
    suffix: doc.slice(to, to + ANCHOR_CONTEXT),
    line: lineAt(lineStarts(doc), from),
  }
}

function occurrences(doc: string, needle: string): number[] {
  const out: number[] = []
  if (needle === '') return out
  for (let i = doc.indexOf(needle); i !== -1; i = doc.indexOf(needle, i + 1)) out.push(i)
  return out
}

function contextScore(doc: string, from: number, to: number, a: CommentAnchor): number {
  let score = 0
  while (
    score < a.prefix.length &&
    from - score - 1 >= 0 &&
    doc[from - score - 1] === a.prefix[a.prefix.length - score - 1]
  ) {
    score++
  }
  let after = 0
  while (after < a.suffix.length && doc[to + after] === a.suffix[after]) after++
  return score + after
}

export interface AnchorRange {
  from: number
  to: number
}

function best(
  doc: string,
  lines: () => readonly number[],
  a: CommentAnchor,
  candidates: AnchorRange[],
): AnchorRange | null {
  let pick: AnchorRange | null = null
  let pickScore = -1
  let pickDistance = Infinity
  for (const c of candidates) {
    const score = contextScore(doc, c.from, c.to, a)
    const distance = Math.abs(lineAt(lines(), c.from) - a.line)
    if (score > pickScore || (score === pickScore && distance < pickDistance)) {
      pick = c
      pickScore = score
      pickDistance = distance
    }
  }
  return pick
}

const MIN_PIECE = 6

export function locateAnchor(doc: string, anchor: CommentAnchor): AnchorRange | null {
  const q = anchor.quote
  let starts: number[] | null = null
  const lines = () => (starts ??= lineStarts(doc))
  const exact = occurrences(doc, q).map((from) => ({ from, to: from + q.length }))
  if (exact.length > 0) return best(doc, lines, anchor, exact)

  const longest = Math.max(q.length * 2, q.length + 64)
  const bracketed: AnchorRange[] = []
  if (anchor.prefix.length >= MIN_PIECE && anchor.suffix.length >= MIN_PIECE) {
    for (const p of occurrences(doc, anchor.prefix)) {
      const from = p + anchor.prefix.length
      const s = doc.indexOf(anchor.suffix, from)
      if (s > from && s - from <= longest) bracketed.push({ from, to: s })
    }
  }
  if (bracketed.length > 0) return best(doc, lines, anchor, bracketed)

  const piece = Math.floor(q.length / 3)
  if (piece < MIN_PIECE) return null
  const head = q.slice(0, piece)
  const tail = q.slice(-piece)
  const ends: AnchorRange[] = []
  for (const h of occurrences(doc, head)) {
    const t = doc.indexOf(tail, h + head.length)
    if (t === -1) continue
    const to = t + tail.length
    if (to - h >= q.length / 2 && to - h <= q.length * 1.5 + 16) ends.push({ from: h, to })
  }
  return best(doc, lines, anchor, ends)
}

const same = (a: unknown, b: unknown): boolean =>
  a === b || (a !== undefined && b !== undefined && formatRecord(a) === formatRecord(b))

function pick(
  base: unknown,
  ours: unknown,
  theirs: unknown,
  both: (ours: unknown, theirs: unknown) => unknown,
): unknown {
  if (same(ours, theirs) || same(theirs, base)) return ours
  if (same(ours, base)) return theirs
  if (ours === undefined) return theirs
  if (theirs === undefined) return ours
  return both(ours, theirs)
}

function mergeKeyed(
  base: Json,
  ours: Json,
  theirs: Json,
  both: (ours: unknown, theirs: unknown, base: unknown, key: string) => unknown,
): Json {
  const out: Json = {}
  const keys = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])
  const at = (o: Json, key: string) => (Object.hasOwn(o, key) ? o[key] : undefined)
  for (const key of keys) {
    const b = at(base, key)
    const value = pick(b, at(ours, key), at(theirs, key), (o, t) => both(o, t, b, key))
    if (value !== undefined) out[key] = value
  }
  return out
}

class BothChanged extends Error {}

const conflict = (): never => {
  throw new BothChanged()
}

function laterStatus(ours: unknown, theirs: unknown): unknown {
  const o = readStatus(ours)
  const t = readStatus(theirs)
  if (o === null) return t === null ? ours : theirs
  return t !== null && t.at > o.at ? theirs : ours
}

function mergeThread(ours: unknown, theirs: unknown, base: unknown): unknown {
  if (!isObject(ours) || !isObject(theirs)) return conflict()
  return mergeKeyed(objectOr(base), ours, theirs, (o, t, b, key) =>
    key === 'comments' && isObject(o) && isObject(t)
      ? mergeKeyed(objectOr(b), o, t, conflict)
      : key === 'status'
        ? laterStatus(o, t)
        : conflict(),
  )
}

export function mergeCommentsText(
  base: string | null,
  ours: string,
  theirs: string,
): { ok: true; text: string } | { ok: false; reason: string } {
  const b = base === null ? emptyCommentsFile() : parseCommentsFile(base)
  const o = parseCommentsFile(ours)
  const t = parseCommentsFile(theirs)
  if (b === null || o === null || t === null) return { ok: false, reason: 'not a comments file' }
  try {
    const merged = mergeKeyed(b, o, t, (oo, tt, bb, key) =>
      key === 'threads'
        ? mergeKeyed(objectOr(bb), objectOr(oo), objectOr(tt), mergeThread)
        : conflict(),
    )
    return { ok: true, text: formatCommentsFile({ ...merged, threads: objectOr(merged.threads) }) }
  } catch (err) {
    if (err instanceof BothChanged)
      return { ok: false, reason: 'both sides changed the same value' }
    throw err
  }
}

export interface CommentMention {
  threadId: string
  comment: NoteComment
  quote: string
}

export function newMentions(
  before: CommentsFile | null,
  after: CommentsFile,
  login: string,
): CommentMention[] {
  const me = login.toLowerCase()
  const out: CommentMention[] = []
  for (const thread of commentThreads(after)) {
    const had = objectOr(objectOr(before?.threads[thread.id]).comments)
    for (const comment of thread.comments) {
      if (Object.hasOwn(had, comment.id)) continue
      if (sameLogin(comment.author, login)) continue
      if (!mentionedLogins(comment.body).includes(me)) continue
      out.push({ threadId: thread.id, comment, quote: thread.anchor.quote })
    }
  }
  return out
}

export const loginOf = (author: string): string =>
  author.replace(/[^A-Za-z0-9-]/g, '').slice(0, 39) || 'Someone'

function idOf(id: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '(unprintable id)'
}

function minute(iso: string, timeZone: string | undefined): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'at an unknown time'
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

export const commentByline = (c: Pick<NoteComment, 'author' | 'agent'>): string =>
  c.agent === true ? `${c.author} via agent` : c.author

export interface LocatedThread extends CommentThread {
  line: number | null
}

const visible = (text: string): string => text.replace(/\p{Cf}/gu, '')

const quoted = (text: string): string[] =>
  visible(text)
    .split(/\r\n|[\r\n\u2028\u2029\u0085\v\f]/)
    .map((line) => `  > ${line}`.trimEnd())

export function formatNoteComments(
  path: string,
  threads: LocatedThread[],
  opts: { timeZone?: string } = {},
): string {
  if (threads.length === 0) return `No comments on ${path}.`
  const open = threads.filter((t) => !isResolved(t)).length
  const count = [
    `${open} open`,
    ...(threads.length > open ? [`${threads.length - open} resolved`] : []),
  ].join(', ')
  const blocks = threads.map((t) => {
    const where = t.line === null ? 'detached, the passage is gone' : `line ${t.line}`
    const on = visible(t.anchor.quote)
      .replace(/[\s\u0085]+/g, ' ')
      .trim()
    const lines = [`Thread ${idOf(t.id)} on "${on}" (${where})`]
    t.comments.forEach((c, i) => {
      const lead = i === 0 ? '' : 'Reply, '
      const by = commentByline({ ...c, author: loginOf(c.author) })
      lines.push(`  ${lead}${by}, ${minute(c.at, opts.timeZone)}`, ...quoted(c.body))
    })
    if (t.status !== null) {
      const verb = t.status.resolved ? 'Resolved' : 'Reopened'
      lines.push(`  ${verb} by ${loginOf(t.status.by)}, ${minute(t.status.at, opts.timeZone)}`)
    }
    return lines.join('\n')
  })
  return [`[From ${path}, ${count}]`, ...blocks].join('\n\n')
}
