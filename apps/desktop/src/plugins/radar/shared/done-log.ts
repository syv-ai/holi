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
import type { Item } from './rank'
import type { Closed, SignalKind, SourceId } from './signal'

/** The folder the record lives in, in the vault. */
const DONE_FOLDER = 'Radar/done'

export interface DoneLine {
  event: 'closed' | 'reopened'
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
  /** Who closed it: the person (Done, or yes to a suggestion), or its source
   *  (a pull request merged, a mail answered, a Dash task archived there). */
  by?: 'you' | 'source'
  reason?: string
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
    by: c.byPerson === true ? 'you' : 'source',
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
