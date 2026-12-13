import { act, render, screen, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'

const readForDisplay = vi.fn()
const fingerprintForDisplay = vi.fn()
const acknowledgeDisplay = vi.fn()
const setSubscription = vi.fn()
vi.mock('@/lib/trpc', () => ({
  trpc: {
    subscriptions: {
      readForDisplay: { query: (...args: unknown[]) => readForDisplay(...args) },
      fingerprintForDisplay: { query: (...args: unknown[]) => fingerprintForDisplay(...args) },
      acknowledgeDisplay: { mutate: (...args: unknown[]) => acknowledgeDisplay(...args) },
      set: { mutate: (...args: unknown[]) => setSubscription(...args) },
    },
  },
}))

import { useDisplayedRevision } from '../use-displayed-revision'
import { activeRemoteAtom, historyEpochsAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { setSubscriptionAtom } from '@/state/subscriptions'

function deferred() {
  let resolve!: (value: { text: string; receipt: string | null }) => void
  const promise = new Promise<{ text: string; receipt: string | null }>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function harness() {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  store.set(sessionAtom, { login: 'person' })
  function Editor({
    shown = true,
    text = 'installed',
    version = 0,
    path = 'note.md',
    representation = 'text' as 'text' | 'fingerprint',
    fingerprint = null,
  }) {
    useDisplayedRevision({
      remote: 'owner/repo',
      path,
      displayed: shown,
      version,
      representation,
      matches: (captured) => text === captured || fingerprint === captured,
    })
    return shown ? <article>{text}</article> : null
  }
  const draw = (props = {}) => (
    <Provider store={store}>
      <Editor {...props} />
    </Provider>
  )
  return { store, draw }
}
beforeEach(() => {
  readForDisplay.mockReset().mockResolvedValue({ text: 'installed', receipt: 'current' })
  fingerprintForDisplay
    .mockReset()
    .mockResolvedValue({ fingerprint: 'sha256:page', receipt: 'current' })
  acknowledgeDisplay.mockReset().mockResolvedValue({})
  setSubscription.mockReset().mockResolvedValue({})
})

test('a rendered fingerprint can acknowledge the displayed representation', async () => {
  const { draw } = harness()
  render(draw({ representation: 'fingerprint', fingerprint: 'sha256:page' }))
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith({
      remote: 'owner/repo',
      path: 'note.md',
      receipt: 'current',
    }),
  )
})

test('a newer committed fingerprint cannot be acknowledged by an older displayed publication', async () => {
  fingerprintForDisplay.mockResolvedValue({ fingerprint: 'sha256:newer', receipt: 'newer' })
  const { draw } = harness()
  render(draw({ representation: 'fingerprint', fingerprint: 'sha256:page' }))
  await act(async () => {})
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('only captured content actually installed in the visible editor is acknowledged', async () => {
  const { draw } = harness()
  const view = render(draw({ text: 'local edit' }))
  expect(screen.getByRole('article')).toHaveTextContent('local edit')
  await act(async () => {})
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  view.rerender(draw({ version: 1 }))
  await waitFor(() =>
    expect(acknowledgeDisplay).toHaveBeenCalledWith({
      remote: 'owner/repo',
      path: 'note.md',
      receipt: 'current',
    }),
  )
})

test('a hidden visit cannot acknowledge its delayed receipt after returning', async () => {
  const old = deferred()
  const fresh = deferred()
  readForDisplay.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  const { draw } = harness()
  const view = render(draw())
  view.rerender(draw({ shown: false }))
  expect(screen.queryByRole('article')).not.toBeInTheDocument()
  view.rerender(draw())
  await act(async () => {
    old.resolve({ text: 'installed', receipt: 'departed' })
  })
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  await act(async () => {
    fresh.resolve({ text: 'installed', receipt: 'returned' })
  })
  expect(acknowledgeDisplay).toHaveBeenCalledWith(expect.objectContaining({ receipt: 'returned' }))
})

test.each(['version', 'path', 'vault', 'account', 'history', 'subscription'])(
  'a pending receipt expires across a %s transition',
  async (transition) => {
    const old = deferred()
    readForDisplay.mockReturnValueOnce(old.promise)
    const { store, draw } = harness()
    const view = render(draw())
    await act(async () => {
      if (transition === 'version') view.rerender(draw({ version: 1 }))
      if (transition === 'path') {
        view.rerender(draw({ path: 'other.md' }))
      }
      if (transition === 'vault') {
        store.set(activeRemoteAtom, 'other/repo')
        store.set(activeRemoteAtom, 'owner/repo')
      }
      if (transition === 'account') store.set(sessionAtom, { login: 'other' })
      if (transition === 'history') store.set(historyEpochsAtom, { all: 1, byPath: {} })
      if (transition === 'subscription')
        await store.set(setSubscriptionAtom, {
          remote: 'owner/repo',
          path: '',
          enabled: true,
        })
    })
    await act(async () => {
      old.resolve({ text: 'installed', receipt: 'stale' })
    })
    expect(acknowledgeDisplay.mock.calls.every(([input]) => input.receipt !== 'stale')).toBe(true)
    await waitFor(() =>
      expect(acknowledgeDisplay).toHaveBeenCalledWith(
        expect.objectContaining({ receipt: 'current' }),
      ),
    )
  },
)

test.each(['note.local.md', '.env', '.holi/memory/fact.md', 'node_modules/readme.md'])(
  'protected content %s never requests display proof',
  async (path) => {
    const { draw } = harness()
    render(draw({ path }))
    expect(screen.getByRole('article')).toBeVisible()
    await act(async () => {})
    expect(readForDisplay).not.toHaveBeenCalled()
  },
)

test('uncommitted content and proof failures leave editing available without seen effects', async () => {
  readForDisplay
    .mockResolvedValueOnce({ text: 'installed', receipt: null })
    .mockRejectedValueOnce(new Error('unavailable'))
  const { draw } = harness()
  const view = render(draw())
  await act(async () => {})
  view.rerender(draw({ version: 1 }))
  await act(async () => {})
  expect(screen.getByRole('article')).toHaveTextContent('installed')
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})
