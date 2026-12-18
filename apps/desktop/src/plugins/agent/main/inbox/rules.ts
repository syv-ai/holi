import type { SessionSummary } from '../claude/listing'

export const INBOX_FILE = '.holi/state/inbox.local.json'

/** @public */
export const INBOX_CAP = 50

/** @public */
export const REPEAT_MS = 5 * 60_000

/** @public */
export const BANNER_GAP_MS = 30_000

export interface InboxNotice {
  title: string
  line: string
  path?: string
  session?: string
}

export interface InboxEntry extends InboxNotice {
  id: string
  at: string
}

export interface InboxFile {
  entries: InboxEntry[]
  seen: string | null
}

export interface InboxView {
  entries: InboxEntry[]
  unread: number
}

const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

function toEntry(value: unknown): InboxEntry | null {
  if (value === null || typeof value !== 'object') return null
  const r = value as Record<string, unknown>
  if (!text(r['id']) || !text(r['at']) || !text(r['title']) || typeof r['line'] !== 'string') {
    return null
  }
  return {
    id: r['id'],
    at: r['at'],
    title: r['title'],
    line: r['line'],
    ...(text(r['path']) ? { path: r['path'] } : {}),
    ...(text(r['session']) ? { session: r['session'] } : {}),
  }
}

export function parseInbox(raw: unknown): InboxFile {
  if (raw === null || typeof raw !== 'object') return { entries: [], seen: null }
  const r = raw as Record<string, unknown>
  const entries = Array.isArray(r['entries'])
    ? r['entries'].map(toEntry).filter((e): e is InboxEntry => e !== null)
    : []
  return { entries: entries.slice(0, INBOX_CAP), seen: text(r['seen']) ? r['seen'] : null }
}

const sameNotice = (a: InboxNotice, b: InboxNotice): boolean =>
  a.title === b.title && a.line === b.line && a.path === b.path && a.session === b.session

export function admit(
  file: InboxFile,
  notice: InboxNotice,
  now: number,
  lastBanner: number | null,
): { kind: 'repeat' } | { kind: 'new'; banner: boolean } {
  const repeat = file.entries.some(
    (e) => sameNotice(e, notice) && now - Date.parse(e.at) < REPEAT_MS,
  )
  if (repeat) return { kind: 'repeat' }
  return { kind: 'new', banner: lastBanner === null || now - lastBanner >= BANNER_GAP_MS }
}

export const withEntry = (file: InboxFile, entry: InboxEntry): InboxFile => ({
  ...file,
  entries: [entry, ...file.entries].slice(0, INBOX_CAP),
})

export const withoutEntry = (file: InboxFile, id: string): InboxFile => ({
  ...file,
  entries: file.entries.filter((e) => e.id !== id),
})

/** @public */
export function unreadCount(file: InboxFile): number {
  if (file.seen === null) return file.entries.length
  const seen = Date.parse(file.seen)
  return file.entries.filter((e) => Date.parse(e.at) > seen).length
}

export const viewOf = (file: InboxFile): InboxView => ({
  entries: file.entries,
  unread: unreadCount(file),
})

export function enteredNeedsYou(
  waiting: ReadonlySet<string>,
  sessions: readonly SessionSummary[],
): { entered: SessionSummary[]; waiting: Set<string> } {
  const now = sessions.filter((s) => s.state === 'needs-you')
  return {
    entered: now.filter((s) => !waiting.has(s.id)),
    waiting: new Set(now.map((s) => s.id)),
  }
}
