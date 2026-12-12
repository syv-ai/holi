import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isSecretPath,
  OS_JUNK_FILES,
  vaultRelPath,
  type MdxExecutionRef,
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
  representation?: 'text' | 'fingerprint'
  publication?: string
  mdxExecution?: MdxExecutionRef
}

export function useDisplayedRevision({
  remote,
  path,
  displayed,
  version,
  matches,
  representation = 'text',
  publication,
  mdxExecution,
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
    const captured =
      representation === 'fingerprint'
        ? trpc.subscriptions.fingerprintForDisplay
            .query({ remote, path, ...(publication === undefined ? {} : { publication }) })
            .then((result) => ({ value: result.fingerprint, receipt: result.receipt }))
        : trpc.subscriptions.readForDisplay
            .query({ remote, path, ...(mdxExecution === undefined ? {} : { mdxExecution }) })
            .then((result) => ({ value: result.text, receipt: result.receipt }))
    captured
      .then(async (result) => {
        const displayedValue = result.value
        if (
          !live ||
          generation.current !== request ||
          store.get(activeRemoteAtom) !== remote ||
          store.get(activeRemoteRevisionValueAtom) !== activeRevision ||
          store.get(sessionAtom) !== session ||
          store.get(subscriptionEpochAtom) !== subscriptionEpoch ||
          historyEpoch(store.get(historyEpochsAtom), path) !== epoch ||
          displayedValue == null ||
          !matchesRef.current(displayedValue)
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
        } catch {}
      })
      .catch(() => {})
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
    representation,
    publication,
    mdxExecution,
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
