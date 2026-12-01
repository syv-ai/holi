/**
 * The rules of the agents' chat heads in the dock (docs/features/dock.md),
 * kept pure so they can be tested: the order the heads stand in, which of
 * them show when there are more than fit, and which changes of state are
 * worth a bubble over a head.
 */
import type { SessionRow, SessionRowState } from '../state/session-list'

/** How many heads the dock shows before the rest are a count. */
const HEADS_SHOWN = 6

/**
 * The heads' order: the open rows' keys, each where it first stood. A row
 * that opens joins at the end, nearest the tray, so the heads already there
 * never move under the pointer; one that closes leaves. The same order back
 * when nothing changed.
 */
export function keepOrder(order: readonly string[], keys: readonly string[]): readonly string[] {
  const open = new Set(keys)
  const kept = order.filter((key) => open.has(key))
  const known = new Set(kept)
  const fresh = keys.filter((key) => !known.has(key))
  if (fresh.length === 0 && kept.length === order.length) return order
  return [...kept, ...fresh]
}

/** The rows in the heads' order; a row the order does not have yet last. */
export function inOrder(rows: readonly SessionRow[], order: readonly string[]): SessionRow[] {
  const at = new Map(order.map((key, i) => [key, i]))
  const place = (row: SessionRow) => at.get(row.item.key) ?? Number.MAX_SAFE_INTEGER
  return [...rows].sort((a, b) => place(a) - place(b))
}

const RANK: Readonly<Record<SessionRowState, number>> = {
  'needs-you': 0,
  done: 1,
  working: 2,
  idle: 3,
}

/**
 * Which heads show, and which are behind the count. Past `max`, what needs
 * you and what finished unread show before what works and what idles, so
 * the count never hides something waiting; the shown keep their order.
 */
export function shownHeads(
  rows: readonly SessionRow[],
  max: number = HEADS_SHOWN,
): { shown: SessionRow[]; hidden: SessionRow[] } {
  if (rows.length <= max) return { shown: [...rows], hidden: [] }
  const picked = new Set(
    rows
      .map((row, i) => ({ row, i }))
      .sort((a, b) => RANK[a.row.state] - RANK[b.row.state] || a.i - b.i)
      .slice(0, max)
      .map(({ row }) => row),
  )
  return {
    shown: rows.filter((row) => picked.has(row)),
    hidden: rows.filter((row) => !picked.has(row)),
  }
}

/** What a head has to say in a bubble: it finished, or it waits on you. */
export interface Arrival {
  key: string
  kind: 'done' | 'needs-you'
}

/**
 * The rows whose state changed into something worth a bubble since `prev`
 * (key → state, as last seen): a turn that ended, or a question or a
 * permission that came up. A row not seen before says nothing, so opening
 * Holi or switching vault raises no bubbles.
 */
export function arrivals(
  prev: ReadonlyMap<string, SessionRowState>,
  rows: readonly SessionRow[],
): Arrival[] {
  const out: Arrival[] = []
  for (const row of rows) {
    const was = prev.get(row.item.key)
    if (was === undefined || was === row.state) continue
    if (row.state === 'needs-you') out.push({ key: row.item.key, kind: 'needs-you' })
    else if (was === 'working' && (row.state === 'done' || row.state === 'idle')) {
      out.push({ key: row.item.key, kind: 'done' })
    }
  }
  return out
}

/** The first line of a reply, for a bubble: no code marks, no bold, cut. */
export function firstLine(text: string, max = 120): string {
  const line =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? ''
  const plain = line.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}
