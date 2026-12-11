import { atom } from 'jotai'

import type { trpc } from '@/lib/trpc'

export type FeedEntry = Awaited<ReturnType<typeof trpc.history.feed.query>>[number]

export interface ActivityFeed {
  remote: string | null
  entries: FeedEntry[] | null
  failed: boolean
}

export const activityFeedAtom = atom<ActivityFeed>({ remote: null, entries: null, failed: false })

export const activityFeedRetryAtom = atom(0)
