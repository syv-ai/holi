/**
 * What a card says at a glance (docs/features/radar.md, What the person
 * touches): how urgent it is, who it is between me and, what it holds up
 * or was held up by, and whether it lies untouched so long it is likely
 * stale. One of each at most. What its Dash task is doing has a panel of its own (`dash-status.tsx`).
 */
import { isBlocked, type Item } from '../shared/rank'

export interface ItemBadge {
  text: string
  variant: 'destructive' | 'warning' | 'info' | 'success' | 'secondary'
}

const DAY_MS = 24 * 60 * 60_000

/** Days from today to `date`, by the calendar: 0 today, 1 tomorrow. */
function daysTo(date: Date, now: number): number {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((day(date) - day(new Date(now))) / DAY_MS)
}

/** How urgent: overdue, due soon, urgent, or pinned; null when nothing presses. */
function urgencyOf(item: Item, now: number): ItemBadge | null {
  if (item.due !== undefined) {
    const due = new Date(item.due)
    if (!Number.isNaN(due.getTime())) {
      // A date alone is due all that day.
      const end = item.due.length <= 10 ? due.getTime() + DAY_MS : due.getTime()
      if (end < now) return { text: 'Overdue', variant: 'destructive' }
      const days = daysTo(due, now)
      if (days <= 0) return { text: 'Due today', variant: 'warning' }
      if (days === 1) return { text: 'Due tomorrow', variant: 'warning' }
      const when = due.toLocaleDateString(
        [],
        days < 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' },
      )
      return { text: `Due ${when}`, variant: 'secondary' }
    }
  }
  if (item.tier === 1) return { text: 'Urgent', variant: 'destructive' }
  if (item.pinned) return { text: 'Pinned', variant: 'secondary' }
  return null
}

/** Who it is between: whom to answer, chase or wait on. */
function personOf(item: Item): ItemBadge | null {
  const who = item.who
  if (who === undefined) return null
  // Nobody is chased for what cannot start yet.
  if (isBlocked(item)) return { text: `Later: ${who}`, variant: 'secondary' }
  if (item.kind === 'follow-up') return { text: `Chase ${who}`, variant: 'info' }
  if (item.stance === 'blocking') {
    if (item.kind === 'review') return { text: `Review for ${who}`, variant: 'warning' }
    if (item.kind === 'message' || item.kind === 'invite') {
      return { text: `Answer ${who}`, variant: 'warning' }
    }
    return { text: `${who} waits`, variant: 'warning' }
  }
  if (item.stance === 'waiting') return { text: `Waiting on ${who}`, variant: 'secondary' }
  return null
}

/** What waits for it, or that what it waited for has closed. */
function linkOf(item: Item): ItemBadge | null {
  if (item.released !== undefined) return { text: 'Unlocked', variant: 'success' }
  const n = item.unlocks?.length ?? 0
  return n === 0 ? null : { text: `Unlocks ${n}`, variant: 'secondary' }
}

/** Untouched so long it is likely a leftover to tidy up: said quietly. */
const staleOf = (item: Item): ItemBadge | null =>
  item.stale === true ? { text: 'Stale', variant: 'secondary' } : null

export function badgesOf(item: Item, now: number): ItemBadge[] {
  return [urgencyOf(item, now), personOf(item), linkOf(item), staleOf(item)].filter(
    (b): b is ItemBadge => b !== null,
  )
}
