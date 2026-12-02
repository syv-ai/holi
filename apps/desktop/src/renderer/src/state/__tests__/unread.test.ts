import { createStore } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '../vaults'
import { markAllReadAtom, subscribeToUnread, unreadAtom } from '../unread'

const unreadQuery = vi.hoisted(() => vi.fn())
const markRead = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: { files: { unread: { query: unreadQuery }, markAllRead: { mutate: markRead } } },
}))

const listeners = new Set<(event: { remote: string; paths: string[] }) => void>()
const onUnread = (callback: (event: { remote: string; paths: string[] }) => void) => {
  listeners.add(callback)
  return () => listeners.delete(callback)
}

const installWindow = () => {
  const prior = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    holi: { vault: { onUnread } },
  }
  return () => {
    if (prior === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = prior
  }
}

afterEach(() => {
  listeners.clear()
  unreadQuery.mockReset()
  markRead.mockReset()
})

test('loads for one vault do not invalidate another vault response', async () => {
  const restore = installWindow()
  const answers = new Map<string, (paths: string[]) => void>()
  unreadQuery.mockImplementation(
    ({ remote }: { remote: string }) =>
      new Promise<string[]>((resolve) => answers.set(remote, (paths) => resolve(paths))),
  )
  const store = createStore()
  store.set(activeRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  store.set(activeRemoteAtom, 'team/b')

  answers.get('team/a')?.(['a.md'])
  await Promise.resolve()
  store.set(activeRemoteAtom, 'team/a')
  expect([...store.get(unreadAtom)]).toEqual(['a.md'])

  stop()
  restore()
})

test('mark all read invalidates an older load and a later push stays authoritative', async () => {
  const restore = installWindow()
  let resolveQuery!: (paths: string[]) => void
  unreadQuery.mockReturnValue(new Promise((resolve) => (resolveQuery = resolve)))
  markRead.mockResolvedValue(undefined)
  const store = createStore()
  store.set(activeRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  listeners.forEach((listener) => listener({ remote: 'team/a', paths: ['before.md'] }))
  const marking = store.set(markAllReadAtom)
  resolveQuery(['stale.md'])
  await marking
  await Promise.resolve()
  expect([...store.get(unreadAtom)]).toEqual([])

  listeners.forEach((listener) => listener({ remote: 'team/a', paths: ['new.md'] }))
  expect([...store.get(unreadAtom)]).toEqual(['new.md'])
  stop()
  restore()
})

test('a failed mark-all request does not overwrite a newer push', async () => {
  const restore = installWindow()
  unreadQuery.mockResolvedValue([])
  let rejectMutation!: (error: Error) => void
  markRead.mockReturnValue(new Promise((_, reject) => (rejectMutation = reject)))
  const store = createStore()
  store.set(activeRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  listeners.forEach((listener) => listener({ remote: 'team/a', paths: ['old.md'] }))
  const marking = store.set(markAllReadAtom)
  listeners.forEach((listener) => listener({ remote: 'team/a', paths: ['new.md'] }))
  rejectMutation(new Error('offline'))
  await marking
  expect([...store.get(unreadAtom)]).toEqual(['new.md'])

  stop()
  restore()
})
