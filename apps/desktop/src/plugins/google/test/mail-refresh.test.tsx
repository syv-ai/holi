import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react'
import { render } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Toaster, toast } from 'sonner'
import { communicationsRenderer } from '../../communications/renderer'
import { googleRenderer } from '../renderer'
import { Provider, createStore } from 'jotai'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { vaultWorkflow } from '@/test/vault-workflow'
import { emptyVaultSnapshot } from '@holi/shared'
import { DEFAULT_MAIL_MARKER_PREFERENCES } from '../shared/mail-markers'
import { useMail, type ThreadSummary } from '../renderer/mail/use-mail'

const search = vi.fn()
const details = vi.fn()
const archive = vi.fn()
const unarchive = vi.fn()
const markRead = vi.fn()
const counts = vi.fn()
const labelled = vi.fn()
const marker = vi.fn()
const annotations = vi.fn()
const thread = vi.fn()
let statusFails = false
let available: string | null = null
vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    cap: {
      names: { query: async () => [] },
      run: {
        mutate: async (input: { name: string; remote: string; paramsJson?: string }) => {
          const params = JSON.parse(input.paramsJson ?? '{}') as Record<string, unknown>
          switch (input.name) {
            case 'communications.availability':
              return {}
            case 'communications.selections':
              return { mail: { provider: 'google', account: 'account-a' } }
            case 'communications.select':
              return { mail: params.selection }
            case 'communications.list':
              return available
                ? [
                    {
                      provider: available,
                      account: 'account-a',
                      kind: 'mail',
                      operations: ['messages', 'threads'],
                    },
                  ]
                : []
            case 'communications.execute':
              return {
                ok: true,
                value: {
                  items: [
                    {
                      id: 'one',
                      subject: 'Read-only inbox',
                      messageIds: [],
                      folderIds: [],
                      labelIds: [],
                      unread: false,
                    },
                  ],
                  nextCursor: null,
                },
              }
            case 'google.status':
              if (statusFails) throw new Error('status unavailable')
              return {
                account: { email: 'sender@example.test' },
                currentSub: 'account-a',
                defaultSub: 'account-a',
                accounts: [{ sub: 'account-a', email: 'sender@example.test', missingScopes: [] }],
                needsReconnect: false,
                missingScopes: [],
              }
            case 'google.allAccounts':
              return {
                accounts: [{ sub: 'account-a', email: 'sender@example.test' }],
                current: 'account-a',
              }
            case 'google.search':
              return search(input.remote, params)
            case 'google.mailListDetails':
              return details(input.remote, params)
            case 'google.contacts':
            case 'google.sendAs':
            case 'google.drafts':
              return []
            case 'google.archive':
              return archive(input.remote, params)
            case 'google.star':
              return undefined
            case 'google.mark-read':
              return markRead(input.remote, params)
            case 'google.unarchive':
              return unarchive(input.remote, params)
            case 'google.mailCounts':
              return counts(input.remote, params)
            case 'google.mailLabelThreads':
              return labelled(input.remote, params)
            case 'google.setMailMarker':
              return marker(input.remote, params)
            case 'google.imageSenders':
              return []
            case 'google.mailMarkerAnnotations':
              return annotations(input.remote, params)
            case 'google.mailMarkerPreferences':
              return DEFAULT_MAIL_MARKER_PREFERENCES
            case 'google.thread':
              return thread(input.remote, params)
            default:
              throw new Error(`Unexpected capability ${input.name}`)
          }
        },
      },
    },
  },
}))

function summary(id: string): ThreadSummary {
  return {
    id,
    subject: id,
    from: { name: 'Sender', email: 'sender@example.test' },
    date: '2026-11-25T00:00:00Z',
    snippet: `Preview of ${id}`,
    unread: false,
    answered: false,
    messageCount: 1,
    webUrl: `https://mail.google.com/mail/#inbox/${id}`,
    starred: false,
    important: false,
    hasDraft: false,
    category: null,
    labels: [],
    unsubscribeUrl: null,
    hasInvite: false,
    replied: false,
    lastReplyAt: null,
    addressedAs: 'to',
    automated: false,
    needsReply: false,
  }
}

const cursor = { version: 1 as const, owner: 'team/one:account-a', key: 'inbox', historyId: '100' }
function page(...ids: string[]) {
  return pageWithToken(null, ...ids)
}

function pageWithToken(token: string | null, ...ids: string[]) {
  return {
    threads: ids.map(summary),
    nextPageToken: token,
    syncedAt: '2026-11-25T00:00:00Z',
    uiList: {
      mode: 'page' as 'page' | 'delta' | 'coverage',
      cursor,
      removedIds: [] as string[],
      revalidatedIds: [] as string[],
    },
  }
}
function delta(
  ids: string[],
  loaded: string[],
  removed: string[] = [],
  token: string | null = null,
) {
  return {
    ...pageWithToken(token, ...ids),
    uiList: {
      mode: 'delta' as const,
      cursor: { ...cursor, historyId: '101' },
      removedIds: removed,
      revalidatedIds: loaded.filter((id) => ids.includes(id) || removed.includes(id)),
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

async function advance(ms = 30_000) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function mount() {
  const store = createStore()
  store.set(activeRemoteAtom, 'team/one')
  const hook = renderHook(({ account, visible }) => useMail(account, visible), {
    initialProps: { account: 'account-a', visible: true },
    wrapper: ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    ),
  })
  await act(async () => {})
  await act(async () => hook.result.current.reportVisibleRowCount(6))
  return { ...hook, store }
}

beforeEach(() => {
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('h-28') ? new DOMRect(0, 0, 500, 112) : rect.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.slot === 'scroll-area-viewport' ? 112 : 0
  })
  vi.useFakeTimers()
  search.mockReset().mockResolvedValue(page('existing'))
  details.mockReset().mockResolvedValue([])
  archive.mockReset().mockResolvedValue({ ok: true })
  unarchive.mockReset().mockResolvedValue({ ok: true })
  markRead.mockReset().mockResolvedValue(undefined)
  counts.mockReset().mockResolvedValue({ unread: 16, total: 340 })
  labelled.mockReset().mockResolvedValue(page('existing'))
  marker.mockReset().mockResolvedValue({ ok: true })
  annotations.mockReset().mockResolvedValue({})
  thread.mockReset().mockImplementation((_remote, params) => ({
    id: params.id,
    subject: 'Opened mail',
    messages: [],
  }))
  statusFails = false
})
afterEach(async () => {
  toast.dismiss()
  await advance(100)
  await advance(1_000)
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('mail rows become ready before delayed details and details preserve user-visible flags', async () => {
  const pending = deferred<Awaited<ReturnType<typeof page>>>()
  search.mockReturnValueOnce(pending.promise)
  const delayedDetails = deferred<ThreadSummary[]>()
  details.mockReturnValueOnce(delayedDetails.promise)
  const { result } = await mount()
  await act(async () => {
    pending.resolve({
      ...page('early'),
      threads: [{ ...summary('early'), detailsPending: true }],
    })
  })
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads[0]).toMatchObject({ id: 'early', detailsPending: true })
  await act(async () => {
    delayedDetails.resolve([{ ...summary('early'), labels: ['IMPORTANT'], hasInvite: true }])
  })
  expect(result.current.threads[0]).toMatchObject({
    id: 'early',
    labels: ['IMPORTANT'],
    hasInvite: true,
    unread: false,
    starred: false,
    detailsPending: false,
  })
})

test('opening a thread after account verification fails still binds it to the supplied account', async () => {
  statusFails = true
  const { result } = await mount()
  await advance(1_500)
  await act(async () => result.current.openThread(summary('unverified-open')))
  expect(thread).toHaveBeenCalledWith(
    'team/one',
    expect.objectContaining({ id: 'unverified-open', expectedAccountSub: 'account-a' }),
  )
})

test('StrictMode waits for measured demand before starting one initial read', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'team/one')
  const initial = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(initial.promise).mockResolvedValue(page('current-ready'))
  const { result } = renderHook(() => useMail('account-a', true), {
    reactStrictMode: true,
    wrapper: ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    ),
  })
  await act(async () => {})
  await act(async () => result.current.reportVisibleRowCount(6))
  expect(search).toHaveBeenCalledTimes(1)
  await act(async () => {
    initial.resolve(page('retired-initial'))
  })
  expect(search).toHaveBeenCalledTimes(1)
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['retired-initial'])
})

test('a successful retained-reader write replaces its invalidated initial search without polling', async () => {
  const { result } = await mount()
  await act(async () => {
    result.current.openThread(summary('existing'))
  })
  const replacement = {
    threads: [summary('search-match')],
    nextPageToken: null,
    syncedAt: '2026-11-25T00:00:00Z',
  }
  const pending = deferred<typeof replacement>()
  search.mockReturnValueOnce(pending.promise).mockResolvedValue(replacement)
  await act(async () => {
    result.current.search('subject:retained')
  })
  expect(result.current.list.kind).toBe('loading')
  await act(async () => {
    expect(await result.current.setStarred('existing', true)).toBe(true)
  })
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => {
    pending.resolve({ ...replacement, threads: [summary('retired-search')] })
  })
  expect(search).toHaveBeenCalledTimes(3)
  expect(result.current.searching).toBe(true)
  expect(result.current.openId).toBe('existing')
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['search-match'])
})

test('a retained-reader write preserves an explicit refresh of an already-ready search', async () => {
  const { result } = await mount()
  await act(async () => {
    result.current.openThread(summary('existing'))
  })
  const ready = {
    threads: [summary('existing')],
    nextPageToken: null,
    syncedAt: '2026-11-25T00:00:00Z',
  }
  search.mockResolvedValue(ready)
  await act(async () => {
    result.current.search('subject:manual')
  })
  expect(result.current.list.kind).toBe('ready')
  const pending = deferred<typeof ready>()
  search.mockReturnValueOnce(pending.promise).mockResolvedValue({
    ...ready,
    threads: [{ ...summary('existing'), starred: true }, summary('manual-arrival')],
  })
  await act(async () => {
    result.current.refresh()
  })
  annotations.mockResolvedValue({ existing: 'yellow-star' })
  await act(async () => {
    expect(await result.current.setStarred('existing', true)).toBe(true)
  })
  expect(search).toHaveBeenCalledTimes(3)
  await act(async () => {
    pending.resolve(ready)
  })
  expect(search).toHaveBeenCalledTimes(4)
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['existing', 'manual-arrival'])
  expect(result.current.openId).toBe('existing')
  expect(result.current.submitted).toBe('subject:manual')
})

test('a write invalidates a stalled poll without releasing its single-flight slot', async () => {
  const { result } = await mount()
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await advance()
  await act(async () => {
    await result.current.removeThreads(['existing'], 'archive')
  })
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(2)
  expect(result.current.threads).toEqual([])
  await act(async () => {
    pending.resolve(page('existing'))
  })
  expect(result.current.threads).toEqual([])
  search.mockResolvedValue(delta(['arrived'], []))
  await advance()
  expect(search).toHaveBeenCalledTimes(3)
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrived'])
})

test('history refresh preserves later pages and continuation after cached rows disappear', async () => {
  let refreshes = 0
  search.mockImplementation(async (_remote, params) => {
    if (params.pageToken === 'next' || params.pageToken === 'fresh-next')
      return pageWithToken('older', 'later')
    if (params.pageToken === 'older' || params.pageToken === 'fresh-older') return page('last')
    if (!params.uiList.request.refresh) return pageWithToken('next', 'cached')
    return ++refreshes === 1
      ? delta(['arrived'], ['cached'], [], 'fresh-next')
      : delta([], ['arrived', 'cached', 'later'], ['cached'], 'fresh-older')
  })
  const { result } = await mount()
  await advance()
  expect(result.current.list).toMatchObject({ kind: 'ready', nextPageToken: 'fresh-next' })
  await act(async () => result.current.loadMore())
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrived', 'cached', 'later'])
  expect(
    search.mock.calls.find(([, params]) => params.pageToken === 'fresh-next')?.[1],
  ).toMatchObject({
    pageToken: 'fresh-next',
    uiList: {
      owner: '1:0:account-a',
      request: {
        loadedIds: expect.arrayContaining(['cached', 'arrived']),
        cursor: { ...cursor, historyId: '101' },
      },
    },
  })
  await advance()
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrived', 'later'])
  expect(result.current.list).toMatchObject({ kind: 'ready', nextPageToken: 'fresh-older' })
  await act(async () => result.current.loadMore())
  expect(search.mock.calls.some(([, params]) => params.pageToken === 'fresh-older')).toBe(true)
  expect(result.current.threads.map((thread) => thread.id).sort()).toEqual([
    'arrived',
    'last',
    'later',
  ])
  expect(result.current.list).toMatchObject({ kind: 'ready', nextPageToken: null })
})

test('pagination is single flight with polling and refresh uses every loaded row', async () => {
  const later = deferred<ReturnType<typeof page>>()
  search.mockImplementation((_remote, params) =>
    params.pageToken === 'next' ? later.promise : Promise.resolve(pageWithToken('next', 'cached')),
  )
  const { result } = await mount()
  await act(async () => result.current.loadMore())
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => later.resolve(pageWithToken('older', 'later')))
  search.mockResolvedValue(delta(['arrived', 'cached'], ['cached', 'later'], [], 'fresh'))
  await advance()
  expect(
    [...search.mock.calls].reverse().find(([, params]) => !params.pageToken)?.[1],
  ).toMatchObject({
    uiList: {
      owner: '1:0:account-a',
      request: {
        loadedIds: expect.arrayContaining(['cached', 'later']),
        refresh: true,
        cursor,
      },
    },
  })
  expect(result.current.threads.map((thread) => thread.id).sort()).toEqual([
    'arrived',
    'cached',
    'later',
  ])
  expect(result.current.list).toMatchObject({ nextPageToken: 'fresh' })
})

test('the Mail app retains the reader across arrivals, updates and authoritative departures', async () => {
  search.mockResolvedValueOnce(pageWithToken('next', 'existing', 'departed'))
  const store = createStore()
  store.set(activeRemoteAtom, 'team/one')
  await vaultWorkflow(store).open('team/one')
  const Surface = googleRenderer.sidebarApps!.find((app) => app.id === 'mail')!.render
  const view = render(
    <Provider store={store}>
      <Surface visible />
    </Provider>,
  )
  await act(async () => {})
  expect(search.mock.calls[0]?.[1]).toMatchObject({
    uiList: { owner: expect.any(String), request: { loadedIds: [] } },
  })
  await act(async () => fireEvent.click(screen.getByText('existing', { exact: true })))
  const reader = screen.getByRole('heading', { name: 'Opened mail' })
  const update = delta(['incoming', 'existing'], ['existing', 'departed'], ['departed'], 'fresh')
  update.threads[1] = { ...summary('existing'), snippet: 'Updated preview' }
  const later = deferred<ReturnType<typeof page>>()
  search.mockImplementation((_remote, params) =>
    params.pageToken === 'fresh' ? later.promise : Promise.resolve(update),
  )
  await advance()
  expect(screen.getByText('incoming', { exact: true })).toBeInTheDocument()
  expect(screen.getByText('Updated preview', { exact: true })).toBeInTheDocument()
  expect(screen.queryByText('departed', { exact: true })).toBeNull()
  expect(screen.getByRole('heading', { name: 'Opened mail' })).toBe(reader)
  expect(
    [...search.mock.calls].reverse().find(([, params]) => !params.pageToken)?.[1],
  ).toMatchObject({
    uiList: {
      owner: '1:0:account-a',
      request: {
        loadedIds: expect.arrayContaining(['existing', 'departed']),
        refresh: true,
        cursor,
      },
    },
  })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Load more' })))
  expect(search.mock.lastCall?.[1]).toMatchObject({ pageToken: 'fresh' })
  const reads = search.mock.calls.length
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(reads)
  await act(async () => later.resolve(page('older')))
  search.mockResolvedValueOnce(delta(['incoming'], ['existing', 'incoming', 'older']))
  await advance()
  expect(screen.getByText('older', { exact: true })).toBeInTheDocument()
  expect(screen.getByText('existing', { exact: true })).toBeInTheDocument()
  expect(screen.getAllByText('incoming', { exact: true })).toHaveLength(1)
  const hidden = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(hidden.promise)
  await advance()
  view.rerender(
    <Provider store={store}>
      <Surface visible={false} />
    </Provider>,
  )
  await act(async () => hidden.resolve(page('hidden-result')))
  expect(screen.queryByText('hidden-result')).toBeNull()
  const stopped = search.mock.calls.length
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(stopped)
  search.mockResolvedValue(page('restored'))
  view.rerender(
    <Provider store={store}>
      <Surface visible />
    </Provider>,
  )
  await act(async () => {})
  const oldVault = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(oldVault.promise)
  await advance()
  search.mockResolvedValue(page('current-vault'))
  await act(async () => {
    await vaultWorkflow(store).open('team/two')
  })
  expect(screen.getByText('current-vault', { exact: true })).toBeInTheDocument()
  await act(async () => oldVault.resolve(page('stale-vault')))
  expect(screen.queryByText('stale-vault', { exact: true })).toBeNull()
  const unmounted = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(unmounted.promise)
  await advance()
  const beforeUnmount = search.mock.calls.length
  view.unmount()
  await act(async () => unmounted.resolve(page('unmounted-result')))
  await advance()
  expect(search).toHaveBeenCalledTimes(beforeUnmount)
  expect(screen.queryByText('unmounted-result', { exact: true })).toBeNull()
})

test('new mail appears without manual refresh and leaves the open reader in place', async () => {
  const { result } = await mount()
  await act(async () => {
    result.current.openThread(summary('existing'))
  })
  search.mockResolvedValue(page('arrived', 'existing'))
  await advance()
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrived', 'existing'])
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.openId).toBe('existing')
})

test('automatic arrivals retain the selected inbox filters', async () => {
  const { result } = await mount()
  search.mockResolvedValue(page())
  await act(async () => {
    result.current.setLabel('reply-needed')
    result.current.setUnreadOnly(true)
  })
  labelled.mockImplementation(async (_remote, params) =>
    params.label === 'reply-needed' && params.unread === true
      ? page('filtered-arrival')
      : page('wrong-filter'),
  )
  await advance()
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['filtered-arrival'])
  expect(result.current.label).toBe('reply-needed')
  expect(result.current.unreadOnly).toBe(true)
})

test('an older periodic answer cannot undo an archive', async () => {
  const { result } = await mount()
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await advance()
  await act(async () => {
    await result.current.removeThreads(['existing'], 'archive')
  })
  await act(async () => {
    pending.resolve(page('existing'))
  })
  expect(result.current.threads).toEqual([])
})

test('periodic reads wait for a pending write without undoing optimistic state', async () => {
  const { result } = await mount()
  const pending = deferred<{ ok: true }>()
  archive.mockReturnValueOnce(pending.promise)
  let writing!: Promise<void>
  await act(async () => {
    writing = result.current.removeThreads(['existing'], 'archive')
  })
  await advance(90_000)
  expect(result.current.threads).toEqual([])
  expect(search).toHaveBeenCalledTimes(1)
  search.mockResolvedValue(page())
  await act(async () => {
    pending.resolve({ ok: true })
    await writing
  })
  await advance()
  expect(result.current.threads).toEqual([])
  expect(search).toHaveBeenCalledTimes(2)
})

test('periodic reads do not overlap a stalled initial mailbox read', async () => {
  const initial = deferred<ReturnType<typeof page>>()
  search.mockReturnValue(initial.promise)
  const { result } = await mount()
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(1)
  await act(async () => {
    initial.resolve(page('initial'))
  })
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['initial'])
})

test('a stalled periodic read is single flight and a later failure keeps usable mail', async () => {
  const { result } = await mount()
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => {
    pending.resolve(delta(['arrived'], ['existing'], ['existing']))
  })
  search.mockRejectedValueOnce(new Error('Offline'))
  await advance()
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrived'])
  search.mockResolvedValue(delta(['reconnected'], ['arrived'], ['arrived']))
  await advance()
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['reconnected'])
})

test('hidden mail drops its pending answer and performs no more periodic reads', async () => {
  const { result, rerender, unmount } = await mount()
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await advance()
  rerender({ account: 'account-a', visible: false })
  await act(async () => {
    pending.resolve(page('hidden-result'))
  })
  await advance(90_000)
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['existing'])
  expect(search).toHaveBeenCalledTimes(2)
  search.mockResolvedValue(delta(['visible-again'], ['existing'], ['existing']))
  rerender({ account: 'account-a', visible: true })
  await act(async () => {})
  expect(search).toHaveBeenCalledTimes(3)
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['visible-again'])
  unmount()
  const reads = search.mock.calls.length
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(reads)
})

test('a refused later-page removal while hidden recovers authoritative rows on return', async () => {
  search.mockResolvedValueOnce(pageWithToken('next', 'first')).mockResolvedValueOnce(page('later'))
  const { result, rerender } = await mount()
  await act(async () => result.current.loadMore())
  const refused = deferred<{ ok: true }>()
  archive.mockReturnValueOnce(refused.promise)
  let removal!: Promise<void>
  await act(async () => {
    removal = result.current.removeThreads(['later'], 'archive')
  })
  rerender({ account: 'account-a', visible: false })
  await act(async () => {
    refused.reject(new Error('Refused'))
    await removal
  })
  search.mockImplementation(async (_remote, params) => ({
    ...page('first', ...(params.uiList.request.loadedIds.includes('later') ? ['later'] : [])),
    uiList: {
      mode: 'coverage',
      cursor,
      revalidatedIds: params.uiList.request.loadedIds,
      removedIds: [],
    },
  }))
  rerender({ account: 'account-a', visible: true })
  await act(async () => {})
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['first', 'later'])
  expect(result.current.writeError).toBeTruthy()
  expect(search.mock.lastCall?.[1].uiList.request).not.toHaveProperty('cursor')
})

test('a manual search refresh hidden before completion resumes without waiting for polling', async () => {
  const { result, rerender } = await mount()
  search.mockResolvedValue(page('search-row'))
  await act(async () => result.current.search('subject:search-row'))
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await act(async () => result.current.refresh())
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads.map(({ id }) => id)).toEqual(['search-row'])
  rerender({ account: 'account-a', visible: false })
  await act(async () => pending.resolve(page('stale-search')))
  search.mockResolvedValue(page('fresh-search'))
  rerender({ account: 'account-a', visible: true })
  await act(async () => {})
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['fresh-search'])
})

test('returning before a hidden-era response settles immediately checks for new mail', async () => {
  const { result, rerender } = await mount()
  const pending = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(pending.promise)
  await advance()
  rerender({ account: 'account-a', visible: false })
  await advance(90_000)
  rerender({ account: 'account-a', visible: true })
  await act(async () => {})
  expect(search).toHaveBeenCalledTimes(2)
  search.mockResolvedValue(delta(['arrival'], ['existing']))
  await act(async () => pending.resolve(page('stale-hidden-answer')))
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['arrival', 'existing'])
})

test('a deferred later page cannot cross an account switch or lose the current rows', async () => {
  const later = deferred<ReturnType<typeof page>>()
  search.mockImplementation((_remote, params) =>
    params.pageToken === 'next'
      ? later.promise
      : Promise.resolve(pageWithToken('next', 'existing')),
  )
  const { result, rerender } = await mount()
  await act(async () => result.current.loadMore())
  await advance()
  expect(search).toHaveBeenCalledTimes(2)
  rerender({ account: 'account-b', visible: true })
  await advance()
  await act(async () => {
    later.resolve(page('wrong-route'))
  })
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['existing'])
  expect(new Set(result.current.threads.map((thread) => thread.id)).size).toBe(
    result.current.threads.length,
  )
})

test.each(['account', 'vault'] as const)(
  'a stalled old %s cannot block or replace the current inbox',
  async (context) => {
    const { result, rerender, store } = await mount()
    const old = deferred<ReturnType<typeof page>>()
    search.mockReturnValueOnce(old.promise)
    await advance()
    search.mockResolvedValue(page('current'))
    await act(async () => {
      if (context === 'account') rerender({ account: 'account-b', visible: true })
      else store.set(activeRemoteAtom, 'team/two')
    })
    search.mockResolvedValue(page('current-arrival', 'current'))
    await advance()
    expect(result.current.threads.map((thread) => thread.id)).toEqual([
      'current',
      'current-arrival',
    ])
    await act(async () => {
      old.resolve(page('old-account'))
    })
    expect(result.current.threads.map((thread) => thread.id)).toEqual([
      'current',
      'current-arrival',
    ])
  },
)

test('a queued marker intent replaces an invalidated search before its retired drain settles', async () => {
  const { result } = await mount()
  await act(async () => {
    result.current.openThread(summary('existing'))
  })
  const retiredMarker = deferred<{ ok: true }>()
  marker.mockReturnValueOnce(retiredMarker.promise)
  await act(async () => {
    result.current.activateMarker('existing', false)
  })
  const replacement = {
    threads: [summary('search-match')],
    nextPageToken: null,
    syncedAt: '2026-11-25T00:00:00Z',
  }
  const pendingSearch = deferred<typeof replacement>()
  search.mockReturnValueOnce(pendingSearch.promise).mockResolvedValue(replacement)
  await act(async () => {
    result.current.search('subject:queued')
  })
  await act(async () => {
    result.current.activateMarker('existing', false)
  })
  expect(marker).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => {
    pendingSearch.resolve({ ...replacement, threads: [summary('retired-search')] })
  })
  expect(result.current.list.kind).toBe('ready')
  expect(result.current.threads.map((thread) => thread.id)).toEqual(['search-match'])
  expect(result.current.openId).toBe('existing')
  annotations.mockResolvedValue({ existing: 'yellow-star' })
  await act(async () => {
    retiredMarker.resolve({ ok: true })
  })
  expect(result.current.searching).toBe(true)
  expect(result.current.list.kind).toBe('ready')
})

test('concurrent flag refusal restores the refused row even when history only changed another row', async () => {
  const initial = page('a', 'b')
  initial.threads = initial.threads.map((thread) => ({ ...thread, unread: true }))
  search.mockResolvedValue(initial)
  const { result } = await mount()
  const refused = deferred<void>()
  markRead.mockReturnValueOnce(refused.promise)
  let first!: Promise<boolean>
  await act(async () => {
    first = result.current.setRead('a', true)
    expect(await result.current.setRead('b', true)).toBe(true)
  })
  expect(result.current.threads.map(({ id, unread }) => ({ id, unread }))).toEqual([
    { id: 'a', unread: false },
    { id: 'b', unread: false },
  ])
  const checked = delta(['a', 'b'], ['a', 'b'])
  const coverage = {
    ...checked,
    threads: [{ ...summary('a'), unread: true }, summary('b')],
    uiList: { ...checked.uiList, mode: 'coverage' as const },
  }
  search.mockImplementation(
    (_remote: string, params: { uiList?: { request: { cursor?: unknown } } }) =>
      Promise.resolve(params.uiList?.request.cursor ? delta(['b'], ['a', 'b']) : coverage),
  )
  await act(async () => {
    refused.reject(new Error('Read change refused'))
    expect(await first).toBe(false)
  })
  const expected = [
    { id: 'a', unread: true },
    { id: 'b', unread: false },
  ]
  expect(result.current.threads.map(({ id, unread }) => ({ id, unread }))).toEqual(expected)
  await act(async () => {
    result.current.refresh()
  })
  expect(result.current.threads.map(({ id, unread }) => ({ id, unread }))).toEqual(expected)
})

test('pending marker writes suspend polling and manual refresh until persisted reconciliation', async () => {
  const { result } = await mount()
  const pending = deferred<{ ok: true }>()
  marker.mockReturnValueOnce(pending.promise)
  await act(async () => result.current.activateMarker('existing', false))
  expect(result.current.threads[0]).toMatchObject({ id: 'existing', starred: true })
  await act(async () => result.current.refresh())
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(1)
  annotations.mockResolvedValue({ existing: 'yellow-star' })
  search.mockResolvedValue({
    ...delta(['existing'], ['existing']),
    threads: [{ ...summary('existing'), starred: true }],
  })
  await act(async () => pending.resolve({ ok: true }))
  expect(search).toHaveBeenCalledTimes(2)
  expect(result.current.threads[0]).toMatchObject({ id: 'existing', starred: true })
})

test.each(['account', 'vault'] as const)(
  'mail counts advance on a poll and late counts cannot cross %s contexts',
  async (context) => {
    const { result, store, rerender } = await mount()
    expect(result.current.counts).toEqual({ unread: 16, total: 340 })
    expect(counts).toHaveBeenCalledWith('team/one', { expectedAccountSub: 'account-a' })
    counts.mockResolvedValue({ unread: 17, total: 341 })
    await advance()
    expect(result.current.counts).toEqual({ unread: 17, total: 341 })
    const oldCounts = deferred<{ unread: number; total: number }>()
    counts.mockReturnValue(oldCounts.promise)
    await advance()
    counts.mockResolvedValue({ unread: 2, total: 8 })
    await act(async () => {
      if (context === 'account') rerender({ account: 'account-b', visible: true })
      else store.set(activeRemoteAtom, 'team/two')
    })
    await act(async () => {
      oldCounts.resolve({ unread: 999, total: 999 })
    })
    expect(result.current.counts).toEqual({ unread: 2, total: 8 })
  },
)

test('the Mail app keeps selected filters and reader while counts and arrivals advance', async () => {
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const store = createStore()
  store.set(activeRemoteAtom, 'team/one')
  await vaultWorkflow(store).open('team/one')
  const Surface = googleRenderer.sidebarApps!.find((app) => app.id === 'mail')!.render
  render(
    <Provider store={store}>
      <Surface visible />
    </Provider>,
  )
  await act(async () => {})
  const user = userEvent.setup()
  expect(screen.getByText('16', { exact: true })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Personal mail label:/ }))
  await user.click(screen.getByRole('menuitemradio', { name: 'Reply needed' }))
  await user.click(screen.getByRole('tab', { name: 'Unread' }))
  await act(async () => {})
  await act(async () => fireEvent.click(screen.getByText('existing', { exact: true })))
  const reader = screen.getByRole('heading', { name: 'Opened mail' })
  counts.mockResolvedValue({ unread: 18, total: 342 })
  labelled.mockResolvedValue(page('filtered-arrival'))
  await advance()
  expect(labelled.mock.lastCall?.[1]).toMatchObject({
    label: 'reply-needed',
    unread: true,
  })
  expect(screen.getByText('filtered-arrival', { exact: true })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Opened mail' })).toBe(reader)
  expect(screen.getByRole('tab', { name: 'Unread' })).toHaveAttribute('aria-selected', 'true')
  expect(
    screen.getByRole('button', { name: 'Personal mail label: Reply needed' }),
  ).toBeInTheDocument()
})

test('manual refresh queues behind a stalled poll and stays single flight across timers', async () => {
  const { result } = await mount()
  const poll = deferred<ReturnType<typeof page>>()
  const manual = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(poll.promise).mockReturnValueOnce(manual.promise)
  await advance()
  await act(async () => result.current.refresh())
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(2)
  expect(result.current.threads.map((row) => row.id)).toEqual(['existing'])
  await act(async () => poll.resolve(delta(['incoming'], ['existing'])))
  expect(search).toHaveBeenCalledTimes(3)
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(3)
  await act(async () => manual.resolve(delta(['manual'], ['existing', 'incoming'])))
  expect(result.current.threads.map((row) => row.id)).toEqual(['existing', 'incoming', 'manual'])
})

test('mixed later-page bulk failures recover only refused rows after all concurrent writes settle', async () => {
  search
    .mockResolvedValueOnce(pageWithToken('next', 'first'))
    .mockResolvedValueOnce(page('later-a', 'later-b'))
  const { result } = await mount()
  await act(async () => result.current.loadMore())
  const refused = deferred<{ ok: true }>()
  const moved = deferred<{ ok: true }>()
  const concurrent = deferred<{ ok: true }>()
  archive.mockImplementation((_remote, { id }) =>
    id === 'later-a' ? refused.promise : id === 'later-b' ? moved.promise : concurrent.promise,
  )
  search.mockImplementation(async (_remote, params) => ({
    ...page(...(params.uiList.request.loadedIds.includes('later-a') ? ['later-a'] : [])),
    uiList: {
      mode: 'coverage',
      cursor,
      revalidatedIds: params.uiList.request.loadedIds,
      removedIds: params.uiList.request.loadedIds.filter((id: string) => id !== 'later-a'),
    },
  }))
  let bulk!: Promise<void>
  let other!: Promise<void>
  await act(async () => {
    bulk = result.current.removeThreads(['later-a', 'later-b'], 'archive')
    other = result.current.removeThreads(['first'], 'archive')
  })
  await act(async () => refused.reject(new Error('Refused')))
  await advance(90_000)
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => {
    moved.resolve({ ok: true })
    await bulk
  })
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => {
    concurrent.resolve({ ok: true })
    await other
  })
  expect(result.current.threads.map((row) => row.id)).toEqual(['later-a'])
  expect(result.current.writeError).toBeTruthy()
  expect(search.mock.lastCall?.[1].uiList.request).not.toHaveProperty('cursor')
})

test('Undo restores later-page mail through authoritative coverage', async () => {
  render(<Toaster />)
  search.mockResolvedValueOnce(pageWithToken('next', 'first')).mockResolvedValueOnce(page('later'))
  const { result } = await mount()
  await act(async () => result.current.loadMore())
  await act(async () => result.current.removeThreads(['later'], 'archive'))
  await advance(1)
  search.mockImplementation(async (_remote, params) => ({
    ...page('first', ...(params.uiList.request.loadedIds.includes('later') ? ['later'] : [])),
    uiList: {
      mode: 'coverage',
      cursor,
      revalidatedIds: params.uiList.request.loadedIds,
      removedIds: [],
    },
  }))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
  expect(unarchive).toHaveBeenCalledWith('team/one', {
    id: 'later',
    expectedAccountSub: 'account-a',
  })
  expect(result.current.threads.map((row) => row.id)).toEqual(['first', 'later'])
  expect(search.mock.lastCall?.[1].uiList.request).not.toHaveProperty('cursor')
})

test.each(['folder', 'filter', 'hidden'] as const)(
  'Undo is visibly dismissed when its %s owner retires',
  async (change) => {
    render(<Toaster />)
    const { result, rerender } = await mount()
    await act(async () => result.current.removeThreads(['existing'], 'archive'))
    await advance(1)
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    await act(async () => {
      if (change === 'folder') result.current.setFolder('sent')
      else if (change === 'filter') result.current.setUnreadOnly(true)
      else rerender({ account: 'account-a', visible: false })
    })
    await advance(100)
    await advance(1_000)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(unarchive).not.toHaveBeenCalled()
  },
)

test('a refresh error closes when the list is read again', async () => {
  render(<Toaster />)
  const { result } = await mount()
  search.mockRejectedValueOnce(new Error('Refused'))
  await act(async () => result.current.refresh())
  await advance(1)
  expect(document.querySelector('[data-type=error]')).not.toBeNull()
  await advance()
  await advance(100)
  await advance(1_000)
  expect(document.querySelector('[data-type=error]')).toBeNull()
})

test('mail details that fail in two reads give one warning, whose Retry asks for both', async () => {
  render(<Toaster />)
  const waiting = (...ids: string[]) => ({
    ...pageWithToken(ids[0] === 'first' ? 'next' : null, ...ids),
    threads: ids.map((id) => ({ ...summary(id), detailsPending: true })),
  })
  search.mockResolvedValueOnce(waiting('first')).mockResolvedValue(waiting('second'))
  details.mockRejectedValue(new Error('Refused'))
  const { result } = await mount()
  await act(async () => result.current.loadMore())
  await advance(1)
  expect(result.current.threads.map(({ id }) => id)).toEqual(['first', 'second'])
  expect(document.querySelectorAll('[data-type=warning]')).toHaveLength(1)

  details
    .mockReset()
    .mockImplementation(async (_remote, { ids }) =>
      ids.map((id: string) => ({ ...summary(id), detailsPending: false })),
    )
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
  await advance(1_000)
  expect(details.mock.calls.flatMap(([, { ids }]) => ids)).toEqual(['first', 'second'])
  expect(document.querySelector('[data-type=warning]')).toBeNull()
})

test('mail details that fail again after Retry are told again', async () => {
  render(<Toaster />)
  search.mockResolvedValue({
    ...page('first'),
    threads: [{ ...summary('first'), detailsPending: true }],
  })
  details.mockRejectedValue(new Error('Refused'))
  await mount()
  await advance(1)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
  await advance(1_000)
  expect(details).toHaveBeenCalledTimes(2)
  expect(document.querySelectorAll('[data-type=warning]')).toHaveLength(1)
})

test('lookahead is bounded and Load more promotes the buffered page', async () => {
  search.mockImplementation(async (_remote, params) =>
    params.pageToken === 'next'
      ? pageWithToken('older', 'second')
      : params.pageToken === 'older'
        ? page('third')
        : pageWithToken('next', 'first'),
  )
  const { result } = await mount()
  await act(async () => {})
  expect(result.current.threads.map(({ id }) => id)).toEqual(['first'])
  expect(search).toHaveBeenCalledTimes(2)
  await act(async () => result.current.loadMore())
  expect(result.current.threads.map(({ id }) => id)).toEqual(['first', 'second'])
  expect(search.mock.calls.filter(([, params]) => params.pageToken === 'next')).toHaveLength(1)
  expect(search).toHaveBeenCalledTimes(3)
  await act(async () => {})
  expect(search).toHaveBeenCalledTimes(3)
})

test('foreground refresh does not wait for speculative older mail', async () => {
  const older = deferred<ReturnType<typeof page>>()
  const refreshed = deferred<ReturnType<typeof page>>()
  let first = true
  search.mockImplementation((_remote, params) => {
    if (params.pageToken) return older.promise
    if (first) {
      first = false
      return Promise.resolve(pageWithToken('next', 'first'))
    }
    return refreshed.promise
  })
  const { result } = await mount()
  await act(async () => result.current.refreshList())
  expect(search).toHaveBeenCalledTimes(3)
  expect(result.current.refreshing).toBe(true)
  expect(result.current.threads.map(({ id }) => id)).toEqual(['first'])
  await act(async () => refreshed.resolve(delta(['fresh'], ['first'], ['first'])))
  await act(async () => older.resolve(page('stale-older')))
  expect(result.current.threads.map(({ id }) => id)).toEqual(['fresh'])
})

test('opening unread mail while details load does not strand decorations or undo read state', async () => {
  const pending = deferred<ThreadSummary[]>()
  search.mockResolvedValue({
    ...page('unread'),
    threads: [{ ...summary('unread'), unread: true, detailsPending: true }],
  })
  details.mockReturnValue(pending.promise)
  const { result } = await mount()
  await act(async () => result.current.openThread(result.current.threads[0]!))
  expect(result.current.threads[0]?.unread).toBe(false)
  await act(async () =>
    pending.resolve([
      { ...summary('unread'), unread: true, labels: ['Projects'], hasInvite: true },
    ]),
  )
  expect(result.current.threads[0]).toMatchObject({
    unread: false,
    hasInvite: true,
    labels: ['Projects'],
    detailsPending: false,
  })
})

test('refreshing a time-sensitive search replaces expired results without blanking the list', async () => {
  const { result } = await mount()
  search.mockResolvedValue(page('yesterday'))
  await act(async () => result.current.search('newer_than:1d'))
  const refreshed = deferred<ReturnType<typeof page>>()
  search.mockReturnValueOnce(refreshed.promise)
  await act(async () => result.current.refreshList())
  expect(result.current.threads.map(({ id }) => id)).toEqual(['yesterday'])
  await act(async () => refreshed.resolve(page('today')))
  expect(result.current.threads.map(({ id }) => id)).toEqual(['today'])
})

test('shared Mail opens scoped Google task links, requires explicit switching from withdrawn Google to limited mail and clears the all-off vault', async () => {
  const store = createStore()
  const remote = 'team/one'
  store.set(activeRemoteAtom, remote)
  await vaultWorkflow(store).open(remote)
  const plugin = communicationsRenderer([
    {
      provider: googleRenderer.info.id,
      apps: googleRenderer.sidebarApps,
      account: googleRenderer.serviceAccount,
      serviceAccounts: googleRenderer.serviceAccounts,
      prepareService: googleRenderer.prepareService,
      setContacts: googleRenderer.setContacts,
      watchNavigation: googleRenderer.watchNavigation,
      recovery: googleRenderer.recovery,
      navigateSource: googleRenderer.navigateSource,
    },
  ])
  available = 'google'
  const stop = plugin.vault(remote, store)
  await act(async () => {})
  const View = store.get(plugin.sidebarApps)[0]!.render
  render(
    <Provider store={store}>
      <View visible />
    </Provider>,
  )
  await act(async () => {})
  expect(screen.getByText('existing', { exact: true })).toBeInTheDocument()
  for (const id of ['outside-list', 'outside-list']) {
    await act(async () => {
      expect(
        await googleRenderer.navigateSource(
          store,
          { vault: remote, provider: 'google', account: 'account-a', kind: 'mail-thread', id },
          () => true,
        ),
      ).toBe(true)
    })
    expect(thread).toHaveBeenCalledWith(
      remote,
      expect.objectContaining({ id, expectedAccountSub: 'account-a' }),
    )
  }
  expect(thread).toHaveBeenCalledTimes(2)
  available = 'limited'
  await act(async () => plugin.events['services-changed']({ remote, payload: null }, store))
  expect(screen.queryByText('Opened mail')).toBeNull()
  expect(screen.queryByText('Read-only inbox')).toBeNull()
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Choose account' }))
  await user.click(await screen.findByText('limited · account-a'))
  expect(await screen.findByText('Read-only inbox')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Compose' })).toBeNull()
  available = null
  await act(async () => plugin.events['services-changed']({ remote, payload: null }, store))
  expect(store.get(plugin.sidebarApps)).toEqual([])
  expect(screen.queryByText('Read-only inbox')).toBeNull()
  stop()
})
