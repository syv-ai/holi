import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'

import { trpc } from '@/lib/trpc'
import { invalidateUnread } from '@/state/unread'
import { documentRunsAtom, locksDocument } from '@/state/document-runs'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'

type BinarySource = { bytes: Uint8Array<ArrayBuffer>; generation: number }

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
}) {
  const store = useStore()
  const activeRemote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  const session = useAtomValue(sessionAtom)
  const subscriptionEpoch = useAtomValue(subscriptionEpochAtom)
  const locked = locksDocument(useAtomValue(documentRunsAtom)[path])
  const [attempt, setAttempt] = useState(0)
  const [presentationRevision, setPresentationRevision] = useState(0)
  const [result, setResult] = useState<{ source: BinarySource | null; error: string | null }>({
    source: null,
    error: null,
  })
  const generation = useRef(0)
  const handle = useRef<{
    source: BinarySource
    receipt: string | null
    current: () => boolean
    acknowledged: boolean
  } | null>(null)
  const presentation = useMemo(
    () => ({
      live: visible && focused && !locked,
      remote,
      path,
      version,
      revision,
      session,
      subscriptionEpoch,
      source: result.source,
      presentationRevision,
    }),
    [
      visible,
      focused,
      locked,
      remote,
      path,
      version,
      revision,
      session,
      subscriptionEpoch,
      result.source,
      presentationRevision,
    ],
  )
  useLayoutEffect(
    () => () => {
      presentation.live = false
    },
    [presentation],
  )
  useLayoutEffect(() => {
    let previous = locksDocument(store.get(documentRunsAtom)[path])
    return store.sub(documentRunsAtom, () => {
      const next = locksDocument(store.get(documentRunsAtom)[path])
      if (next !== previous) {
        previous = next
        presentation.live = false
        setPresentationRevision((value) => value + 1)
      }
    })
  }, [store, path, presentation])

  useLayoutEffect(() => {
    const id = ++generation.current
    handle.current = null
    setResult({ source: null, error: null })
    if (!remote || activeRemote !== remote || session == null) return
    let live = true
    const current = () =>
      live &&
      generation.current === id &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === revision &&
      store.get(sessionAtom) === session &&
      store.get(subscriptionEpochAtom) === subscriptionEpoch
    void Promise.all([
      trpc.files.read.query({ remote, path }),
      trpc.subscriptions.fingerprintForDisplay.query({ remote, path }).catch(() => null),
    ])
      .then(async ([bytes, proof]) => {
        if (!current()) return
        const source = { bytes: new Uint8Array(bytes), generation: id }
        let receipt: string | null = null
        try {
          const digest = Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', source.bytes)),
            (byte) => byte.toString(16).padStart(2, '0'),
          ).join('')
          if (proof?.fingerprint === digest) receipt = proof.receipt
        } catch {}
        if (!current()) return
        handle.current = { source, receipt, current, acknowledged: false }
        setResult({ source, error: null })
      })
      .catch((error: unknown) => {
        if (current())
          setResult({
            source: null,
            error: error instanceof Error ? error.message : 'Unable to load this file.',
          })
      })
    return () => {
      live = false
      handle.current = null
    }
  }, [remote, path, version, attempt, activeRemote, revision, session, subscriptionEpoch, store])

  const presented = useCallback(
    (id: number) => {
      const owned = handle.current
      if (
        !presentation.live ||
        !visible ||
        !focused ||
        locked ||
        owned?.source.generation !== id ||
        !owned.current() ||
        !owned.receipt ||
        owned.acknowledged ||
        locksDocument(store.get(documentRunsAtom)[path])
      )
        return
      owned.acknowledged = true
      void trpc.subscriptions.acknowledgeDisplay
        .mutate({ remote: remote!, path, receipt: owned.receipt })
        .then(() => {
          if (handle.current === owned && owned.current()) invalidateUnread(store, remote!)
        })
        .catch(() => {})
    },
    [presentation, visible, focused, locked, remote, path, store],
  )
  const failed = useCallback((id: number, message = 'This file could not be displayed.') => {
    const owned = handle.current
    if (owned?.source.generation !== id || !owned.current()) return
    handle.current = null
    setResult({ source: null, error: message })
  }, [])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return { ...result, retry, presented, failed }
}
