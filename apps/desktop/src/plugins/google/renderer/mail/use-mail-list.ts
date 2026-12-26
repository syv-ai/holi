import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue, useStore } from 'jotai'
import { activeRemoteRevisionValueAtom, toast } from '@/plugin-api'
import { googleAccountRevisionAtom, mailContinuityAtom, useGoogleAccount } from '../account'
import { googleCap } from '../google-cap'
import type { MailLabelId } from '../../shared/mail-labels'
import { codeOf, explainWriteFailure, isDisconnected, messageOf } from '../google-errors'

type Page = Awaited<ReturnType<typeof googleCap.search>>
type Summary = Page['threads'][number]
type Params = Omit<NonNullable<Parameters<typeof googleCap.search>[1]>, 'mailbox'> & {
  mailbox?: 'inbox' | 'sent' | 'all'
  starred?: boolean
}
type Counts = Awaited<ReturnType<typeof googleCap.mailCounts>>
type List =
  | { kind: 'loading' }
  | (Page & { kind: 'ready'; recoveryError?: string })
  | { kind: 'disconnected' }
  | { kind: 'error'; message: string }

export function useMailList({
  remote,
  account,
  visible,
  drafts,
  supported,
  label = null,
  params,
  watchNotFound,
  visibleRowCount,
}: {
  remote: string | null
  account: string | null
  visible: boolean
  drafts: boolean
  supported: boolean
  label?: MailLabelId | null
  params: Params
  watchNotFound: () => (ids: readonly string[]) => void
  visibleRowCount?: number | null
}) {
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const store = useStore()
  const verified = useGoogleAccount()
  const verifiedAccount =
    !verified.loading && !verified.readError && verified.currentSub === account
      ? verified.currentSub
      : null
  const [documentVisible, setDocumentVisible] = useState(() => !document.hidden)
  const enabled = visible && documentVisible
  const key = JSON.stringify([
    remote,
    account,
    remoteRevision,
    accountRevision,
    drafts,
    supported,
    label,
    params,
  ])
  const owner = useMemo(
    () => ({
      key,
      live: false,
      visible: false,
      revision: 0,
      activity: 0,
      request: 0,
      countsRequest: 0,
      pendingRead: null as { replaceOnInvalidation: boolean } | null,
      prefetch: null as Promise<void> | null,
      detailVersion: 0,
      detailVersions: new Map<string, number>(),
      detailRequests: new Map<string, number>(),
      detailFailures: new Set<string>(),
      detailsWarned: false,
      buffer: null as {
        page: Page
        revision: number
        activity: number
        request: number
        cursor: NonNullable<Page['uiList']>['cursor']
        token: string
        loadedIds: string[]
      } | null,
      labelPages: 0,
      labelLimit: undefined as number | undefined,
      more: false,
      promoting: false,
      recovery: false,
      resetting: false,
      writes: 0,
      reconcile: false,
      restorationIds: new Set<string>(),
      undoToasts: new Set<string | number>(),
      cursor: undefined as NonNullable<Page['uiList']>['cursor'] | undefined,
      list: { kind: 'loading' } as List,
    }),
    [key],
  )
  const toastId = useId()
  const detailsToast = `mail-details${toastId}`
  const refreshToast = `mail-refresh${toastId}`
  const current = useRef(owner)
  current.current = owner
  const [listState, setListState] = useState<{ owner: typeof owner; value: List }>()
  const [countsState, setCountsState] = useState<{ owner: typeof owner; value: Counts }>()
  const [working, setWorking] = useState<'more' | 'retry' | 'refresh' | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const active = useCallback(
    () =>
      current.current === owner &&
      owner.live &&
      owner.visible &&
      store.get(activeRemoteRevisionValueAtom) === remoteRevision &&
      store.get(googleAccountRevisionAtom) === accountRevision,
    [owner, store, remoteRevision, accountRevision],
  )
  const paint = useCallback(
    (value: List) => {
      owner.list = value
      setListState({ owner, value })
    },
    [owner],
  )
  const loadCounts = useCallback(() => {
    if (!active() || remote === null || account === null || owner.writes > 0) return
    const revision = owner.revision
    const at = ++owner.countsRequest
    void googleCap
      .mailCounts(remote, { expectedAccountSub: account! })
      .then((value) => {
        if (active() && owner.revision === revision && owner.countsRequest === at)
          setCountsState({ owner, value })
      })
      .catch(() => undefined)
  }, [active, owner, remote, account])
  const enrichPending = useCallback(() => {
    if (
      !active() ||
      remote === null ||
      account === null ||
      visibleRowCount === undefined ||
      owner.list.kind !== 'ready'
    )
      return
    if (owner.detailFailures.size > 0) {
      const waiting = new Set(
        owner.list.threads.filter((row) => row.detailsPending).map((row) => row.id),
      )
      for (const id of owner.detailFailures) if (!waiting.has(id)) owner.detailFailures.delete(id)
      if (owner.detailFailures.size === 0) toast.dismiss(detailsToast)
    }
    const activity = owner.activity
    const pending = owner.list.threads.filter(
      (row) =>
        row.detailsPending &&
        owner.detailVersions.has(row.id) &&
        owner.detailRequests.get(row.id) !== owner.detailVersions.get(row.id),
    )
    const versions = new Map(pending.map(({ id }) => [id, owner.detailVersions.get(id)!]))
    for (const [id, version] of versions) owner.detailRequests.set(id, version)
    const valid = () => active() && owner.activity === activity
    const run = async () => {
      for (let index = 0; index < pending.length && valid(); index += 100) {
        const ids = pending.slice(index, index + 100).map(({ id }) => id)
        try {
          const details = await googleCap.mailListDetails(remote, {
            ids,
            expectedAccountSub: account,
          })
          if (!valid() || owner.list.kind !== 'ready') return
          const byId = new Map(details.map((detail) => [detail.id, detail]))
          paint({
            ...owner.list,
            threads: owner.list.threads.map((row) => {
              const detail = byId.get(row.id)
              if (
                !detail ||
                !row.detailsPending ||
                owner.detailVersions.get(row.id) !== versions.get(row.id)
              )
                return row
              return {
                ...row,
                labels: detail.labels ?? row.labels,
                hasInvite: detail.hasInvite ?? row.hasInvite,
                automated: detail.automated ?? row.automated,
                automationUnknown: detail.automationUnknown,
                addressedAs:
                  detail.addressedAs === undefined ? row.addressedAs : detail.addressedAs,
                detailsPending: false,
              }
            }),
          })
        } catch {
          if (!valid()) return
          const known = owner.detailsWarned && ids.every((id) => owner.detailFailures.has(id))
          for (const id of ids) owner.detailFailures.add(id)
          if (known) continue
          owner.detailsWarned = true
          toast.warning('Some mail details could not be loaded.', {
            id: detailsToast,
            action: {
              label: 'Retry',
              onClick: () => {
                for (const id of owner.detailFailures) owner.detailRequests.delete(id)
                owner.detailFailures.clear()
                latestEnrich.current()
              },
            },
          })
        }
      }
    }
    void run()
  }, [active, account, detailsToast, owner, paint, remote, visibleRowCount])
  const latestEnrich = useRef(enrichPending)
  latestEnrich.current = enrichPending
  useEffect(() => {
    enrichPending()
  }, [enrichPending, listState])
  const read = useCallback(
    async (kind: 'initial' | 'manual' | 'poll' | 'more' | 'retry'): Promise<void> => {
      if (!active() || owner.resetting) return
      if (kind === 'more' && owner.prefetch) {
        if (owner.promoting) return
        const request = owner.request
        const revision = owner.revision
        const activity = owner.activity
        owner.promoting = true
        setWorking('more')
        try {
          await owner.prefetch
        } finally {
          owner.promoting = false
          if (active() && owner.request === request) setWorking(null)
        }
        if (
          !active() ||
          owner.request !== request ||
          owner.revision !== revision ||
          owner.activity !== activity
        )
          return
      }
      if (
        visibleRowCount !== undefined &&
        (visibleRowCount === null || visibleRowCount <= 0) &&
        (kind === 'initial' || kind === 'more')
      )
        return
      if (remote === null) {
        paint({ kind: 'error', message: 'No vault is open.' })
        return
      }
      if (account === null) {
        paint({ kind: 'disconnected' })
        return
      }
      if (
        kind === 'poll' &&
        (!supported ||
          drafts ||
          owner.pendingRead !== null ||
          owner.more ||
          owner.promoting ||
          owner.writes > 0 ||
          owner.recovery ||
          (owner.list.kind === 'ready' && !!owner.list.unreadableThreadIds?.length))
      )
        return
      if (owner.writes > 0) {
        owner.reconcile = true
        return
      }
      if (
        kind === 'more' &&
        (owner.pendingRead !== null ||
          owner.more ||
          owner.list.kind !== 'ready' ||
          owner.list.nextPageToken === null)
      )
        return
      if (owner.pendingRead !== null) {
        if (kind === 'manual' || kind === 'initial') owner.reconcile = true
        return
      }
      if (drafts) {
        loadCounts()
        return
      }
      const force = label === null && (kind === 'retry' || (kind === 'manual' && owner.recovery))
      if (owner.recovery && !force && kind !== 'more') return
      if (force && verifiedAccount !== account) {
        setListState({
          owner,
          value: { kind: 'error', message: 'Could not verify your Google account. Try again.' },
        })
        return
      }
      if (kind !== 'more') owner.buffer = null
      const previous = owner.list
      const append = kind === 'more'
      const refresh = previous.kind === 'ready' && !append
      owner.countsRequest++
      const at = ++owner.request
      const revision = owner.revision
      const activity = owner.activity
      const pendingRead = {
        replaceOnInvalidation:
          kind === 'initial' || kind === 'manual' || kind === 'retry' || previous.kind !== 'ready',
      }
      owner.pendingRead = pendingRead
      owner.more = append
      setWorking(append ? 'more' : kind === 'retry' ? 'retry' : refresh ? 'refresh' : null)
      if (!append && !refresh && kind !== 'poll' && kind !== 'retry')
        setListState({ owner, value: { kind: 'loading' } })
      const valid = () =>
        active() &&
        owner.request === at &&
        owner.revision === revision &&
        owner.activity === activity
      const before = store.get(mailContinuityAtom)?.epoch
      const buffered = append && label === null ? owner.buffer : null
      const loadedIds = [
        ...new Set([
          ...((append || supported) && previous.kind === 'ready'
            ? previous.threads.map((thread) => thread.id)
            : []),
          ...owner.restorationIds,
        ]),
      ]
      const useBuffer =
        !!buffered &&
        buffered.revision === revision &&
        buffered.activity === activity &&
        buffered.request === owner.request - 1 &&
        buffered.cursor === owner.cursor &&
        previous.kind === 'ready' &&
        buffered.token === previous.nextPageToken &&
        JSON.stringify(buffered.loadedIds) === JSON.stringify(loadedIds)
      if (useBuffer) owner.buffer = null
      if (force) {
        owner.recovery = true
        owner.resetting = true
      }
      const settle = force ? store.set(mailContinuityAtom, 'reset') : undefined
      let published = false
      const reportNotFound = watchNotFound()
      try {
        let labelPage: Page | undefined
        let labelPages = 0
        if (label !== null) {
          owner.labelLimit ??= visibleRowCount ?? 50
          let pageToken = append && previous.kind === 'ready' ? previous.nextPageToken! : undefined
          const range = append ? 1 : Math.max(1, owner.labelPages)
          const threads: Summary[] = []
          for (let index = 0; index < range; index++) {
            labelPage = await googleCap.mailLabelThreads(remote, {
              expectedAccountSub: account,
              label,
              mailbox: params.mailbox ?? 'inbox',
              unread: params.unread,
              starred: params.starred,
              limit: owner.labelLimit,
              ...(pageToken === undefined ? {} : { pageToken }),
            })
            if (!valid()) return
            labelPages++
            threads.push(...labelPage.threads)
            if (labelPage.nextPageToken === null) break
            pageToken = labelPage.nextPageToken
          }
          labelPage = { ...labelPage!, threads }
        }
        const page: Page = useBuffer
          ? buffered!.page
          : labelPage !== undefined
            ? labelPage
            : await googleCap.search(remote, {
                ...params,
                mailbox: params.mailbox === 'all' ? undefined : params.mailbox,
                query: params.starred
                  ? [params.query, 'is:starred'].filter(Boolean).join(' ')
                  : params.query,
                ...(visibleRowCount === undefined ? {} : { basic: true }),
                ...(visibleRowCount !== undefined && visibleRowCount !== null
                  ? { limit: visibleRowCount }
                  : {}),
                expectedAccountSub: account,
                ...(force ? { refresh: true } : {}),
                ...(append && previous.kind === 'ready'
                  ? { pageToken: previous.nextPageToken! }
                  : {}),
                uiList: {
                  owner: `${remoteRevision}:${accountRevision}:${account ?? 'unbound'}`,
                  request: {
                    loadedIds,
                    ...(owner.cursor === undefined || owner.restorationIds.size > 0
                      ? {}
                      : { cursor: owner.cursor }),
                    ...(supported && (refresh || force) ? { refresh: true } : {}),
                  },
                },
              })
        published = label !== null || !page.historyRecoveryRequired
        if (!valid()) return
        if (label !== null) owner.labelPages = append ? owner.labelPages + labelPages : labelPages
        if (page.notFoundThreadIds) reportNotFound(page.notFoundThreadIds)
        if (label === null && page.historyRecoveryRequired) {
          owner.buffer = null
          owner.recovery = true
          owner.cursor = undefined
          if (store.get(mailContinuityAtom)?.epoch === before) store.set(mailContinuityAtom, 'lost')
          const message = 'Gmail history could not be checked. Try again to reload this mail list.'
          const missing = new Set(page.notFoundThreadIds)
          paint(
            previous.kind === 'ready'
              ? {
                  ...previous,
                  threads: previous.threads.filter(({ id }) => !missing.has(id)),
                  nextPageToken: null,
                  unreadableThreadIds: undefined,
                  recoveryError: message,
                }
              : { kind: 'error', message },
          )
          return
        }
        if (force && !page.unreadableThreadIds?.length) owner.recovery = false
        if (!append && label === null) owner.cursor = page.uiList?.cursor
        const retained =
          (append || (label === null && supported && (refresh || force))) &&
          previous.kind === 'ready'
            ? previous.threads
            : []
        const rows = new Map(retained.map((thread) => [thread.id, thread]))
        const uiList = label === null ? page.uiList : undefined
        for (const id of [...(uiList?.removedIds ?? []), ...(page.notFoundThreadIds ?? [])])
          rows.delete(id)
        for (const thread of page.threads) rows.set(thread.id, thread)
        const unreadable = new Set(page.unreadableThreadIds ?? [])
        for (const id of unreadable) rows.delete(id)
        for (const id of [
          ...(uiList?.revalidatedIds ?? []).filter((id) => !unreadable.has(id)),
          ...(uiList?.removedIds ?? []),
          ...(page.notFoundThreadIds ?? []),
          ...page.threads.map((thread) => thread.id).filter((id) => !unreadable.has(id)),
        ])
          owner.restorationIds.delete(id)
        for (const id of unreadable) owner.restorationIds.add(id)
        const threads = [...rows.values()].sort(
          (a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
        )
        for (const row of page.threads) owner.detailVersions.set(row.id, ++owner.detailVersion)
        const liveIds = new Set(threads.map(({ id }) => id))
        for (const id of owner.detailVersions.keys())
          if (!liveIds.has(id)) {
            owner.detailVersions.delete(id)
            owner.detailRequests.delete(id)
          }
        paint({
          ...page,
          kind: 'ready',
          threads,
          nextPageToken: page.nextPageToken,
          syncedAt: page.syncedAt,
        })
        if (!append) toast.dismiss(refreshToast)
        loadCounts()
      } catch (cause) {
        if (!valid()) return
        if (append && !isDisconnected(cause) && codeOf(cause) !== 'FORBIDDEN')
          setWriteError(explainWriteFailure(cause))
        else if (
          !isDisconnected(cause) &&
          codeOf(cause) !== 'FORBIDDEN' &&
          (kind === 'poll' || refresh) &&
          previous.kind === 'ready'
        ) {
          paint(previous)
          if (refresh)
            toast.error(explainWriteFailure(cause), {
              id: refreshToast,
              action: { label: 'Retry', onClick: () => void latestRead.current('manual') },
            })
        } else
          setListState({
            owner,
            value: isDisconnected(cause)
              ? { kind: 'disconnected' }
              : { kind: 'error', message: messageOf(cause, 'Could not load your mail.') },
          })
      } finally {
        if (force) owner.resetting = false
        settle?.(published)
        if (owner.pendingRead === pendingRead) {
          owner.pendingRead = null
          owner.more = false
          if (active()) setWorking(null)
          if (active() && owner.reconcile && owner.writes === 0) {
            owner.reconcile = false
            void latestRead.current('manual')
          }
          if (
            label === null &&
            valid() &&
            owner.pendingRead === null &&
            owner.prefetch === null &&
            published &&
            visibleRowCount !== undefined &&
            visibleRowCount !== null &&
            visibleRowCount > 0 &&
            owner.list.kind === 'ready' &&
            !owner.recovery &&
            owner.cursor !== undefined &&
            owner.list.nextPageToken !== null &&
            account !== null &&
            remote !== null &&
            owner.list.threads.length > 0
          ) {
            const base = {
              revision: owner.revision,
              activity: owner.activity,
              request: owner.request,
              cursor: owner.cursor,
              token: owner.list.nextPageToken,
              loadedIds: [...new Set(owner.list.threads.map(({ id }) => id))],
            }
            const job = (async () => {
              try {
                const next = await googleCap.search(remote, {
                  ...params,
                  mailbox: params.mailbox === 'all' ? undefined : params.mailbox,
                  query: params.starred
                    ? [params.query, 'is:starred'].filter(Boolean).join(' ')
                    : params.query,
                  basic: true,
                  limit: visibleRowCount,
                  pageToken: base.token,
                  expectedAccountSub: account,
                  uiList: {
                    owner: `${remoteRevision}:${accountRevision}:${account}`,
                    request: { loadedIds: base.loadedIds, cursor: base.cursor },
                  },
                })
                if (
                  active() &&
                  owner.revision === base.revision &&
                  owner.activity === base.activity &&
                  owner.request === base.request &&
                  owner.cursor === base.cursor &&
                  owner.list.kind === 'ready' &&
                  owner.list.nextPageToken === base.token &&
                  !owner.recovery
                )
                  owner.buffer = { ...base, page: next }
              } catch {}
            })()
            owner.prefetch = job
            void job.finally(() => {
              if (owner.prefetch === job) owner.prefetch = null
            })
          }
        }
      }
    },
    [
      active,
      remote,
      account,
      supported,
      label,
      drafts,
      owner,
      params,
      paint,
      refreshToast,
      loadCounts,
      store,
      watchNotFound,
      verifiedAccount,
      remoteRevision,
      accountRevision,
      visibleRowCount,
    ],
  )
  const latestRead = useRef(read)
  latestRead.current = read
  useLayoutEffect(() => {
    owner.live = true
    return () => {
      owner.live = false
      owner.restorationIds.clear()
      owner.request++
      toast.dismiss(detailsToast)
      toast.dismiss(refreshToast)
    }
  }, [detailsToast, owner, refreshToast])

  useEffect(() => {
    const changed = () => setDocumentVisible(!document.hidden)
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])

  useEffect(() => {
    owner.visible = enabled
    owner.activity++
    if (enabled) {
      owner.detailRequests.clear()
      latestEnrich.current()
      setWorking(owner.more ? 'more' : null)
      if (owner.list.kind === 'loading' || owner.reconcile) {
        owner.reconcile = false
        void latestRead.current(owner.list.kind === 'loading' ? 'initial' : 'manual')
      } else if (
        supported &&
        !drafts &&
        !owner.recovery &&
        !(owner.list.kind === 'ready' && owner.list.unreadableThreadIds?.length)
      ) {
        void latestRead.current('manual')
      }
      loadCounts()
    }
    const timer = enabled
      ? window.setInterval(() => {
          if (account !== null) void latestRead.current('poll')
        }, 30_000)
      : undefined
    return () => {
      if (timer !== undefined) window.clearInterval(timer)
      owner.visible = false
      owner.buffer = null
      if (owner.pendingRead?.replaceOnInvalidation) owner.reconcile = true
      owner.activity++
      owner.countsRequest++
      for (const id of owner.undoToasts) toast.dismiss(id)
      owner.undoToasts.clear()
    }
  }, [owner, enabled, account, loadCounts, supported, drafts])

  useEffect(() => {
    if (
      active() &&
      owner.pendingRead === null &&
      visibleRowCount !== null &&
      visibleRowCount !== undefined &&
      visibleRowCount > 0
    ) {
      if (owner.list.kind === 'loading') void latestRead.current('initial')
      else if (
        owner.list.kind === 'ready' &&
        owner.list.threads.length < visibleRowCount &&
        owner.list.nextPageToken !== null
      )
        void latestRead.current('more')
    }
  }, [visibleRowCount, active, owner])

  useEffect(() => {
    const refreshLabels = (eventRemote: unknown, eventAccount: unknown) => {
      if (eventRemote !== remote || eventAccount !== account || !owner.live) return
      owner.buffer = null
      owner.revision++
      owner.reconcile = true
      if (active() && owner.pendingRead === null && owner.writes === 0) {
        owner.reconcile = false
        void latestRead.current('manual')
      }
    }
    const local = (event: Event) => {
      if (
        !(event instanceof CustomEvent) ||
        typeof event.detail !== 'object' ||
        event.detail === null
      )
        return
      const detail = event.detail as { remote?: unknown; account?: unknown }
      refreshLabels(detail.remote, detail.account)
    }
    window.addEventListener('holi-mail-labels-changed', local)
    return () => {
      window.removeEventListener('holi-mail-labels-changed', local)
    }
  }, [remote, account, owner, active])

  const invalidateRead = () => {
    owner.buffer = null
    if (owner.pendingRead?.replaceOnInvalidation) owner.reconcile = true
    return ++owner.revision
  }

  const write = async (
    mutate: () => Promise<unknown>,
    next: (threads: Summary[]) => Summary[] = (threads) => threads,
    restorationIds: readonly string[] = [],
  ): Promise<boolean> => {
    if (!active()) return false
    const snapshot = owner.list
    const revision = invalidateRead()
    owner.request++
    owner.more = false
    setWorking(null)
    owner.writes++
    setWriteError(null)
    const updated = snapshot.kind === 'ready' ? next(snapshot.threads) : []
    const updatedIds = new Set(updated.map((thread) => thread.id))
    const removed =
      snapshot.kind === 'ready'
        ? snapshot.threads.filter((thread) => !updatedIds.has(thread.id)).map((thread) => thread.id)
        : []
    for (const id of restorationIds) owner.restorationIds.add(id)
    if (restorationIds.length > 0) owner.reconcile = true
    if (snapshot.kind === 'ready') paint({ ...snapshot, threads: updated })
    try {
      await mutate()
      return active()
    } catch (cause) {
      if (current.current === owner && owner.live) {
        if (removed.length > 0) {
          for (const id of removed) owner.restorationIds.add(id)
          owner.reconcile = true
        } else if (owner.revision === revision) paint(snapshot)
        else {
          owner.cursor = undefined
          owner.reconcile = true
        }
        setWriteError(explainWriteFailure(cause))
      }
      return false
    } finally {
      owner.writes--
      if (active() && owner.writes === 0) {
        loadCounts()
        if (owner.reconcile && owner.pendingRead === null) {
          owner.reconcile = false
          void latestRead.current('manual')
        }
      }
    }
  }
  return {
    list: listState?.owner === owner ? listState.value : owner.list,
    counts: countsState?.owner === owner ? countsState.value : null,
    working,
    refreshing: working === 'refresh',
    writeError,
    scope: key,
    enabled,
    reportError: (message: string | null) => setWriteError(message),
    load: () => {
      void read('manual')
    },
    refresh: () => {
      owner.detailsWarned = false
      void read('manual')
    },
    retryPartial: () => {
      if (
        owner.pendingRead === null &&
        owner.list.kind === 'ready' &&
        owner.list.unreadableThreadIds?.length
      )
        return read('retry')
      return Promise.resolve()
    },
    loadMore: () => {
      void read('more')
    },
    write,
    offerRemovalUndo: (
      kind: 'archive' | 'trash',
      ids: readonly string[],
      restore: (id: string) => Promise<unknown>,
    ) => {
      if (!active() || ids.length === 0) return
      const subject = ids.length === 1 ? 'Thread' : `${ids.length} threads`
      const id = toast(kind === 'archive' ? `${subject} archived` : `${subject} moved to Trash`, {
        duration: Infinity,
        closeButton: true,
        onDismiss: (item) => {
          owner.undoToasts.delete(item.id)
        },
        action: {
          label: 'Undo',
          onClick: () => {
            owner.undoToasts.delete(id)
            void Promise.allSettled(ids.map((id) => write(() => restore(id), undefined, [id])))
          },
        },
      })
      owner.undoToasts.add(id)
    },
    markerChanged: (id: string, starred: boolean) => {
      if (!active()) return
      invalidateRead()
      if (owner.list.kind === 'ready')
        paint({
          ...owner.list,
          threads: owner.list.threads.map((thread) =>
            thread.id === id ? { ...thread, starred } : thread,
          ),
        })
    },
  }
}
