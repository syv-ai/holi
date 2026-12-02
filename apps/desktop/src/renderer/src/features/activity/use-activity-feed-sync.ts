import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { useEffect } from 'react'
import { toast } from 'sonner'

import { trpc } from '@/lib/trpc'
import { commitAuthorsEpochAtom, historyEpochsAtom, openedRemoteAtom } from '@/state/vaults'

import { activityFeedAtom, activityFeedRetryAtom } from './activity-feed'

/**
 * Keeps `activityFeedAtom` current for the open vault: read again whenever
 * its history moves (a commit, a merged pull) and when GitHub names more of
 * its people. Mounted once in the app shell, not in the popover, so the feed
 * is ready when it opens and stays live while it is.
 *
 * A failed read keeps the last good entries and says so once, as a toast with
 * Retry; the popover's button turns destructive until a read lands.
 */
export function useActivityFeedSync(): void {
  const remote = useAtomValue(openedRemoteAtom)
  const epochs = useAtomValue(historyEpochsAtom)
  const authors = useAtomValue(commitAuthorsEpochAtom)
  const retry = useAtomValue(activityFeedRetryAtom)
  const setRetry = useSetAtom(activityFeedRetryAtom)
  const store = useStore()

  useEffect(() => {
    if (store.get(activityFeedAtom).remote !== remote) {
      store.set(activityFeedAtom, { remote, entries: null, failed: false })
    }
    if (remote === null) return
    let live = true
    trpc.history.feed
      .query()
      .then((entries) => {
        if (live) store.set(activityFeedAtom, { remote, entries, failed: false })
      })
      .catch((err: unknown) => {
        if (!live) return
        const feed = store.get(activityFeedAtom)
        if (!feed.failed) {
          toast.error('Couldn’t read the vault’s activity.', {
            id: 'activity-feed',
            description: err instanceof Error ? err.message : String(err),
            action: { label: 'Retry', onClick: () => setRetry((n) => n + 1) },
          })
        }
        store.set(activityFeedAtom, { ...feed, failed: true })
      })
    return () => {
      live = false
    }
  }, [remote, epochs, authors, retry, store, setRetry])
}
