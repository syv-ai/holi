/** What the dock says about a row, kept pure so it can be tested. */
import type { SessionRow } from '../state/session-list'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "just now", "5 min ago", "3 h ago", "2 d ago", else the date. */
function ago(at: number, now: number): string {
  const elapsed = Math.max(0, now - at)
  if (elapsed < MINUTE) return 'just now'
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)} h ago`
  if (elapsed < 14 * DAY) return `${Math.floor(elapsed / DAY)} d ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** What a row says under its name: what it is doing, and since when. */
export function subline(row: SessionRow, now: number): string {
  const { item, state } = row
  const what =
    state === 'needs-you'
      ? `Needs you${item.waitingFor === undefined ? '' : `: ${item.waitingFor}`}`
      : state === 'working'
        ? 'Working…'
        : state === 'done'
          ? 'Done, unread'
          : item.by !== undefined
            ? `By ${item.by.name}`
            : 'Idle'
  return item.updatedAt > 0 ? `${what} · ${ago(item.updatedAt, now)}` : what
}
