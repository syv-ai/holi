import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { mailLabelsChanged } from '../renderer/use-mail-labels'
import { createStore } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ThreadSummary } from '../renderer/mail/use-mail'
import { useMailList } from '../renderer/mail/use-mail-list'

const { labelled, search, counts } = vi.hoisted(() => ({
  labelled: vi.fn(),
  search: vi.fn(),
  counts: vi.fn(),
}))
vi.mock('@/plugin-api', async () => {
  const { atom } = await import('jotai')
  return { activeRemoteRevisionValueAtom: atom(0), toast: { dismiss: () => {} } }
})
vi.mock('../renderer/account', async () => {
  const { atom } = await import('jotai')
  return {
    googleAccountRevisionAtom: atom(0),
    mailContinuityAtom: atom(null),
    useGoogleAccount: () => ({ loading: false, readError: false, currentSub: 'account-a' }),
  }
})
vi.mock('../renderer/google-cap', () => ({
  googleCap: { mailLabelThreads: labelled, search, mailCounts: counts },
}))

const watchNotFound = () => () => undefined
const params = { mailbox: 'sent' as const, unread: true, starred: true }
const page = (ids: string[], nextPageToken: string | null = null) => ({
  threads: ids.map((id): ThreadSummary => ({
    id,
    subject: id,
    date: '2026-12-13T10:00:00Z',
    from: { name: 'Ada', email: 'ada@example.com' },
    snippet: '',
    unread: true,
    answered: false,
    messageCount: 1,
    webUrl: `https://mail.google.com/mail/#inbox/${id}`,
    starred: true,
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
  })),
  nextPageToken,
  syncedAt: '2026-12-13T10:00:00Z',
})

beforeEach(() => {
  vi.clearAllMocks()
  labelled.mockResolvedValue(page(['first'], 'next'))
  counts.mockResolvedValue({ unread: 0, total: 0 })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function useFilteredList(account = 'account-a') {
  return useMailList({
    remote: 'owner/vault',
    account,
    visible: true,
    drafts: false,
    supported: true,
    label: 'reply-needed',
    params,
    visibleRowCount: 1,
    watchNotFound,
  })
}

test('label filtering pages through annotations without Gmail cursors or prefetch and refresh removes old matches', async () => {
  const { result } = renderHook(() => useFilteredList())
  await waitFor(() => expect(result.current.list.kind).toBe('ready'))
  expect(labelled).toHaveBeenCalledExactlyOnceWith('owner/vault', {
    expectedAccountSub: 'account-a',
    label: 'reply-needed',
    mailbox: 'sent',
    unread: true,
    starred: true,
    limit: 1,
  })
  expect(search).not.toHaveBeenCalled()
  labelled.mockResolvedValueOnce(page(['second']))
  act(() => result.current.loadMore())
  await waitFor(() => {
    expect(
      result.current.list.kind === 'ready' && result.current.list.threads.map(({ id }) => id),
    ).toEqual(['first', 'second'])
  })
  expect(labelled.mock.calls.at(-1)?.[1]).toMatchObject({ pageToken: 'next' })
  labelled.mockResolvedValueOnce(page(['second']))
  act(() => result.current.refresh())
  await waitFor(() => {
    expect(
      result.current.list.kind === 'ready' && result.current.list.threads.map(({ id }) => id),
    ).toEqual(['second'])
  })
  expect(labelled.mock.calls.at(-1)?.[1]).not.toHaveProperty('uiList')
  expect(search).not.toHaveBeenCalled()
})

test('local label changes refresh only the matching vault and account', async () => {
  const { result } = renderHook(() => useFilteredList())
  await waitFor(() => expect(result.current.list.kind).toBe('ready'))
  const notify = (remote: string, account: string) =>
    window.dispatchEvent(
      new CustomEvent('holi-mail-labels-changed', { detail: { remote, account } }),
    )
  act(() => {
    notify('other/vault', 'account-a')
    notify('owner/vault', 'account-b')
  })
  expect(labelled).toHaveBeenCalledTimes(1)
  labelled.mockResolvedValueOnce(page([]))
  act(() => {
    notify('owner/vault', 'account-a')
  })
  await waitFor(() => {
    expect(result.current.list.kind === 'ready' && result.current.list.threads).toEqual([])
  })
})

test('an account change discards an old label-page completion', async () => {
  let finish!: (value: ReturnType<typeof page>) => void
  labelled.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const { result, rerender } = renderHook(({ account }) => useFilteredList(account), {
    initialProps: { account: 'account-a' },
  })
  labelled.mockResolvedValueOnce(page(['account-b-thread']))
  rerender({ account: 'account-b' })
  await waitFor(() => expect(result.current.list.kind).toBe('ready'))
  await act(async () => {
    finish(page(['stale']))
  })
  expect(
    result.current.list.kind === 'ready' && result.current.list.threads.map(({ id }) => id),
  ).toEqual(['account-b-thread'])
})

test('plugin label events refresh the bound account and ignore unrelated events', async () => {
  const { result } = renderHook(() => useFilteredList())
  await waitFor(() => expect(result.current.list.kind).toBe('ready'))
  act(() => {
    mailLabelsChanged(
      { remote: 'owner/vault', payload: { expectedAccountSub: 'account-b' } },
      createStore(),
    )
    mailLabelsChanged(
      { remote: 'other/vault', payload: { expectedAccountSub: 'account-a' } },
      createStore(),
    )
  })
  expect(labelled).toHaveBeenCalledTimes(1)
  labelled.mockResolvedValueOnce(page([]))
  act(() => {
    mailLabelsChanged(
      { remote: 'owner/vault', payload: { expectedAccountSub: 'account-a' } },
      createStore(),
    )
  })
  await waitFor(() => {
    expect(result.current.list.kind === 'ready' && result.current.list.threads).toEqual([])
  })
})

test('polling revalidates the loaded range, removes stale matches, and retains pagination progress', async () => {
  let poll!: () => void
  const interval = setInterval
  vi.spyOn(window, 'setInterval').mockImplementation((callback, delay, ...args) => {
    if (delay === 30_000) poll = callback as () => void
    return interval(callback, delay, ...args)
  })
  labelled.mockResolvedValueOnce(page(['stale'], 'page-2'))
  const { result } = renderHook(() => useFilteredList())
  await waitFor(() => expect(result.current.list.kind).toBe('ready'))
  labelled.mockResolvedValueOnce(page(['retained'], 'page-3'))
  act(() => result.current.loadMore())
  await waitFor(() => {
    expect(result.current.list.kind === 'ready' && result.current.list.threads).toHaveLength(2)
  })
  labelled.mockResolvedValueOnce(page(['new'], 'updated-page-2'))
  labelled.mockResolvedValueOnce(page(['retained'], 'updated-page-3'))
  act(() => poll())
  await waitFor(() => {
    expect(
      result.current.list.kind === 'ready' && result.current.list.threads.map(({ id }) => id),
    ).toEqual(['new', 'retained'])
    expect(result.current.list.kind === 'ready' && result.current.list.nextPageToken).toBe(
      'updated-page-3',
    )
  })
  labelled.mockResolvedValueOnce(page(['tail']))
  act(() => result.current.loadMore())
  await waitFor(() => {
    expect(
      result.current.list.kind === 'ready' && result.current.list.threads.map(({ id }) => id),
    ).toEqual(['new', 'retained', 'tail'])
    expect(result.current.list.kind === 'ready' && result.current.list.nextPageToken).toBeNull()
  })
  expect(labelled.mock.calls.at(-1)?.[1]).toMatchObject({ pageToken: 'updated-page-3' })
})
