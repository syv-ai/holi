import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, activeRemoteRevisionValueAtom, historyEpochsAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'
import { documentRunsAtom, isRunLive } from '@/state/document-runs'
import { invalidateUnread, unreadAtom, unreadErrorAtom, unreadReadyAtom } from '@/state/unread'

type Review = {
  path: string
  priorSeen: string | null
  revision: string | null
  before: string | null
  after: string
  source: 'known' | 'unknown'
  receipt: string
}

type ReviewResult =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; review: Review }
  | { kind: 'locked' }

type QueueItem = { path: string; result: ReviewResult }

export type CatchUp = {
  queue: readonly QueueItem[]
  current: QueueItem | null
  index: number
  total: number
  remaining: number
  previous(): void
  next(): void
  reviewRemaining(): void
  retry(): void
  displayed(): void
  unreadError: string | null
}

export function useCatchUp({ visible, focused }: { visible: boolean; focused: boolean }): CatchUp {
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const subscriptionEpoch = useAtomValue(subscriptionEpochAtom)
  const historyEpochs = useAtomValue(historyEpochsAtom)
  const session = useAtomValue(sessionAtom)
  const unread = useAtomValue(unreadAtom)
  const ready = useAtomValue(unreadReadyAtom)
  const unreadError = useAtomValue(unreadErrorAtom)
  const runs = useAtomValue(documentRunsAtom)
  const [paths, setPaths] = useState<string[]>([])
  const [selected, setSelected] = useState(0)
  const [results, setResults] = useState<ReadonlyMap<string, ReviewResult>>(new Map())
  const [attempt, setAttempt] = useState(0)
  const generation = useRef(0)
  const frozen = useRef(new Map<string, Review>())
  const initializedRemote = useRef<string | null>(null)
  const orderedUnread = useMemo(() => [...unread].sort(), [unread])

  useEffect(() => {
    if (!ready || remote === null || initializedRemote.current === remote) return
    initializedRemote.current = remote
    setPaths(orderedUnread)
    setSelected(0)
    setResults(new Map())
    frozen.current = new Map()
  }, [ready, remote, orderedUnread])

  const path = paths[selected] ?? null
  const active = visible && focused && remote !== null && session != null
  const locked = path !== null && isRunLive(runs[path]) && runs[path]?.kind !== 'vault-app'

  useEffect(() => {
    const request = ++generation.current
    if (!active || path === null || locked || frozen.current.has(path)) return
    const historyEpoch = historyEpochs.all + (historyEpochs.byPath[path] ?? 0)
    const valid = () =>
      generation.current === request &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === remoteRevision &&
      store.get(subscriptionEpochAtom) === subscriptionEpoch &&
      store.get(sessionAtom) === session &&
      store.get(historyEpochsAtom).all + (store.get(historyEpochsAtom).byPath[path] ?? 0) ===
        historyEpoch
    setResults((current) => new Map(current).set(path, { kind: 'loading' }))
    void (async () => {
      try {
        const captured = await trpc.subscriptions.readForDisplay.query({ remote: remote!, path })
        if (!valid()) return
        if (!captured.receipt || !captured.revision) {
          setResults((current) =>
            new Map(current).set(path, {
              kind: 'unavailable',
              message: 'A confirmed revision and display receipt are unavailable.',
            }),
          )
          return
        }
        const comparison = await trpc.history.compareRevisions.query({
          remote: remote!,
          path,
          before: captured.priorSeen ?? captured.revision,
          after: captured.revision,
        })
        if (!valid()) return
        if (comparison.kind !== 'text') {
          setResults((current) =>
            new Map(current).set(path, {
              kind: 'unavailable',
              message:
                comparison.reason === 'missing'
                  ? 'This note was deleted or renamed and cannot be reviewed here.'
                  : 'The revision history is unavailable for this note.',
            }),
          )
          return
        }
        if (comparison.after !== captured.text) {
          setResults((current) =>
            new Map(current).set(path, {
              kind: 'unavailable',
              message: 'The captured note does not match the confirmed revision.',
            }),
          )
          return
        }
        const review: Review = {
          path,
          priorSeen: captured.priorSeen,
          revision: captured.revision,
          before: captured.priorSeen === null ? null : comparison.before,
          after: comparison.after,
          source: captured.priorSeen === null ? 'unknown' : 'known',
          receipt: captured.receipt,
        }
        frozen.current.set(path, review)
        setResults((current) => new Map(current).set(path, { kind: 'ready', review }))
      } catch (error) {
        if (valid())
          setResults((current) =>
            new Map(current).set(path, {
              kind: 'error',
              message: error instanceof Error ? error.message : 'Could not load this review.',
            }),
          )
      }
    })()
    return () => {
      generation.current += 1
    }
  }, [
    active,
    path,
    locked,
    remote,
    remoteRevision,
    subscriptionEpoch,
    session,
    historyEpochs,
    attempt,
    store,
  ])

  const move = useCallback(
    (amount: number) => {
      setSelected((value) => Math.max(0, Math.min(paths.length - 1, value + amount)))
    },
    [paths.length],
  )
  const reviewRemaining = useCallback(() => {
    setPaths(orderedUnread)
    setSelected(0)
    setResults(new Map())
    frozen.current = new Map()
    setAttempt((value) => value + 1)
  }, [orderedUnread])
  const displayed = useCallback(() => {
    if (!active || path === null) return
    const current = results.get(path)
    if (current?.kind !== 'ready' || locked) return
    const review = current.review
    void trpc.subscriptions.acknowledgeDisplay
      .mutate({ remote: remote!, path, receipt: review.receipt })
      .then(() => {
        if (store.get(activeRemoteAtom) === remote) invalidateUnread(store, remote!)
      })
      .catch(() => {
        setResults((currentResults) =>
          new Map(currentResults).set(path, {
            kind: 'error',
            message: 'Could not mark this review as seen. Retry to reacquire proof.',
          }),
        )
      })
  }, [active, path, results, locked, remote, store])

  const queue = paths.map((item) => ({
    path: item,
    result:
      locked && item === path
        ? { kind: 'locked' as const }
        : (results.get(item) ?? { kind: 'loading' as const }),
  }))
  return {
    queue,
    current: queue[selected] ?? null,
    index: queue.length ? selected + 1 : 0,
    total: queue.length,
    remaining: queue.length - selected,
    previous: () => move(-1),
    next: () => move(1),
    reviewRemaining,
    retry: () => {
      if (path !== null) frozen.current.delete(path)
      setAttempt((value) => value + 1)
    },
    displayed,
    unreadError,
  }
}
