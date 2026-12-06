import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isSecretPath,
  OS_JUNK_FILES,
  vaultRelPath,
} from '@holi/shared'
import { useAtomValue, useStore } from 'jotai'
import { useLayoutEffect, useRef } from 'react'

import { trpc } from '@/lib/trpc'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  historyEpoch,
  historyEpochsAtom,
} from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'
import { invalidateUnread } from '@/state/unread'

interface DisplayedRevisionOptions {
  remote: string | null
  path: string
  displayed: boolean
  version: unknown
  matches: (capturedText: string) => boolean
}

/** Acknowledge a subscribed revision only when the visible editor already proves it displays it. */
export function useDisplayedRevision({
  remote,
  path,
  displayed,
  version,
  matches,
}: DisplayedRevisionOptions): void {
  const store = useStore()
  const activeRemote = useAtomValue(activeRemoteAtom)
  const activeRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const historyEpochs = useAtomValue(historyEpochsAtom)
  const epoch = historyEpoch(historyEpochs, path)
  const subscriptionEpoch = useAtomValue(subscriptionEpochAtom)
  const session = useAtomValue(sessionAtom)
  const matchesRef = useRef(matches)
  matchesRef.current = matches
  const generation = useRef(0)

  // Layout cleanup invalidates pending work before a stale promise can observe the next render.
  useLayoutEffect(() => {
    const request = ++generation.current
    if (
      !displayed ||
      remote === null ||
      activeRemote !== remote ||
      session == null ||
      !eligible(path)
    )
      return
    let live = true
    trpc.subscriptions.readForDisplay
      .query({ remote, path })
      .then(async (result) => {
        if (
          !live ||
          generation.current !== request ||
          store.get(activeRemoteAtom) !== remote ||
          store.get(activeRemoteRevisionValueAtom) !== activeRevision ||
          store.get(sessionAtom) !== session ||
          store.get(subscriptionEpochAtom) !== subscriptionEpoch ||
          historyEpoch(store.get(historyEpochsAtom), path) !== epoch ||
          !matchesRef.current(result.text)
        )
          return
        if (!result.receipt) return
        try {
          await trpc.subscriptions.acknowledgeDisplay.mutate({
            remote,
            path,
            receipt: result.receipt,
          })
          if (live && generation.current === request && store.get(activeRemoteAtom) === remote)
            invalidateUnread(store, remote)
        } catch {
          // Proof is best-effort; ordinary editing is independent of it.
        }
      })
      .catch(() => {
        // A failed proof read never falls back to an unguarded editing read.
      })
    return () => {
      live = false
      generation.current = request + 1
    }
  }, [
    remote,
    path,
    displayed,
    version,
    activeRemote,
    activeRevision,
    epoch,
    subscriptionEpoch,
    session,
    store,
  ])
}

function eligible(path: string): boolean {
  try {
    const base = path.slice(path.lastIndexOf('/') + 1)
    return (
      vaultRelPath(path) === path &&
      path !== '.holi' &&
      !path.startsWith('.holi/') &&
      !isInIgnoredDir(path) &&
      !isLocalOnlyPath(path) &&
      !isSecretPath(path) &&
      !base.startsWith('.holi-tmp-') &&
      !OS_JUNK_FILES.some((name) => name === base)
    )
  } catch {
    return false
  }
}
