/**
 * The vault's activity feed (docs/features/activity.md): who changed what
 * lately, newest first. Kept in the app shell (`use-activity-feed-sync.ts`)
 * so the popover opens on what is already read and new commits arrive while
 * it is open.
 */
import { atom } from 'jotai'

import type { trpc } from '@/lib/trpc'

export type FeedEntry = Awaited<ReturnType<typeof trpc.history.feed.query>>[number]

export interface ActivityFeed {
  /** The vault the entries are from. */
  remote: string | null
  /** Null until the first read lands. */
  entries: FeedEntry[] | null
  /** The last read failed; the entries, if any, are the last good ones. */
  failed: boolean
}

export const activityFeedAtom = atom<ActivityFeed>({ remote: null, entries: null, failed: false })

/** Bumped to read the feed again after a failure. */
export const activityFeedRetryAtom = atom(0)
