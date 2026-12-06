import { act } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { activeRemoteAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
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

const snapshots = new Set<(event: { remote: string; snapshot: unknown }) => void>()
const commits = new Set<(event: { remote: string; paths: string[] | null }) => void>()
const priorWindow = (globalThis as { window?: unknown }).window
;(globalThis as { window?: unknown }).window = {
  holi: {
    vault: {
      onSnapshot: (listener: (event: { remote: string; snapshot: unknown }) => void) => {
        snapshots.add(listener)
        return () => snapshots.delete(listener)
      },
      onCommitted: (listener: (event: { remote: string; paths: string[] | null }) => void) => {
        commits.add(listener)
        return () => commits.delete(listener)
      },
    },
  },
}

const unreadResponse = (paths: string[]) => ({
  paths,
  receipt: 'unread-receipt',
  histories: paths.map((path) => ({ path, complete: true, history: '' })),
})
const captured = (path: string, receipt: string, revision = `${path}-revision`) => ({
  path,
  receipt,
  revision,
  priorSeen: `${path}-prior`,
  text: `captured ${path}`,
})

function setup(
  paths = ['z.md', 'a.md'],
  unreadResult?: Promise<ReturnType<typeof unreadResponse>>,
) {
  const store = createStore()
  store.set(activeRemoteAtom, 'team/repo')
  store.set(sessionAtom, { login: 'ada', name: 'Ada', avatarUrl: '' })
  api.unread.mockReturnValue(unreadResult ?? Promise.resolve(unreadResponse(paths)))
  const stop = subscribeToUnread(store)
  const view = render(
    <Provider store={store}>
      <CatchUpView visible focused />
    </Provider>,
  )
  return { store, stop, view }
}

afterAll(() => {
  if (priorWindow === undefined) delete (globalThis as { window?: unknown }).window
  else (globalThis as { window?: unknown }).window = priorWindow
})

afterEach(() => {
  snapshots.clear()
  commits.clear()
  api.unread.mockReset()
  api.read.mockReset()
  api.compare.mockReset()
  api.acknowledge.mockReset()
})

test('loads the sorted unread queue and compares only the captured display receipt', async () => {
  api.read.mockImplementation(({ path }: { path: string }) =>
    Promise.resolve(captured(path, `receipt-${path}`)),
  )
  api.compare.mockImplementation(({ path, before, after }) =>
    Promise.resolve({
      kind: 'ready',
      before: `previous ${path}`,
      after: `captured ${path}`,
      beforeRevision: before,
      afterRevision: after,
    }),
  )
  api.acknowledge.mockResolvedValue(true)
  const { store, stop } = setup()

  expect(await screen.findByText('a.md')).toBeTruthy()
  expect(screen.getByText('1 of 2 files · 2 unread')).toBeTruthy()
  expect(api.read).toHaveBeenCalledWith({ remote: 'team/repo', path: 'a.md' })
  expect(api.compare).toHaveBeenCalledWith({
    remote: 'team/repo',
    path: 'a.md',
    before: 'a.md-prior',
    after: 'a.md-revision',
  })
  await waitFor(() =>
    expect(api.acknowledge).toHaveBeenCalledWith({
      remote: 'team/repo',
      path: 'a.md',
      receipt: 'receipt-a.md',
    }),
  )
  await waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['z.md']))
  expect(screen.getByText('1 of 2 files · 1 unread')).toBeTruthy()

  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Next file' }))
  expect(await screen.findByText('z.md')).toBeTruthy()
  expect(screen.getByText('2 of 2 files · 1 unread')).toBeTruthy()
  stop()
})

test('keeps the displayed comparison frozen across arrivals and revisits', async () => {
  api.read.mockImplementation(({ path }: { path: string }) =>
    Promise.resolve(captured(path, `receipt-${path}`)),
  )
  api.compare.mockImplementation(({ path }) =>
    Promise.resolve({ kind: 'ready', before: 'before', after: `captured ${path}` }),
  )
  api.acknowledge.mockResolvedValue(true)
  const { store, stop } = setup(['a.md', 'b.md'])
  expect(await screen.findByText('captured a.md')).toBeTruthy()
  await waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['b.md']))
  api.unread.mockResolvedValue(unreadResponse(['b.md', 'a.md']))
  await act(async () =>
    snapshots.forEach((listener) => listener({ remote: 'team/repo', snapshot: {} })),
  )
  await waitFor(() => expect([...store.get(unreadAtom)]).toEqual(['a.md', 'b.md']))
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Next file' }))
  await user.click(screen.getByRole('button', { name: 'Previous file' }))
  expect(screen.getByText('captured a.md')).toBeTruthy()
  expect(api.read.mock.calls.filter(([input]) => input.path === 'a.md')).toHaveLength(1)
  stop()
})

test('shows loading before the unread result and an empty state for an empty queue', async () => {
  let resolve!: (value: ReturnType<typeof unreadResponse>) => void
  const request = new Promise<ReturnType<typeof unreadResponse>>((done) => (resolve = done))
  const { stop } = setup([], request)
  expect(screen.getByRole('status', { name: 'Loading changes' })).toBeTruthy()
  await act(async () => resolve(unreadResponse([])))
  expect(await screen.findByText('No changes to review')).toBeTruthy()
  stop()
})

test('does not acknowledge a comparison that finishes after the view is hidden', async () => {
  let finish!: (value: { kind: 'ready'; before: string; after: string }) => void
  api.read.mockResolvedValue(captured('a.md', 'receipt'))
  api.compare.mockReturnValue(new Promise((resolve) => (finish = resolve)))
  api.acknowledge.mockResolvedValue(true)
  const { store, stop, view } = setup(['a.md'])
  await waitFor(() => expect(api.compare).toHaveBeenCalled())
  view.rerender(
    <Provider store={store}>
      <CatchUpView visible={false} focused />
    </Provider>,
  )
  await act(async () => finish({ kind: 'ready', before: 'before', after: 'captured a.md' }))
  expect(api.acknowledge).not.toHaveBeenCalled()
  expect([...store.get(unreadAtom)]).toEqual(['a.md'])
  stop()
})

test('renders the captured snapshot without comparison when there is no prior seen revision', async () => {
  api.read.mockResolvedValue({ ...captured('a.md', 'receipt'), priorSeen: null })
  api.compare.mockResolvedValue({ kind: 'ready', before: '', after: 'captured a.md' })
  api.acknowledge.mockResolvedValue(true)
  const { stop } = setup(['a.md'])
  expect(await screen.findByText(/No prior seen revision is available/)).toBeTruthy()
  expect(api.compare).not.toHaveBeenCalled()
  stop()
})

test('leaves unavailable history unread and Retry obtains a fresh display proof', async () => {
  api.read.mockResolvedValue(captured('a.md', 'first-receipt'))
  api.compare
    .mockResolvedValueOnce({ kind: 'unavailable', reason: 'missing' })
    .mockResolvedValue({ kind: 'ready', before: 'before', after: 'captured a.md' })
  api.acknowledge.mockResolvedValue(true)
  const { store, stop } = setup(['a.md'])
  expect(await screen.findByText('Comparison unavailable')).toBeTruthy()
  expect([...store.get(unreadAtom)]).toEqual(['a.md'])
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('captured a.md')).toBeTruthy()
  expect(api.read).toHaveBeenCalledTimes(2)
  expect(api.acknowledge).toHaveBeenCalledWith({
    remote: 'team/repo',
    path: 'a.md',
    receipt: 'first-receipt',
  })
  stop()
})

test('retries a rejected acknowledgement with a newly captured receipt', async () => {
  api.read
    .mockResolvedValueOnce(captured('a.md', 'first'))
    .mockResolvedValueOnce(captured('a.md', 'second'))
  api.compare.mockResolvedValue({ kind: 'ready', before: 'before', after: 'captured a.md' })
  api.acknowledge.mockRejectedValueOnce(new Error('ack failed')).mockResolvedValue(true)
  const { stop } = setup(['a.md'])
  expect(await screen.findByText('ack failed')).toBeTruthy()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(api.acknowledge).toHaveBeenCalledTimes(2))
  expect(api.acknowledge).toHaveBeenNthCalledWith(2, {
    remote: 'team/repo',
    path: 'a.md',
    receipt: 'second',
  })
  stop()
})
