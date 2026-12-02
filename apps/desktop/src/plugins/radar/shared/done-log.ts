/**
 * The record of finished work (docs/features/radar.md, Finished work): one
 * JSON line for each item that closed, by the person or by its source, kept
 * in the vault for good so the person can study it later, and one for an
 * item brought back. State keeps a month of closes for the window; this
 * keeps everything.
 *
 * Each machine writes a file of its own per month, and only ever adds to it,
 * so two machines' syncs never meet in one file.
 */
import { fenceUntrusted } from '@holi/shared'
import type { Item } from './rank'
import type { Closed, SignalKind, SourceId } from './signal'

/** The folder the record lives in, in the vault. */
const DONE_FOLDER = 'Radar/done'

/** Why the person closed an item, when they said so (Close with a note):
 *  what a later model learns what counts as their work from. */
export const CLOSE_WHYS = ['finished', 'not-mine', 'not-a-task', 'elsewhere', 'instead'] as const
export type CloseWhy = (typeof CLOSE_WHYS)[number]

export const CLOSE_WHY_LABEL: Readonly<Record<CloseWhy, string>> = {
  finished: 'Finished',
  'not-mine': 'Not mine',
  'not-a-task': 'Not a task',
  elsewhere: 'The real task is elsewhere',
  instead: 'Something else instead',
}

/** The longest note kept. */
export const CLOSE_NOTE_LIMIT = 1000

/** What the person said when they closed an item. State keeps the newest
 *  (`CLOSE_NOTES_KEPT`) for the tidy-up to learn from; the record keeps
 *  every one, as a `noted` line. */
export interface CloseNote {
  id: string
  title: string
  source: SourceId
  kind: SignalKind
  project?: string
  why?: CloseWhy
  note?: string
  at: string
}

export const CLOSE_NOTES_KEPT = 60

export interface DoneLine {
  /** `noted` is what the person said as they closed it, beside its
   *  `closed` line. */
  event: 'closed' | 'reopened' | 'noted'
  /** When it closed, or was brought back. */
  at: string
  id: string
  title?: string
  source?: SourceId
  kind?: SignalKind
  project?: string
  who?: string
  url?: string
  path?: string
  /** Since when Radar had it as it was when it closed. */
  since?: string
  due?: string
  pinned?: true
  /** Who closed it: the person (Done, or yes to a suggestion), its source
   *  (a pull request merged, a mail answered, a Dash task archived there), or
   *  Radar, as later work settled one of its own readings. */
  by?: 'you' | 'source' | 'radar'
  /** The open item the same work went on as, when later work settled it. */
  into?: string
  reason?: string
  /** On a `noted` line: why, in one of `CLOSE_WHYS`, and the person's words. */
  why?: CloseWhy
  note?: string
  /** On a `noted` line: what Radar said of the item then (its reason and
   *  next step), the guess the note corrects. */
  said?: string
  next?: string
}

/** The closes in `after` that `before` did not have. */
export function newCloses(before: readonly Closed[], after: readonly Closed[]): Closed[] {
  const had = new Set(before.map((c) => `${c.id}@${c.at}`))
  return after.filter((c) => !had.has(`${c.id}@${c.at}`))
}

/** One close as a line, with what the item was when it closed when Radar
 *  still had it. */
export function closedLine(c: Closed, item: Item | undefined): DoneLine {
  const project = item?.project ?? c.project
  return {
    event: 'closed',
    at: c.at,
    id: c.id,
    title: c.title,
    source: c.source,
    by: c.byPerson === true ? 'you' : c.byRadar === true ? 'radar' : 'source',
    ...(c.into === undefined ? {} : { into: c.into }),
    ...(c.reason === undefined ? {} : { reason: c.reason }),
    ...(project === undefined ? {} : { project }),
    ...(item === undefined
      ? {}
      : {
          kind: item.kind,
          since: item.at,
          ...(item.who === undefined ? {} : { who: item.who }),
          ...(item.url === undefined ? {} : { url: item.url }),
          ...(item.path === undefined ? {} : { path: item.path }),
          ...(item.due === undefined ? {} : { due: item.due }),
          ...(item.pinned ? { pinned: true as const } : {}),
        }),
  }
}

/** The note as a line of the record, with the item as Radar had it. */
export function notedLine(n: CloseNote, item: Item): DoneLine {
  return {
    event: 'noted',
    at: n.at,
    id: n.id,
    title: n.title,
    source: n.source,
    kind: n.kind,
    by: 'you',
    since: item.at,
    said: item.reason,
    ...(n.project === undefined ? {} : { project: n.project }),
    ...(item.who === undefined ? {} : { who: item.who }),
    ...(item.url === undefined ? {} : { url: item.url }),
    ...(item.path === undefined ? {} : { path: item.path }),
    ...(item.next === undefined ? {} : { next: item.next }),
    ...(n.why === undefined ? {} : { why: n.why }),
    ...(n.note === undefined ? {} : { note: n.note }),
  }
}

/** The notes as the tidy-up reads them, newest first. Titles come from
 *  many people, so the list is fenced. */
export function closeNotesText(notes: readonly CloseNote[]): string {
  if (notes.length === 0) return ''
  return fenceUntrusted(
    notes
      .map((n) =>
        [
          `${n.at.slice(0, 10)} closed "${n.title}" (${n.source}/${n.kind}${n.project === undefined ? '' : `, ${n.project}`})`,
          n.why === undefined ? '' : CLOSE_WHY_LABEL[n.why],
          n.note ?? '',
        ]
          .filter((p) => p !== '')
          .join(': '),
      )
      .join('\n'),
    'web',
  )
}

/** A machine's name as it can stand in a file name: never `.local`, which
 *  would make the file machine-local and keep it out of the vault. */
export function machineName(hostname: string): string {
  const name = hostname
    .toLowerCase()
    .replace(/\.local$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return name === '' ? 'machine' : name
}

/** The file a line written at `at` goes in: this machine's, for its month. */
export const doneLogPath = (at: string, machine: string): string =>
  `${DONE_FOLDER}/${at.slice(0, 7)}.${machine}.jsonl`
