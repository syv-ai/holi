import { act, render, screen, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'

const read = vi.fn()
const fingerprintForDisplay = vi.fn()
const acknowledgeDisplay = vi.fn()
vi.mock('@/lib/trpc', () => ({
  trpc: {
    files: { read: { query: (...args: unknown[]) => read(...args) } },
    subscriptions: {
      fingerprintForDisplay: { query: (...args: unknown[]) => fingerprintForDisplay(...args) },
      acknowledgeDisplay: { mutate: (...args: unknown[]) => acknowledgeDisplay(...args) },
    },
  },
}))

import { useBinaryFileDisplay } from '../use-binary-file-display'
import { activeRemoteAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'

function Harness({ visible = true, focused = visible, version = 'v1' }) {
  const display = useBinaryFileDisplay({
    remote: 'owner/repo',
    path: 'image.png',
    visible,
    focused,
    version,
  })
  return (
    <div>
      <output>{display.source ? [...display.source.bytes].join(',') : ''}</output>
      <output>{display.error}</output>
      {display.source ? (
        <button onClick={() => display.presented(display.source!.generation)}>present</button>
      ) : null}
      {display.source ? (
        <button onClick={() => display.failed(display.source!.generation, 'bad image')}>
          fail
        </button>
      ) : null}
      <button onClick={display.retry}>retry</button>
    </div>
  )
}

function setup() {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  store.set(sessionAtom, { login: 'person' })
  const draw = (props = {}) => (
    <Provider store={store}>
      <Harness {...props} />
    </Provider>
  )
  return { store, draw }
}

beforeEach(() => {
  read.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]))
  fingerprintForDisplay.mockReset().mockResolvedValue({ fingerprint: 'unused', receipt: 'receipt' })
  acknowledgeDisplay.mockReset().mockResolvedValue({})
  vi.stubGlobal('crypto', {
    subtle: {
      digest: vi.fn(async (_algorithm, bytes) => {
        const values = [...new Uint8Array(bytes)]
        return new Uint8Array(values).buffer
      }),
    },
  })
})

test('loads bytes, shows decode errors, retries and only acknowledges an exact proof match', async () => {
  fingerprintForDisplay.mockResolvedValueOnce({ fingerprint: '010203', receipt: 'match' })
  const { draw } = setup()
  const view = render(draw())
  await waitFor(() => expect(screen.getByText('1,2,3')).toBeInTheDocument())
  await act(async () => screen.getByText('present').click())
  expect(acknowledgeDisplay).toHaveBeenCalledWith({
    remote: 'owner/repo',
    path: 'image.png',
    receipt: 'match',
  })
  await act(async () => screen.getByText('fail').click())
  expect(screen.getByText('bad image')).toBeInTheDocument()
  read.mockResolvedValueOnce(new Uint8Array([4]))
  await act(async () => screen.getByText('retry').click())
  await waitFor(() => expect(screen.getByText('4')).toBeInTheDocument())
})

test.each([
  ['mismatch', { fingerprint: 'wrong', receipt: 'no' }],
  ['missing proof', null],
])('does not acknowledge %s', async (_label, proof) => {
  fingerprintForDisplay.mockResolvedValueOnce(proof)
  const { draw } = setup()
  render(draw())
  await waitFor(() => expect(screen.getByText('1,2,3')).toBeInTheDocument())
  await act(async () => screen.getByText('present').click())
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})

test('hidden callbacks and obsolete source generations cannot acknowledge', async () => {
  const { draw } = setup()
  const view = render(draw())
  await waitFor(() => expect(screen.getByText('1,2,3')).toBeInTheDocument())
  const old = screen.getByText('present')
  view.rerender(draw({ visible: false }))
  await act(async () => old.click())
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})
