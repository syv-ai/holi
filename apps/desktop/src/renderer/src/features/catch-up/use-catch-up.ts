import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'
import { documentRunsAtom, locksDocument } from '@/state/document-runs'
import { invalidateUnread, unreadAtom, unreadErrorAtom, unreadReadyAtom } from '@/state/unread'

type Review = {
  path: string
  priorSeen: string | null
  revision: string
  before: string
  after: string
  receipt: string
}
type Result =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; review: Review }

type Journey = { context: object; paths: string[]; selected: number; results: Map<string, Result> }

export function useCatchUp({ visible, focused }: { visible: boolean; focused: boolean }) {
  const store = useStore()
  const remote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  const subscription = useAtomValue(subscriptionEpochAtom)
  const session = useAtomValue(sessionAtom)
  const unread = useAtomValue(unreadAtom)
  const ready = useAtomValue(unreadReadyAtom)
  const unreadError = useAtomValue(unreadErrorAtom)
  const runs = useAtomValue(documentRunsAtom)
  const contextRef = useRef({ remote, revision, subscription, session, token: {} })
  const saved = contextRef.current
  if (
    saved.remote !== remote ||
    saved.revision !== revision ||
    saved.subscription !== subscription ||
    saved.session !== session
  )
    contextRef.current = { remote, revision, subscription, session, token: {} }
  const context = contextRef.current.token
  const [journey, setJourney] = useState<Journey | null>(null)
  const currentJourney = journey?.context === context ? journey : null
  const path = currentJourney?.paths[currentJourney.selected] ?? null
  const result = path === null ? null : (currentJourney?.results.get(path) ?? null)
  const locked = path !== null && locksDocument(runs[path])
  const active = visible && focused && remote !== null && session != null && !locked
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const epoch = useRef(0)
  const live = useRef(false)
  const attempted = useRef(new Set<string>())
  const [retry, setRetry] = useState(0)

  useLayoutEffect(() => {
    live.current = active
    epoch.current += 1
    return () => {
      live.current = false
      epoch.current += 1
    }
  }, [active, path, context])

  const reset = useCallback(() => {
    epoch.current += 1
    if (remote !== null) invalidateUnread(store, remote)
    setJourney(null)
    setRetry((value) => value + 1)
  }, [remote, store])

  useEffect(() => {
    if (currentJourney === null && ready && unreadError === null && remote !== null)
      setJourney({ context, paths: [...unread].sort(), selected: 0, results: new Map() })
  }, [context, currentJourney, ready, unreadError, unread, remote])

  const ownsJourney = useCallback(
    () =>
      mounted.current &&
      contextRef.current.token === context &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === revision &&
      store.get(subscriptionEpochAtom) === subscription &&
      store.get(sessionAtom) === session,
    [context, remote, revision, subscription, session, store],
  )

  const current = useCallback(
    (capturedEpoch: number, capturedPath: string) =>
      live.current &&
      epoch.current === capturedEpoch &&
      contextRef.current.token === context &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === revision &&
      store.get(subscriptionEpochAtom) === subscription &&
      store.get(sessionAtom) === session &&
      !locksDocument(store.get(documentRunsAtom)[capturedPath]),
    [context, remote, revision, subscription, session, store],
  )

  const put = useCallback(
    (target: string, value: Result) => {
      setJourney((previous) =>
        previous?.context === context
          ? { ...previous, results: new Map(previous.results).set(target, value) }
          : previous,
      )
    },
    [context],
  )

  const resultsRef = useRef(currentJourney?.results)
  resultsRef.current = currentJourney?.results
  useEffect(() => {
    if (!active || path === null) return
    const existing = resultsRef.current?.get(path)
    if (existing !== undefined && existing.kind !== 'loading') return
    let cancelled = false
    const capturedEpoch = epoch.current
    const valid = () => !cancelled && current(capturedEpoch, path)
    put(path, { kind: 'loading' })
    void (async () => {
      try {
        const captured = await trpc.subscriptions.readForDisplay.query({ remote: remote!, path })
        if (!valid()) return
        if (!captured.receipt || !captured.revision) {
          put(path, {
            kind: 'unavailable',
            message: 'This file has no confirmed committed display revision. Save it and retry.',
          })
          return
        }
        const comparison = await trpc.history.compareRevisions.query({
          remote: remote!,
          path,
          before: captured.priorSeen ?? captured.revision,
          after: captured.revision,
        })
        if (!valid()) return
        if (comparison.kind === 'unavailable') {
          put(path, {
            kind: 'unavailable',
            message:
              comparison.reason === 'missing'
                ? 'The file or one of its historical revisions is unavailable. It may have been deleted or renamed.'
                : 'This history cannot be compared as text. No changes were marked read.',
          })
        } else if (comparison.after !== captured.text) {
          put(path, {
            kind: 'unavailable',
            message:
              'The displayed file does not match the captured revision. Retry to read it again.',
          })
        } else {
          put(path, {
            kind: 'ready',
            review: {
              path,
              priorSeen: captured.priorSeen,
              revision: captured.revision,
              before: comparison.before,
              after: comparison.after,
              receipt: captured.receipt,
            },
          })
        }
      } catch (error) {
        if (valid())
          put(path, {
            kind: 'error',
            message: error instanceof Error ? error.message : 'Could not load this review.',
          })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active, path, context, retry, current, put, remote])

  const displayed = useCallback(() => {
    if (!active || path === null || result?.kind !== 'ready') return
    const capturedEpoch = epoch.current
    const review = result.review
    if (!current(capturedEpoch, path) || attempted.current.has(review.receipt)) return
    attempted.current.add(review.receipt)
    void trpc.subscriptions.acknowledgeDisplay
      .mutate({ remote: remote!, path, receipt: review.receipt })
      .then(() => {
        if (ownsJourney()) invalidateUnread(store, remote!)
      })
      .catch((error: unknown) => {
        if (!ownsJourney()) return
        setJourney((previous) => {
          const captured = previous?.results.get(path)
          if (
            previous?.context !== context ||
            captured?.kind !== 'ready' ||
            captured.review.receipt !== review.receipt
          )
            return previous
          return {
            ...previous,
            results: new Map(previous.results).set(path, {
              kind: 'error',
              message:
                error instanceof Error ? error.message : 'Could not mark this review as seen.',
            }),
          }
        })
      })
  }, [active, path, result, current, remote, store, ownsJourney, context])

  return {
    path,
    result,
    locked,
    loading: currentJourney === null && !ready && unreadError === null,
    unreadError,
    index: currentJourney === null ? 0 : currentJourney.selected + 1,
    total: currentJourney?.paths.length ?? 0,
    remaining: unread.size,
    previous: () =>
      setJourney((value) =>
        value?.context === context
          ? { ...value, selected: Math.max(0, value.selected - 1) }
          : value,
      ),
    next: () =>
      setJourney((value) =>
        value?.context === context
          ? { ...value, selected: Math.min(value.paths.length - 1, value.selected + 1) }
          : value,
      ),
    reviewRemaining: reset,
    retry: () => {
      if (path !== null) put(path, { kind: 'loading' })
      setRetry((value) => value + 1)
    },
    displayed,
  }
}
