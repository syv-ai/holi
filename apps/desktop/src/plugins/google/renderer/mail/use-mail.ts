import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAtomValue } from 'jotai'
import { activeRemoteAtom } from '@/plugin-api'
import { googleCap } from '../google-cap'
import { contactLookupsAtom } from '../contact-lookup'
import { useMailMarkers } from '../use-mail-markers'
import { useMailMarkerActions } from '../use-mail-marker-actions'
import { explainWriteFailure, messageOf } from '../google-errors'
import type { MailAddress, ThreadMessage } from '../mail-types'
import type { MailLabelId } from '../../shared/mail-labels'
import type { MailFolder } from './data'
import { useMailList } from './use-mail-list'
import { useMailThread } from './use-mail-thread'
import { useScheduledSends } from './use-scheduled-sends'

type SearchPage = Awaited<ReturnType<typeof googleCap.search>>
export type ThreadSummary = SearchPage['threads'][number]
export type Thread = Awaited<ReturnType<typeof googleCap.thread>>
export type DraftSummary = Awaited<ReturnType<typeof googleCap.drafts>>[number]
export type { MailAddress }

export type DraftsState =
  | { kind: 'loading' }
  | { kind: 'ready'; drafts: DraftSummary[] }
  | { kind: 'error'; message: string }

type ReaderState =
  | { kind: 'idle' }
  | { kind: 'loading'; id: string }
  | { kind: 'ready'; thread: Thread }
  | { kind: 'error'; id: string; message: string }

export function replyTarget(thread: Thread, sendAs: readonly string[]): ThreadMessage | null {
  if (thread.messages.length === 0) return null
  const mine = new Set(sendAs.map((address) => address.toLowerCase()))
  const inbound = [...thread.messages]
    .reverse()
    .find((message) => !mine.has(message.from.email.toLowerCase()))
  return inbound ?? thread.messages[thread.messages.length - 1]!
}

export function useMail(account: string | null, visible = true) {
  const remote = useAtomValue(activeRemoteAtom)
  const contactLookups = useAtomValue(contactLookupsAtom)
  const call = useCallback(
    <T>(work: (remote: string) => Promise<T>): Promise<T> =>
      remote === null ? Promise.reject(new Error('No vault is open.')) : work(remote),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [remote, account],
  )

  const [folder, setFolderState] = useState<MailFolder>('inbox')
  const [label, setLabelState] = useState<MailLabelId | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [submitted, setSubmitted] = useState('')
  const [visibleRowCount, setVisibleRowCount] = useState<number | null>(null)
  const reportVisibleRowCount = useCallback((count: number | null) => {
    setVisibleRowCount((current) => (current === count ? current : count))
  }, [])
  const [drafts, setDrafts] = useState<DraftsState>({ kind: 'loading' })
  const [draftsGeneration, setDraftsGeneration] = useState(0)
  const [contacts, setContacts] = useState<MailAddress[]>([])
  const [sendAs, setSendAs] = useState<string[]>([])
  const threadReader = useMailThread(account)
  const openId = threadReader.id
  const reader: ReaderState =
    openId === null
      ? { kind: 'idle' }
      : threadReader.thread !== null
        ? { kind: 'ready', thread: threadReader.thread }
        : threadReader.error !== null
          ? { kind: 'error', id: openId, message: threadReader.error }
          : { kind: 'loading', id: openId }
  const [openSummary, setOpenSummary] = useState<ThreadSummary | null>(null)
  const searching = submitted !== ''
  const showsDrafts = folder === 'drafts' && !searching && label === null
  const showsScheduled = folder === 'scheduled' && !searching && label === null
  const scheduled = useScheduledSends(remote, account)
  const params = useMemo(
    () => ({
      ...(searching ? { query: folder === 'drafts' ? submitted + ' in:drafts' : submitted } : {}),
      mailbox:
        folder === 'sent'
          ? ('sent' as const)
          : folder === 'starred' || (folder === 'drafts' && searching)
            ? ('all' as const)
            : ('inbox' as const),
      unread: unreadOnly && folder !== 'sent' && folder !== 'drafts' ? true : undefined,
      starred: folder === 'starred' ? true : undefined,
    }),
    [searching, submitted, unreadOnly, folder],
  )

  const mailList = useMailList({
    remote,
    account,
    visible,
    drafts: showsDrafts || showsScheduled,
    supported: !searching && !showsDrafts && !showsScheduled,
    params,
    label,
    visibleRowCount,
    watchNotFound: threadReader.watchNotFound,
  })
  const {
    list,
    load,
    refresh: refreshList,
    loadMore,
    retryPartial,
    working,
    counts,
    write,
    writeError,
    reportError: setWriteError,
  } = mailList

  useEffect(() => {
    if (!showsDrafts || account === null) return
    let cancelled = false
    setDrafts({ kind: 'loading' })
    void call((r) => googleCap.drafts(r, { expectedAccountSub: account }))
      .then((result) => !cancelled && setDrafts({ kind: 'ready', drafts: result }))
      .catch(
        (err: unknown) =>
          !cancelled &&
          setDrafts({
            kind: 'error',
            message: messageOf(err, 'Could not load your drafts.'),
          }),
      )
    return () => {
      cancelled = true
    }
  }, [call, showsDrafts, draftsGeneration, account])

  useEffect(() => {
    if (account === null) {
      setContacts([])
      setSendAs([])
      return
    }
    let live = true
    if (remote === null || contactLookups[remote] === undefined) {
      void call((r) => googleCap.contacts(r, { expectedAccountSub: account }))
        .then((result) => live && setContacts(result))
        .catch(() => live && setContacts([]))
    } else {
      setContacts([])
    }
    void call((r) => googleCap.sendAs(r, { expectedAccountSub: account }))
      .then((result) => live && setSendAs(result))
      .catch(() => live && setSendAs([]))
    return () => {
      live = false
    }
  }, [call, account, contactLookups, remote])

  const refresh = () => {
    if (showsDrafts) setDraftsGeneration((n) => n + 1)
    else if (showsScheduled) scheduled.reload()
    else refreshList()
  }

  const setRead = (id: string, read: boolean) =>
    write(
      () =>
        call((r) =>
          googleCap['mark-read'](r, {
            id,
            unread: !read,
            expectedAccountSub: account ?? undefined,
          }),
        ),
      (threads) => threads.map((t) => (t.id === id ? { ...t, unread: !read } : t)),
    )

  const setStarred = (id: string, starred: boolean) =>
    write(
      () =>
        call((r) =>
          googleCap.star(r, { id, off: !starred, expectedAccountSub: account ?? undefined }),
        ),
      (threads) => threads.map((t) => (t.id === id ? { ...t, starred } : t)),
    )

  const closeThread = () => {
    threadReader.closeThread()
    setOpenSummary(null)
  }

  const removeThreads = async (ids: readonly string[], kind: 'archive' | 'trash') => {
    if (openId !== null && ids.includes(openId)) closeThread()
    const done = await Promise.all(
      ids.map((id) =>
        write(
          () => call((r) => googleCap[kind](r, { id, expectedAccountSub: account ?? undefined })),
          (threads) => threads.filter((t) => t.id !== id),
        ),
      ),
    )
    const moved = ids.filter((_, index) => done[index])
    mailList.offerRemovalUndo(kind, moved, (id) => {
      const inverse = kind === 'archive' ? googleCap.unarchive : googleCap.untrash
      return call((r) => inverse(r, { id, expectedAccountSub: account ?? undefined }))
    })
  }

  const openThread = (thread: ThreadSummary) => {
    setOpenSummary(thread)
    threadReader.fetchThread(thread.id)
    if (thread.unread) void setRead(thread.id, true)
  }

  const threads = useMemo(() => (list.kind === 'ready' ? list.threads : []), [list])
  const openRow = threads.find((thread) => thread.id === openId) ?? openSummary
  const markers = useMailMarkers({
    remote,
    accountSub: account,
    ids: [...threads.map((thread) => thread.id), ...(openId === null ? [] : [openId])],
  })
  const markerActions = useMailMarkerActions({
    remote,
    accountSub: account,
    activeThreadId: openId,
    reconcile: (id) => markers.invalidate([id]),
    onFailure: (cause) => setWriteError(explainWriteFailure(cause)),
    enabled: mailList.enabled,
    scope: mailList.scope,
    runMutation: (mutate) => mailList.write(mutate),
    onChange: (id, state) => mailList.markerChanged(id, state.starred),
  })

  const setFolder = (next: MailFolder) => {
    setFolderState(next)
    setSubmitted('')
    if (next === 'drafts' || next === 'scheduled') setLabelState(null)
  }

  return {
    remote,
    folder,
    setFolder,
    label,
    setLabel: (next: MailLabelId | null) => {
      setSubmitted('')
      setLabelState(next)
    },
    unreadOnly,
    setUnreadOnly,
    submitted,
    search: (query: string) => {
      setLabelState(null)
      setSubmitted(query)
    },
    searchQuery: submitted,
    searching,
    showsDrafts,
    showsScheduled,
    scheduled,
    list,
    threads,
    visibleRowCount,
    reportVisibleRowCount,
    listScope: mailList.scope,
    drafts,
    reloadDrafts: () => setDraftsGeneration((n) => n + 1),
    listWorking: working,
    refreshing: mailList.refreshing,
    loadMore,
    retryPartial,
    counts,
    contacts,
    contactLookup: remote === null ? undefined : contactLookups[remote],
    sendAs,
    writeError,
    dismissWriteError: () => setWriteError(null),
    reportError: setWriteError,
    reader,
    openId,
    openRow,
    threadGeneration: threadReader.generation,
    isCurrentThreadGeneration: threadReader.isCurrentGeneration,
    threadRefreshing: threadReader.refreshing,
    threadError: threadReader.error,
    openThread,
    openTaskThread: (id: string) => {
      setOpenSummary(null)
      threadReader.fetchThread(id)
    },
    closeThread,
    reloadThread: threadReader.retry,
    load,
    refreshList,
    refresh: () => {
      refresh()
      markers.invalidate()
    },
    setRead,
    setStarred: async (id: string, starred: boolean) => {
      markerActions.invalidate(id)
      const result = await setStarred(id, starred)
      markers.invalidate([id])
      return result
    },
    activateMarker: (id: string, starred: boolean) => {
      const status = markers.get(id)
      markerActions.activate(id, starred, status.kind === 'ready' ? status.marker : null)
    },
    markerActions,
    retryMarker: (id: string) => markerActions.retry(id),
    markers,
    removeThreads,
    call,
  }
}

export type MailState = ReturnType<typeof useMail>
