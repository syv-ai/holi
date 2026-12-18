import { act } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { activeRemoteAtom, openedRemoteAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { subscriptionEpochAtom } from '@/state/subscriptions'
import { documentRunsAtom } from '@/state/document-runs'
import { unreadAtom, subscribeToUnread } from '@/state/unread'
import { render, screen, waitFor } from '@/test/render'
import { CatchUpView } from '../catch-up-view'

const api = vi.hoisted(() => ({
  unread: vi.fn(),
  read: vi.fn(),
  compare: vi.fn(),
  acknowledge: vi.fn(),
}))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    files: { unread: { query: api.unread } },
    subscriptions: {
      readForDisplay: { query: api.read },
      acknowledgeDisplay: { mutate: api.acknowledge },
    },
    history: { compareRevisions: { query: api.compare } },
  },
}))

const snapshots = new Set<(event: { remote: string }) => void>()
const stops: (() => void)[] = []
let paths = ['z.md', 'a.md']
let receipt = 0
let previousHoli: typeof window.holi
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const response = () => ({
  paths: [...paths],
  receipt: 'query-proof',
  histories: paths.map((path) => ({ path, complete: true, history: '' })),
})
const captured = (path: string) => ({
  receipt: String(++receipt),
  revision: B,
  priorSeen: A,
  text: 'captured ' + path + '\n',
})

beforeEach(() => {
  previousHoli = window.holi
  window.holi = {
    vault: {
      onSnapshot: (listener: (event: { remote: string }) => void) => {
        snapshots.add(listener)
        return () => snapshots.delete(listener)
      },
      onCommitted: () => () => {},
    },
  } as unknown as typeof window.holi
  paths = ['z.md', 'a.md']
  receipt = 0
  api.unread.mockImplementation(async () => response())
  api.read.mockImplementation(async ({ path }: { path: string }) => captured(path))
  api.compare.mockImplementation(async ({ path }: { path: string }) => ({
    kind: 'text',
    before: 'previous ' + path + '\n',
    after: 'captured ' + path + '\n',
  }))
  api.acknowledge.mockImplementation(async ({ path }: { path: string }) => {
    paths = paths.filter((item) => item !== path)
    return { seen: B, previous: A }
  })
})
afterEach(() => {
  stops.splice(0).forEach((stop) => stop())
  snapshots.clear()
  window.holi = previousHoli
  vi.resetAllMocks()
})

function setup() {
  const store = createStore()
  store.set(activeRemoteAtom, 'team/repo')
  store.set(openedRemoteAtom, 'team/repo')
  store.set(sessionAtom, { login: 'ada' })
  stops.push(subscribeToUnread(store))
  const show = (visible = true, focused = true) => (
    <Provider store={store}>
      <CatchUpView visible={visible} focused={focused} />
    </Provider>
  )
  const view = render(show())
  return { store, show, view, user: userEvent.setup() }
}
const displayedText = (path: string) => screen.findByText('captured ' + path, { exact: false })
const refresh = async () => {
  await act(async () => {
    snapshots.forEach((listener) => listener({ remote: 'team/repo' }))
  })
}

test('reviews sorted captured revisions without advancing when the tree marker clears', async () => {
  const { store, user } = setup()
  await displayedText('a.md')
  await waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['z.md']))
  expect(screen.getByText('1 of 2 files · 1 unread')).toBeVisible()
  expect(screen.getByText('Source unknown')).toBeVisible()
  expect(api.compare).toHaveBeenCalledWith({
    remote: 'team/repo',
    path: 'a.md',
    before: A,
    after: B,
  })
  expect(api.acknowledge).toHaveBeenCalledWith({ remote: 'team/repo', path: 'a.md', receipt: '1' })
  await user.click(screen.getByRole('button', { name: 'Next file' }))
  await displayedText('z.md')
  await user.click(screen.getByRole('button', { name: 'Previous file' }))
  await displayedText('a.md')
  expect(screen.getByText('1 of 2 files · 0 unread')).toBeVisible()
})

test('later arrivals stay unread without replacing the displayed comparison', async () => {
  paths = ['a.md']
  const { store, user } = setup()
  await displayedText('a.md')
  await waitFor(() => expect([...store.get(unreadAtom)]).toEqual([]))
  paths = ['a.md', 'later.md']
  api.read.mockImplementation(async ({ path }: { path: string }) => ({
    ...captured(path),
    text: 'new arrival\n',
  }))
  await refresh()
  await waitFor(() => expect(store.get(unreadAtom).size).toBe(2))
  await displayedText('a.md')
  expect(screen.queryByText('new arrival')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Review remaining changes' }))
  expect(await screen.findByText(/does not match the captured revision/)).toBeVisible()
  expect(store.get(unreadAtom).size).toBe(2)
})

test('distinguishes initial loading, empty and failed queries', async () => {
  let finish!: (value: ReturnType<typeof response>) => void
  api.unread.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const { user } = setup()
  expect(screen.getByRole('status', { name: 'Loading changes' })).toBeVisible()
  paths = []
  await act(async () => finish(response()))
  expect(await screen.findByText('No changes to review')).toBeVisible()
  api.unread.mockRejectedValue(new Error('history unavailable'))
  await user.click(screen.getByRole('button', { name: 'Refresh changes' }))
  await refresh()
  expect(await screen.findByText('history unavailable')).toBeVisible()
})

test.each(['hidden', 'unfocused', 'locked', 'unsubscribed', 'vault-switch'] as const)(
  'retires delayed comparisons when %s',
  async (change) => {
    paths = ['a.md']
    let finish!: (value: { kind: 'text'; before: string; after: string }) => void
    api.compare.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish ??= resolve
        }),
    )
    const { store, view, show } = setup()
    await waitFor(() => expect(api.compare).toHaveBeenCalled())
    if (change === 'hidden') view.rerender(show(false))
    if (change === 'unfocused') view.rerender(show(true, false))
    if (change === 'locked')
      act(() =>
        store.set(documentRunsAtom, {
          'a.md': {
            kind: 'rewrite',
            status: 'working',
            agent: 'Pi',
            provider: 'pi',
            label: 'Edit',
            sessionId: 's',
            seenWorking: true,
          },
        }),
      )
    if (change === 'unsubscribed') act(() => store.set(subscriptionEpochAtom, 1))
    if (change === 'vault-switch')
      act(() => {
        store.set(activeRemoteAtom, 'team/other')
        store.set(activeRemoteAtom, 'team/repo')
      })
    await act(async () => finish({ kind: 'text', before: 'previous\n', after: 'captured a.md\n' }))
    expect(api.acknowledge).not.toHaveBeenCalled()
    expect(store.get(unreadAtom).has('a.md')).toBe(true)
  },
)

test('shows a proved snapshot without inventing a missing prior comparison', async () => {
  paths = ['a.md']
  api.read.mockImplementation(async () => ({ ...captured('a.md'), priorSeen: null }))
  setup()
  expect(await screen.findByText(/No prior seen revision is available/)).toBeVisible()
  expect(api.compare).toHaveBeenCalledWith({
    remote: 'team/repo',
    path: 'a.md',
    before: B,
    after: B,
  })
  await displayedText('a.md')
})

test('unavailable history remains unread and Retry obtains fresh proof', async () => {
  paths = ['a.md']
  api.compare.mockResolvedValueOnce({ kind: 'unavailable', reason: 'missing' })
  const { store, user } = setup()
  expect(await screen.findByText('Comparison unavailable')).toBeVisible()
  expect(store.get(unreadAtom).has('a.md')).toBe(true)
  expect(api.acknowledge).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await displayedText('a.md')
  await waitFor(() =>
    expect(api.acknowledge).toHaveBeenCalledWith({
      remote: 'team/repo',
      path: 'a.md',
      receipt: '2',
    }),
  )
})

test('acknowledgement failure Retry reacquires rather than replaying proof', async () => {
  paths = ['a.md']
  api.acknowledge.mockRejectedValueOnce(new Error('Receipt expired'))
  const { user } = setup()
  expect(await screen.findByText('Receipt expired')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await displayedText('a.md')
  await waitFor(() =>
    expect(api.acknowledge).toHaveBeenCalledWith({
      remote: 'team/repo',
      path: 'a.md',
      receipt: '2',
    }),
  )
})

test('a delayed acknowledgement failure survives navigation until explicit Retry', async () => {
  paths = ['a.md', 'b.md']
  let reject!: (error: Error) => void
  api.acknowledge.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail
      }),
  )
  const { user, store } = setup()
  await displayedText('a.md')
  await user.click(screen.getByRole('button', { name: 'Next file' }))
  await displayedText('b.md')
  await act(async () => reject(new Error('Delayed receipt failure')))
  await user.click(screen.getByRole('button', { name: 'Previous file' }))
  expect(await screen.findByText('Delayed receipt failure')).toBeVisible()
  expect(store.get(unreadAtom).has('a.md')).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await displayedText('a.md')
  await waitFor(() => expect(store.get(unreadAtom).has('a.md')).toBe(false))
})

test('a successful delayed acknowledgement refreshes unread while its file is hidden', async () => {
  paths = ['a.md']
  let finish!: () => void
  api.acknowledge.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => {
          paths = []
          resolve({ seen: B, previous: A })
        }
      }),
  )
  const { view, show, store } = setup()
  await displayedText('a.md')
  view.rerender(show(false))
  await act(async () => finish())
  await waitFor(() => expect(store.get(unreadAtom).size).toBe(0))
  view.rerender(show())
  await displayedText('a.md')
})

test('unavailable results survive focus and navigation until explicit Retry', async () => {
  paths = ['a.md', 'b.md']
  api.compare.mockResolvedValueOnce({ kind: 'unavailable', reason: 'missing' })
  const { view, show, user } = setup()
  expect(await screen.findByText('Comparison unavailable')).toBeVisible()
  view.rerender(show(true, false))
  view.rerender(show())
  expect(screen.getByText('Comparison unavailable')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Next file' }))
  await displayedText('b.md')
  await user.click(screen.getByRole('button', { name: 'Previous file' }))
  expect(screen.getByText('Comparison unavailable')).toBeVisible()
  expect(api.acknowledge).not.toHaveBeenCalledWith(expect.objectContaining({ path: 'a.md' }))
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await displayedText('a.md')
})
