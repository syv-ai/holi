import { createStore } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, openedRemoteAtom } from '../vaults'
import { sessionAtom } from '../session'
import { subscriptionEpochAtom } from '../subscriptions'
import {
  markReadAtom,
  subscribeToUnread,
  unreadAtom,
  unreadErrorAtom,
  unreadReadyAtom,
} from '../unread'

const unreadQuery = vi.hoisted(() => vi.fn())
const markRead = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: { files: { unread: { query: unreadQuery }, markRead: { mutate: markRead } } },
}))

const snapshotListeners = new Set<(event: { remote: string; snapshot: unknown }) => void>()
const committedListeners = new Set<(event: { remote: string; paths: string[] | null }) => void>()
const installWindow = () => {
  const prior = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    holi: {
      vault: {
        onSnapshot: (cb: (event: { remote: string; snapshot: unknown }) => void) => {
          snapshotListeners.add(cb)
          return () => snapshotListeners.delete(cb)
        },
        onCommitted: (cb: (event: { remote: string; paths: string[] | null }) => void) => {
          committedListeners.add(cb)
          return () => committedListeners.delete(cb)
        },
      },
    },
  }
  return () => {
    if (prior === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = prior
  }
}
const viewer = { login: 'viewer' }
const view = (paths: string[], receipt = 'captured') => ({
  paths,
  receipt,
  histories: paths.map((path) => ({ path, complete: true, history: '' })),
})

afterEach(() => {
  snapshotListeners.clear()
  committedListeners.clear()
  unreadQuery.mockReset()
  markRead.mockReset()
})

test('retries a stale publication without exposing it as an unread error', async () => {
  const restore = installWindow()
  const answers: {
    resolve: (value: ReturnType<typeof view>) => void
    reject: (error: Error) => void
  }[] = []
  unreadQuery.mockImplementation(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
  )
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  const stale = Object.assign(new Error('The unread view changed; retry.'), {
    data: { code: 'PRECONDITION_FAILED' },
  })
  answers[0]!.reject(stale)
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(store.get(unreadErrorAtom)).toBeNull()
  answers[1]!.resolve(view(['fresh.md']))
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['fresh.md']))
  expect(store.get(unreadErrorAtom)).toBeNull()
  stop()
  restore()
})

test('bounds stale retries without making cached data ready and recovers on a later refresh', async () => {
  const restore = installWindow()
  const answers: {
    resolve: (value: ReturnType<typeof view>) => void
    reject: (error: Error) => void
  }[] = []
  unreadQuery.mockImplementation(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
  )
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  const stale = Object.assign(new Error('The unread view changed; retry.'), {
    data: { code: 'PRECONDITION_FAILED' },
  })
  answers[0]!.resolve(view(['cached.md']))
  await vi.waitFor(() => expect(store.get(unreadReadyAtom)).toBe(true))
  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  answers[1]!.reject(stale)
  await vi.waitFor(() => expect(answers).toHaveLength(3))
  answers[2]!.reject(stale)
  await Promise.resolve()
  await Promise.resolve()
  expect(unreadQuery).toHaveBeenCalledTimes(3)
  expect(store.get(unreadReadyAtom)).toBe(false)
  expect([...store.get(unreadAtom)]).toEqual(['cached.md'])
  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  await vi.waitFor(() => expect(answers).toHaveLength(4))
  answers[3]!.resolve(view(['fresh.md']))
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['fresh.md']))
  stop()
  restore()
})

test('waits for a signed-in session and resumes after sign-in', async () => {
  const restore = installWindow()
  unreadQuery.mockResolvedValue(view(['fresh.md']))
  const store = createStore()
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  await Promise.resolve()
  expect(unreadQuery).not.toHaveBeenCalled()
  store.set(sessionAtom, viewer)
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['fresh.md']))
  store.set(sessionAtom, null)
  expect(store.get(unreadReadyAtom)).toBe(false)
  await Promise.resolve()
  expect(unreadQuery).toHaveBeenCalledTimes(1)
  stop()
  restore()
})

test('waits for the selected vault to open before querying and recovers after readiness', async () => {
  const restore = installWindow()
  unreadQuery
    .mockResolvedValueOnce(view(['fresh.md']))
    .mockRejectedValue(new Error('History query failed'))
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  await Promise.resolve()
  expect(unreadQuery).not.toHaveBeenCalled()
  expect(store.get(unreadErrorAtom)).toBeNull()

  store.set(openedRemoteAtom, 'team/a')
  await vi.waitFor(() => expect(unreadQuery).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['fresh.md']))
  expect(store.get(unreadErrorAtom)).toBeNull()

  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  await vi.waitFor(() => expect(unreadQuery).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(store.get(unreadErrorAtom)).toBe('History query failed'))
  stop()
  restore()
})

test.each(['success', 'failure'])(
  'a stale %s cannot make cached unread state ready before the vault reopens',
  async (outcome) => {
    const restore = installWindow()
    const answers: {
      resolve: (value: ReturnType<typeof view>) => void
      reject: (error: Error) => void
    }[] = []
    unreadQuery.mockImplementation(
      () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    )
    const store = createStore()
    store.set(sessionAtom, viewer)
    store.set(activeRemoteAtom, 'team/b')
    store.set(openedRemoteAtom, 'team/b')
    const stop = subscribeToUnread(store)
    try {
      answers[0]!.resolve(view([]))
      await vi.waitFor(() => expect(store.get(unreadReadyAtom)).toBe(true))
      store.set(activeRemoteAtom, 'team/a')
      store.set(openedRemoteAtom, 'team/a')
      await vi.waitFor(() => expect(answers).toHaveLength(2))
      store.set(openedRemoteAtom, null)
      store.set(activeRemoteAtom, 'team/b')
      if (outcome === 'success') answers[1]!.resolve(view(['stale.md']))
      else answers[1]!.reject(new Error('Late history failure'))
      await Promise.resolve()
      await Promise.resolve()
      expect(store.get(unreadReadyAtom)).toBe(false)
      expect(store.get(unreadErrorAtom)).toBeNull()
      store.set(openedRemoteAtom, 'team/b')
      expect(store.get(unreadReadyAtom)).toBe(false)
      await vi.waitFor(() => expect(answers).toHaveLength(3))
      answers[2]!.resolve(view(['fresh.md']))
      await vi.waitFor(() => expect(store.get(unreadReadyAtom)).toBe(true))
      expect([...store.get(unreadAtom)]).toEqual(['fresh.md'])
    } finally {
      stop()
      restore()
    }
  },
)

test('loads the active vault and ignores answers made stale by switching away and back', async () => {
  const restore = installWindow()
  const answers: ((value: ReturnType<typeof view>) => void)[] = []
  unreadQuery.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  store.set(activeRemoteAtom, 'team/b')
  store.set(openedRemoteAtom, 'team/b')
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  answers[0]?.(view(['stale.md']))
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect([...store.get(unreadAtom)]).toEqual([])
  answers[1]?.(view(['fresh.md']))
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['fresh.md']))
  expect([...store.get(unreadAtom)]).toEqual(['fresh.md'])
  stop()
  restore()
})

test('retains the warning throughout background retries until a complete response arrives', async () => {
  const restore = installWindow()
  const answers: {
    resolve: (value: ReturnType<typeof view>) => void
    reject: (error: Error) => void
  }[] = []
  unreadQuery.mockImplementation(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
  )
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  const incomplete = {
    ...view(['a.md']),
    histories: [{ path: 'a.md', complete: false, history: '' }],
  }
  const transitions: { ready: boolean; warning: boolean }[] = []
  const record = () =>
    transitions.push({
      ready: store.get(unreadReadyAtom),
      warning: store.get(unreadErrorAtom) !== null,
    })
  const offError = store.sub(unreadErrorAtom, record)
  const offReady = store.sub(unreadReadyAtom, record)
  answers[0]!.resolve(incomplete)
  await vi.waitFor(() => expect(store.get(unreadErrorAtom)).not.toBeNull())
  expect(transitions.filter((state) => state.ready).every((state) => state.warning)).toBe(true)
  transitions.length = 0
  const warning = store.get(unreadErrorAtom)

  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  expect(store.get(unreadErrorAtom)).toBe(warning)
  expect(store.get(unreadReadyAtom)).toBe(false)
  answers[1]!.resolve(incomplete)
  await vi.waitFor(() => expect(store.get(unreadReadyAtom)).toBe(true))
  expect(transitions.every((state) => state.warning)).toBe(true)

  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  answers[2]!.reject(new Error('History query failed'))
  await vi.waitFor(() => expect(store.get(unreadErrorAtom)).toBe('History query failed'))
  expect([...store.get(unreadAtom)]).toEqual(['a.md'])
  expect(transitions.every((state) => state.warning)).toBe(true)

  snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))
  expect(store.get(unreadErrorAtom)).toBe('History query failed')
  answers[3]!.resolve(view(['b.md']))
  await vi.waitFor(() => expect(store.get(unreadReadyAtom)).toBe(true))
  expect(store.get(unreadErrorAtom)).toBeNull()
  expect([...store.get(unreadAtom)]).toEqual(['b.md'])
  offError()
  offReady()
  stop()
  restore()
})

test.each(['vault', 'account', 'subscription'])(
  'retires the warning on a %s change and ignores stale or disposed replies',
  async (context) => {
    const restore = installWindow()
    const answers: ((value: ReturnType<typeof view>) => void)[] = []
    unreadQuery.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    const store = createStore()
    store.set(sessionAtom, viewer)
    store.set(activeRemoteAtom, 'team/a')
    store.set(openedRemoteAtom, 'team/a')
    const stop = subscribeToUnread(store)
    const incomplete = {
      ...view(['a.md']),
      histories: [{ path: 'a.md', complete: false, history: '' }],
    }
    answers[0]!(incomplete)
    await vi.waitFor(() => expect(store.get(unreadErrorAtom)).not.toBeNull())
    snapshotListeners.forEach((listener) => listener({ remote: 'team/a', snapshot: {} }))

    if (context === 'vault') {
      store.set(activeRemoteAtom, 'team/b')
      store.set(openedRemoteAtom, 'team/b')
    } else if (context === 'account') store.set(sessionAtom, { login: 'other' })
    else store.set(subscriptionEpochAtom, (epoch) => epoch + 1)

    expect(store.get(unreadErrorAtom)).toBeNull()
    expect(store.get(unreadReadyAtom)).toBe(false)
    answers[1]!({ ...incomplete, paths: ['stale.md'] })
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    expect(store.get(unreadErrorAtom)).toBeNull()
    expect(store.get(unreadReadyAtom)).toBe(false)
    expect(store.get(unreadAtom).has('stale.md')).toBe(false)

    stop()
    answers[2]!(incomplete)
    await Promise.resolve()
    expect(store.get(unreadErrorAtom)).toBeNull()
    expect(store.get(unreadAtom).has('a.md')).toBe(context !== 'vault')
    restore()
  },
)

test('marks only the captured selection read and refreshes the unread view', async () => {
  const restore = installWindow()
  unreadQuery.mockResolvedValueOnce(view(['a.md', 'b.md'])).mockResolvedValueOnce(view(['b.md']))
  markRead.mockResolvedValue(true)
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['a.md', 'b.md']))
  await store.set(markReadAtom, 'a.md')
  expect(markRead).toHaveBeenCalledWith({ remote: 'team/a', path: 'a.md', receipt: 'captured' })
  expect([...store.get(unreadAtom)]).toEqual(['b.md'])
  stop()
  restore()
})

test('refreshes after an unsuccessful receipt mutation so later changes remain unread', async () => {
  const restore = installWindow()
  unreadQuery.mockResolvedValueOnce(view(['a.md'])).mockResolvedValueOnce(view(['a.md', 'b.md']))
  markRead.mockResolvedValue(false)
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['a.md']))

  await store.set(markReadAtom, 'a.md')

  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['a.md', 'b.md']))
  expect(markRead).toHaveBeenCalledWith({ remote: 'team/a', path: 'a.md', receipt: 'captured' })
  stop()
  restore()
})

test('refreshes after a snapshot and keeps other vault activity isolated', async () => {
  const restore = installWindow()
  unreadQuery.mockResolvedValue(view(['a.md']))
  const store = createStore()
  store.set(sessionAtom, viewer)
  store.set(activeRemoteAtom, 'team/a')
  store.set(openedRemoteAtom, 'team/a')
  const stop = subscribeToUnread(store)
  await vi.waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['a.md']))
  snapshotListeners.forEach((listener) => listener({ remote: 'team/b', snapshot: {} }))
  expect(unreadQuery).toHaveBeenCalledTimes(1)
  stop()
  restore()
})
