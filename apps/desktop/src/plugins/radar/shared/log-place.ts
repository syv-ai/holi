/**
 * Where a line of a case's log took place (docs/features/radar.md, Cases): the
 * mail, meeting, Dash task, conversation, pull request or note it was read
 * from. It is kept at the end of the line in the case's note as a Markdown
 * link, `· [Mail](mail:18c2…)`, so the note says where everything happened and
 * Radar's timeline opens it.
 *
 * The keeper names it; main keeps only a place it can stand behind
 * (`placeFor`): an item it showed the keeper, a mail thread or calendar event
 * by its id, or a file in the vault. A web address is never taken from the
 * keeper's words, only from an item's own. Pure and browser-safe.
 */
import { vaultRelPath } from '@holi/shared'
import type { CaseLink } from './cases'
import { sessionOf } from './progress'
import type { Item } from './rank'
import { SOURCE_IDS, type SourceId } from './signal'

/** A log line's place: what it is, and where it opens. */
export interface LogPlace {
  label: string
  /** A web address, an item's id (`mail:<thread>`, `dash:<task>`,
   *  `chats:<session>`, …) or a vault path. */
  href: string
}

/** Where a place opens. */
export type PlaceTarget =
  | { kind: 'page'; url: string }
  | { kind: 'mail'; thread: string }
  /** Calendar, on the line's day. */
  | { kind: 'calendar' }
  | { kind: 'dash'; task: string }
  | { kind: 'conversation'; session: string }
  | { kind: 'path'; path: string }
  /** An item with no place of its own: its sheet, while it is open. */
  | { kind: 'item'; id: string }

const WEB = /^https?:\/\//i
const MAIL = /^mail:(?:sent:)?([A-Za-z0-9_-]+)$/
const CALENDAR = /^calendar:[A-Za-z0-9_@.-]+$/

const sourceOf = (id: string): SourceId | null => {
  const prefix = /^([a-z]+):/.exec(id)?.[1]
  return SOURCE_IDS.find((s) => s === prefix) ?? null
}

/** The vault file an item's id names: a task file, a meeting's folder, the
 *  note a checkbox is in. */
function pathOfId(id: string): string | null {
  const m = /^(tasks|meetings|notes):(.+)$/.exec(id)
  if (m === null) return null
  const path = m[1] === 'notes' ? m[2]!.replace(/#[^#]*$/, '') : m[2]!
  try {
    return vaultRelPath(path)
  } catch {
    return null
  }
}

export function targetOf(href: string): PlaceTarget | null {
  if (WEB.test(href)) return { kind: 'page', url: href }
  const mail = MAIL.exec(href)
  if (mail !== null) return { kind: 'mail', thread: mail[1]! }
  if (CALENDAR.test(href)) return { kind: 'calendar' }
  if (/^dash:[\w-]+$/.test(href)) return { kind: 'dash', task: href.slice('dash:'.length) }
  if (/^chats:[\w-]+(~\d+)?$/.test(href)) return { kind: 'conversation', session: sessionOf(href) }
  const path = pathOfId(href)
  if (path !== null) return { kind: 'path', path }
  if (sourceOf(href) !== null) return { kind: 'item', id: href }
  try {
    return { kind: 'path', path: vaultRelPath(href) }
  } catch {
    return null
  }
}

const isMeeting = (path: string): boolean => /\.meeting(\/|$)/.test(path)

/** What a place is, in a word or two, by its item's source and kind. */
function labelOf(source: SourceId | null, kind?: string, path?: string): string {
  switch (source) {
    case 'mail':
      return 'Mail'
    case 'calendar':
      return 'Calendar'
    case 'dash':
      return 'Dash task'
    case 'chats':
      return 'Conversation'
    case 'github':
      return kind === 'issue' ? 'Issue' : 'Pull request'
    case 'meetings':
      return 'Meeting'
    case 'tasks':
      return 'Task'
    case 'notes':
      return 'Note'
    case 'discord':
      return 'Discord'
    case 'sessions':
      return 'Branch'
    case 'mcp':
      return 'Connected tool'
    case null:
      return path !== undefined && isMeeting(path) ? 'Meeting' : 'Note'
  }
}

/** Where an item took place. */
export function itemPlace(i: Item): LogPlace {
  const label = labelOf(i.source, i.kind, i.path)
  if (i.source === 'mail' || i.source === 'calendar' || i.source === 'dash') {
    return { label, href: i.signalId }
  }
  if (i.source === 'chats') return { label, href: `chats:${sessionOf(i.signalId)}` }
  if (i.path !== undefined) return { label, href: i.path }
  if (i.url !== undefined && WEB.test(i.url)) return { label, href: i.url }
  return { label, href: i.signalId }
}

/**
 * The place the keeper named for a log line, kept only when main can stand
 * behind it: an item it was shown (open, or one of the case's that went), a
 * mail thread or calendar event by its id, or a file in the vault. Null for
 * anything else, a web address of its own included.
 */
export function placeFor(
  where: string,
  items: readonly Item[],
  gone: readonly CaseLink[],
): LogPlace | null {
  const w = where.trim()
  const item = items.find((i) => i.id === w || i.signalId === w)
  if (item !== undefined) return itemPlace(item)
  if (WEB.test(w)) return null
  const source = sourceOf(w)
  if (gone.some((g) => g.id === w) || MAIL.test(w) || CALENDAR.test(w)) {
    return targetOf(w) === null ? null : { label: labelOf(source), href: w }
  }
  if (source !== null) return null
  try {
    const path = vaultRelPath(w)
    return { label: labelOf(null, undefined, path), href: path }
  } catch {
    return null
  }
}

/** A place as the end of a log line in the note. Spaces and brackets in a
 *  path are escaped, so the link stays one link. */
export const placeText = (p: LogPlace): string =>
  ` · [${p.label.replace(/[[\]]/g, '')}](${p.href.replace(/[ ()]/g, (c) => (c === ' ' ? '%20' : c === '(' ? '%28' : '%29'))})`

const PLACE_AT_END = /\s+·\s+\[([^\]\n]+)\]\(([^)\s]+)\)\s*$/

/** A log line's text and its place, when it ends with one. */
export function splitPlace(line: string): { text: string; place?: LogPlace } {
  const m = PLACE_AT_END.exec(line)
  if (m === null) return { text: line }
  const raw = m[2]!
  const href = WEB.test(raw)
    ? raw
    : raw.replace(/%(20|28|29)/g, (_, c: string) => (c === '20' ? ' ' : c === '28' ? '(' : ')'))
  return { text: line.slice(0, m.index), place: { label: m[1]!, href } }
}

/** The source a place is of, for its colour; null for a page of no source
 *  Radar reads. */
export function placeSource(p: LogPlace): SourceId | null {
  const t = targetOf(p.href)
  switch (t?.kind) {
    case undefined:
      return null
    case 'mail':
    case 'calendar':
    case 'dash':
      return t.kind
    case 'conversation':
      return 'chats'
    case 'item':
      return sourceOf(t.id)
    case 'path':
      return isMeeting(t.path) ? 'meetings' : 'notes'
    case 'page':
      return /^https:\/\/github\.com\//i.test(t.url)
        ? 'github'
        : /^https:\/\/(\w+\.)?discord\.com\//i.test(t.url)
          ? 'discord'
          : null
  }
}
