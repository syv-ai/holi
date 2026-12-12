import { createHash, webcrypto } from 'node:crypto'
import { act, renderHook, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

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
import { activeRemoteAtom, historyEpochsAtom } from '@/state/vaults'
import { documentRunsAtom, type AgentRun } from '@/state/document-runs'
import { subscriptionEpochAtom } from '@/state/subscriptions'
import { sessionAtom } from '@/state/session'

const bytes = new Uint8Array([0, 255, 195, 40])
const proof = { fingerprint: createHash('sha256').update(bytes).digest('hex'), receipt: 'captured' }
const run: AgentRun = {
  kind: 'write',
  label: 'Editing',
  agent: 'Pi',
  provider: 'pi',
  sessionId: 'session',
  status: 'working',
  seenWorking: true,
}
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function setup() {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/repo')
  store.set(sessionAtom, { login: 'person' })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  )
  const view = renderHook(
    (props: { visible: boolean; focused: boolean; version: string }) =>
      useBinaryFileDisplay({
        remote: 'owner/repo',
        path: 'image.png',
        ...props,
      }),
    { wrapper, initialProps: { visible: true, focused: true, version: 'v1' } },
  )
  return { store, ...view }
}
async function loaded(view: ReturnType<typeof setup>) {
  await waitFor(() => expect(view.result.current.source?.bytes).toEqual(bytes))
  return { ...view.result.current, source: view.result.current.source! }
}
beforeEach(() => {
  read.mockReset().mockResolvedValue(bytes)
  fingerprintForDisplay.mockReset().mockResolvedValue(proof)
  acknowledgeDisplay.mockReset().mockResolvedValue({})
  vi.stubGlobal('crypto', webcrypto)
})
afterEach(() => vi.unstubAllGlobals())

test('only successful presentation of byte-matched source acknowledges once', async () => {
  const view = setup()
  const display = await loaded(view)
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  await act(async () => {
    display.presented(display.source.generation)
    display.presented(display.source.generation)
  })
  expect(acknowledgeDisplay).toHaveBeenCalledExactlyOnceWith({
    remote: 'owner/repo',
    path: 'image.png',
    receipt: 'captured',
  })
})
test('fingerprints only the supplied byte view, not its surrounding buffer', async () => {
  const buffer = new Uint8Array([19, ...bytes, 24])
  read.mockResolvedValue(new Uint8Array(buffer.buffer, 1, bytes.length))
  const display = await loaded(setup())
  await act(async () => display.presented(display.source.generation))
  expect(acknowledgeDisplay).toHaveBeenCalledOnce()
})
test.each(['mismatch', 'missing', 'failure', 'uncommitted'])(
  'viewing remains available without %s proof',
  async (kind) => {
    if (kind === 'mismatch')
      fingerprintForDisplay.mockResolvedValue({ ...proof, fingerprint: 'different' })
    if (kind === 'missing') fingerprintForDisplay.mockResolvedValue(null)
    if (kind === 'failure') fingerprintForDisplay.mockRejectedValue(new Error('Unavailable'))
    if (kind === 'uncommitted') fingerprintForDisplay.mockResolvedValue({ ...proof, receipt: null })
    const display = await loaded(setup())
    await act(async () => display.presented(display.source.generation))
    expect(acknowledgeDisplay).not.toHaveBeenCalled()
  },
)
test.each(['bytes', 'proof'])('either completion order waits for matching %s', async (kind) => {
  const deferred = pending<typeof bytes | typeof proof>()
  if (kind === 'bytes') read.mockReturnValueOnce(deferred.promise)
  else fingerprintForDisplay.mockReturnValueOnce(deferred.promise)
  const view = setup()
  expect(view.result.current.source).toBeNull()
  await act(async () => deferred.resolve(kind === 'bytes' ? bytes : proof))
  const display = await loaded(view)
  await act(async () => display.presented(display.source.generation))
  expect(acknowledgeDisplay).toHaveBeenCalledOnce()
})
test.each(['hidden', 'unfocused', 'locked'])(
  'retiring a %s presentation preserves its source but rejects delayed success',
  async (transition) => {
    const view = setup()
    const old = await loaded(view)
    await act(async () => {
      if (transition === 'locked') view.store.set(documentRunsAtom, { 'image.png': run })
      else view.rerender({ visible: transition !== 'hidden', focused: false, version: 'v1' })
    })
    await act(async () => old.presented(old.source.generation))
    expect(acknowledgeDisplay).not.toHaveBeenCalled()
    await act(async () => {
      view.store.set(documentRunsAtom, {})
      view.rerender({ visible: true, focused: true, version: 'v1' })
    })
    expect(view.result.current.source).toBe(old.source)
    await act(async () => old.presented(old.source.generation))
    expect(acknowledgeDisplay).not.toHaveBeenCalled()
    await act(async () => view.result.current.presented(old.source.generation))
    expect(acknowledgeDisplay).toHaveBeenCalledOnce()
  },
)
test('an agent lock and unlock in one update still retire delayed callbacks', async () => {
  const view = setup()
  const old = await loaded(view)
  await act(async () => {
    view.store.set(documentRunsAtom, { 'image.png': run })
    view.store.set(documentRunsAtom, {})
    old.presented(old.source.generation)
  })
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
})
test.each(['vault', 'account', 'subscription', 'version'])(
  'a departed %s source cannot acknowledge after replacement',
  async (transition) => {
    const view = setup()
    const old = await loaded(view)
    await act(async () => {
      if (transition === 'vault') {
        view.store.set(activeRemoteAtom, 'other/repo')
        view.store.set(activeRemoteAtom, 'owner/repo')
      }
      if (transition === 'account') view.store.set(sessionAtom, { login: 'other' })
      if (transition === 'subscription') view.store.set(subscriptionEpochAtom, (value) => value + 1)
      if (transition === 'version') view.rerender({ visible: true, focused: true, version: 'v2' })
    })
    await act(async () => old.presented(old.source.generation))
    expect(acknowledgeDisplay).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(view.result.current.source?.generation).not.toBe(old.source.generation),
    )
  },
)
test('a later history arrival cannot attach newer proof to an installed older source', async () => {
  const view = setup()
  const old = await loaded(view)
  fingerprintForDisplay.mockResolvedValue({ ...proof, receipt: 'newer' })
  await act(async () => view.store.set(historyEpochsAtom, { all: 1, byPath: {} }))
  await act(async () => old.presented(old.source.generation))
  expect(acknowledgeDisplay).toHaveBeenCalledExactlyOnceWith({
    remote: 'owner/repo',
    path: 'image.png',
    receipt: 'captured',
  })
})
test('failed rendering leaves unread and Retry obtains a fresh source', async () => {
  const view = setup()
  const old = await loaded(view)
  await act(async () => old.failed(old.source.generation, 'Cannot render'))
  expect(view.result.current.error).toBe('Cannot render')
  await act(async () => old.presented(old.source.generation))
  expect(acknowledgeDisplay).not.toHaveBeenCalled()
  await act(async () => view.result.current.retry())
  const fresh = await loaded(view)
  expect(fresh.source.generation).not.toBe(old.source.generation)
  await act(async () => fresh.presented(fresh.source.generation))
  expect(acknowledgeDisplay).toHaveBeenCalledOnce()
})
