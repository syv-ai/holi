import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useAtomValue, useStore } from 'jotai'
import { activeRemoteRevisionValueAtom } from '@/plugin-api'
import { googleAccountRevisionAtom, mailContinuityAtom, useGoogleAccount } from '../account'
import { googleCap } from '../google-cap'
import { codeOf, explainWriteFailure, isDisconnected, messageOf } from '../google-errors'

type Page = Awaited<ReturnType<typeof googleCap.search>>
type Search = NonNullable<Parameters<typeof googleCap.search>[1]>
type Call = <T>(work: (remote: string) => Promise<T>) => Promise<T>

type Ready = Page & { kind: 'ready'; source: object; recoveryError?: string }

type ListState =
  | Ready
  | { kind: 'loading'; held?: Ready }
  | { kind: 'disconnected' }
  | { kind: 'error'; message: string }

/** Only rows already displayed for this actor and query may survive a failed scan. */
function heldPage(list: ListState, source: object): Ready | undefined {
  const page = list.kind === 'ready' ? list : list.kind === 'loading' ? list.held : undefined
  return page?.source === source ? page : undefined
}

function failure(error: unknown): ListState {
  return isDisconnected(error)
    ? { kind: 'disconnected' }
    : { kind: 'error', message: messageOf(error, 'Could not load your mail.') }
}

/** Both readers use the same paged load and read-only partial-page recovery. */
export function useMailList(
  call: Call,
  params: Search,
  enabled: boolean,
  generation: RefObject<number>,
  onPageError: (message: string) => void,
  watchNotFound: () => (ids: readonly string[]) => void,
) {
  const [list, setList] = useState<ListState>({ kind: 'loading' })
  const [documentVisible, setDocumentVisible] = useState(
    () => typeof document === 'undefined' || !document.hidden,
  )
  const activeEnabled = enabled && documentVisible
  const [working, setWorking] = useState<'more' | 'retry' | null>(null)
  const currentList = useRef(list)
  currentList.current = list
  const request = useRef(0)
  const paging = useRef(false)
  const flight = useRef<{
    at: number
    call: Call
    remoteRevision: number
    accountRevision: number
  } | null>(null)
  const queued = useRef<(() => void) | null>(null)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const store = useStore()
  const scopeIsCurrent = useCallback(
    () =>
      store.get(activeRemoteRevisionValueAtom) === remoteRevision &&
      store.get(googleAccountRevisionAtom) === accountRevision,
    [store, remoteRevision, accountRevision],
  )

  const { currentSub, loading, readError } = useGoogleAccount()
  const account = !loading && !readError ? currentSub : null
  const source = useMemo(
    () => ({ call, params, enabled: activeEnabled, scopeIsCurrent, currentSub }),
    [call, params, activeEnabled, scopeIsCurrent, currentSub],
  )
  const recovery = useRef<object | null>(null)
  const resetting = useRef<object | null>(null)
  const verifiedAccount = useRef(account)
  const liveSource = useRef<object | null>(source)
  useLayoutEffect(() => {
    verifiedAccount.current = account
    liveSource.current = source
    return () => {
      liveSource.current = null
    }
  }, [source, account])

  const read = useCallback(
    (mode: 'load' | 'refresh' | 'retry' | 'more', token?: string) => {
      if (
        !activeEnabled ||
        liveSource.current !== source ||
        !scopeIsCurrent() ||
        resetting.current === source
      )
        return
      const sameScope =
        flight.current?.call === call &&
        flight.current.remoteRevision === remoteRevision &&
        flight.current.accountRevision === accountRevision
      if (sameScope) {
        request.current++
        queued.current = () => read(mode, token)
        return
      }
      const more = mode === 'more'
      const retry = mode === 'retry'
      const force = retry || (mode === 'refresh' && recovery.current === source)
      if (!force && !more && recovery.current === source) return
      const account = verifiedAccount.current
      if (force && account === null) {
        setList({ kind: 'error', message: 'Could not verify your Google account. Try again.' })
        return
      }
      const at = ++request.current
      flight.current = { at, call, remoteRevision, accountRevision }
      const inScope = () =>
        request.current === at && liveSource.current === source && scopeIsCurrent()
      paging.current = true
      setWorking(more ? 'more' : retry ? 'retry' : null)
      if (force || mode === 'load') {
        generation.current++
        setList((previous) => ({ kind: 'loading', held: heldPage(previous, source) }))
      }
      const before = store.get(mailContinuityAtom)?.epoch
      if (force) {
        recovery.current = source
        resetting.current = source
      }
      const settle = force ? store.set(mailContinuityAtom, 'reset') : undefined
      let published = false
      const reportNotFound = watchNotFound()
      const displayed = currentList.current
      const loadedIds = displayed.kind === 'ready' ? displayed.threads.map(({ id }) => id) : []
      const cursor = displayed.kind === 'ready' ? displayed.uiList?.cursor : undefined
      const uiList = {
        owner: `${remoteRevision}:${accountRevision}:${account ?? 'unbound'}`,
        request: {
          loadedIds,
          ...(cursor === undefined ? {} : { cursor }),
          ...(force || mode === 'refresh' ? { refresh: true } : {}),
        },
      }
      const options = {
        ...params,
        uiList,
        ...(force ? { refresh: true, expectedAccountSub: account! } : {}),
        ...(more ? { pageToken: token } : {}),
      }
      void call((remote) => googleCap.search(remote, options))
        .then((page) => {
          published = !page.historyRecoveryRequired
          if (!inScope()) return
          // Exact absence can be known even when the history scan cannot publish a list.
          if (page.notFoundThreadIds) reportNotFound(page.notFoundThreadIds)
          if (page.historyRecoveryRequired) {
            recovery.current = source
            if (more || retry) generation.current++
            // A delta response from before a reset cannot retire that newer epoch.
            if (store.get(mailContinuityAtom)?.epoch === before)
              store.set(mailContinuityAtom, 'lost')
            const missing = new Set(page.notFoundThreadIds)
            const message =
              'Gmail history could not be checked. Try again to reload this mail list.'
            setList((previous) => {
              const held = heldPage(previous, source)
              return held === undefined
                ? { kind: 'error', message }
                : {
                    ...held,
                    threads: held.threads.filter(({ id }) => !missing.has(id)),
                    nextPageToken: null,
                    unreadableThreadIds: undefined,
                    recoveryError: message,
                  }
            })
            return
          }
          if (force && !page.unreadableThreadIds?.length) recovery.current = null
          if (more || retry) generation.current++
          setList((previous) => {
            const held =
              more || mode === 'refresh' || force ? heldPage(previous, source) : undefined
            const rows = new Map((held?.threads ?? []).map((thread) => [thread.id, thread]))
            for (const id of page.uiList?.removedIds ?? []) rows.delete(id)
            for (const thread of page.threads) rows.set(thread.id, thread)
            return {
              ...page,
              kind: 'ready',
              source,
              threads: [...rows.values()],
            }
          })
        })
        .catch((error: unknown) => {
          if (!inScope()) return
          if (!more || isDisconnected(error) || codeOf(error) === 'FORBIDDEN')
            setList(failure(error))
          else onPageError(explainWriteFailure(error))
        })
        .finally(() => {
          if (resetting.current === source && force) resetting.current = null
          // The snapshot can change continuity even if its list unmounted or
          // changed its query while the request was in flight.
          settle?.(published)
          if (flight.current?.at === at) {
            flight.current = null
            paging.current = false
            const next = queued.current
            queued.current = null
            if (next !== null) next()
          }
          if (!inScope()) return
          setWorking(null)
        })
    },
    [
      activeEnabled,
      source,
      scopeIsCurrent,
      generation,
      store,
      watchNotFound,
      params,
      call,
      onPageError,
      remoteRevision,
      accountRevision,
    ],
  )

  const load = useCallback(() => read('load'), [read])
  useEffect(() => {
    const visibilityChanged = () => setDocumentVisible(!document.hidden)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => document.removeEventListener('visibilitychange', visibilityChanged)
  }, [])
  useEffect(() => {
    if (!activeEnabled) return
    const timer = window.setInterval(() => {
      if (
        (flight.current === null ||
          flight.current.call !== call ||
          flight.current.remoteRevision !== remoteRevision ||
          flight.current.accountRevision !== accountRevision) &&
        currentList.current.kind === 'ready' &&
        !currentList.current.unreadableThreadIds?.length
      )
        read('refresh')
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [activeEnabled, read, call, remoteRevision, accountRevision])
  useEffect(() => {
    if (!activeEnabled) return
    const previous = currentList.current
    const previousSource = previous.kind === 'ready' ? (previous.source as typeof source) : null
    if (
      previousSource !== null &&
      previousSource.currentSub === currentSub &&
      previousSource.params === params
    )
      read('refresh')
    else load()
    return () => {
      if (flight.current !== null) queued.current = () => load()
    }
  }, [activeEnabled, source, currentSub, read, load, accountRevision, call, remoteRevision, params])

  return {
    list,
    setList,
    load,
    refresh: () => read('refresh'),
    loadMore: () => {
      if (!paging.current && list.kind === 'ready' && list.nextPageToken !== null)
        read('more', list.nextPageToken)
    },
    retryPartial: () => {
      if (!paging.current && list.kind === 'ready' && list.unreadableThreadIds?.length)
        read('retry')
    },
    working,
  }
}
