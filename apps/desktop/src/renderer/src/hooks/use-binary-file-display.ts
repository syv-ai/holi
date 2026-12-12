import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'jotai'

import { trpc } from '@/lib/trpc'
import { invalidateUnread } from '@/state/unread'
import { documentRunsAtom, locksDocument } from '@/state/document-runs'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  historyEpoch,
  historyEpochsAtom,
} from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'

type BinarySource = { bytes: Uint8Array; generation: number }
type BinaryDisplay = {
  source: BinarySource | null
  error: string | null
  retry: () => void
  presented: (generation: number) => void
  failed: (generation: number, message?: string) => void
}

export function useBinaryFileDisplay({
  remote,
  path,
  visible = true,
  focused = visible,
  version,
}: {
  remote: string | null
  path: string
  visible?: boolean
  focused?: boolean
  version?: string | null
}): BinaryDisplay {
  const store = useStore()
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ source: BinarySource | null; error: string | null }>({
    source: null,
    error: null,
  })
  const generation = useRef(0)
  const handle = useRef<{
    id: number
    receipt: string | null
    retired: boolean
    remote: string
    revision: number | null
    session: unknown
    subscriptionEpoch: number
    epoch: number
  } | null>(null)
  const acknowledged = useRef(new Set<number>())

  const retire = useCallback(() => {
    if (handle.current) handle.current.retired = true
    handle.current = null
  }, [])

  useLayoutEffect(() => {
    const id = ++generation.current
    retire()
    setResult({ source: null, error: null })
    const activeRemote = store.get(activeRemoteAtom)
    const activeRevision = store.get(activeRemoteRevisionValueAtom)
    const session = store.get(sessionAtom)
    const epochs = store.get(historyEpochsAtom)
    const epoch = historyEpoch(epochs, path)
    const subscriptionEpoch = store.get(subscriptionEpochAtom)
    const current = () =>
      generation.current === id &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === activeRevision &&
      store.get(sessionAtom) === session &&
      store.get(subscriptionEpochAtom) === subscriptionEpoch &&
      historyEpoch(store.get(historyEpochsAtom), path) === epoch
    if (!remote || activeRemote !== remote || session == null) return retire
    let live = true
    void Promise.all([
      trpc.files.read.query({ remote, path }),
      trpc.subscriptions.fingerprintForDisplay.query({ remote, path }).catch(() => null),
    ])
      .then(async ([bytes, proof]) => {
        if (!live || !current()) return
        const source = new Uint8Array(bytes)
        const digest = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', source)),
          (byte) => byte.toString(16).padStart(2, '0'),
        ).join('')
        if (!live || !current()) return
        const receipt = proof?.fingerprint === digest ? proof.receipt : null
        handle.current = {
          id,
          receipt,
          retired: false,
          remote: remote!,
          revision: activeRevision,
          session,
          subscriptionEpoch,
          epoch,
        }
        setResult({ source: { bytes: source, generation: id }, error: null })
      })
      .catch((error: unknown) => {
        if (live && current())
          setResult({
            source: null,
            error: error instanceof Error ? error.message : 'Unable to load this file.',
          })
      })
    return () => {
      live = false
      retire()
      generation.current = id + 1
    }
  }, [remote, path, version, visible, focused, attempt, store, retire])

  const acknowledge = useCallback(
    (id: number) => {
      const currentHandle = handle.current
      if (
        !visible ||
        !focused ||
        currentHandle?.id !== id ||
        currentHandle.retired ||
        currentHandle.receipt === null ||
        store.get(activeRemoteAtom) !== currentHandle.remote ||
        store.get(activeRemoteRevisionValueAtom) !== currentHandle.revision ||
        store.get(sessionAtom) !== currentHandle.session ||
        store.get(subscriptionEpochAtom) !== currentHandle.subscriptionEpoch ||
        historyEpoch(store.get(historyEpochsAtom), path) !== currentHandle.epoch ||
        locksDocument(store.get(documentRunsAtom)[path]) ||
        acknowledged.current.has(id)
      )
        return
      acknowledged.current.add(id)
      void trpc.subscriptions.acknowledgeDisplay
        .mutate({ remote: remote!, path, receipt: currentHandle.receipt })
        .then(() => {
          if (handle.current === currentHandle && !currentHandle.retired)
            invalidateUnread(store, remote!)
        })
        .catch(() => {})
    },
    [visible, focused, remote, path, store],
  )

  const presented = useCallback((id: number) => acknowledge(id), [acknowledge])
  const failed = useCallback(
    (id: number, message = 'This image could not be decoded.') => {
      if (handle.current?.id !== id) return
      retire()
      setResult({ source: null, error: message })
    },
    [retire],
  )

  return {
    ...result,
    retry: () => setAttempt((value) => value + 1),
    presented,
    failed,
  }
}
