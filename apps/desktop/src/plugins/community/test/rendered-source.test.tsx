import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test/render'
import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  activeRemoteAtom,
  sessionAtom,
  documentRunsAtom,
  documentUpgradesAtom,
  historyEpochsAtom,
  subscriptionEpochAtom,
} from '@/plugin-api'
import { PluginFrame } from '../renderer/plugin-frame'
import { rowsAtom, type PluginRow } from '../renderer/state'
import { createRenderSourceReporter } from '../shared/render-source.js'

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  open: vi.fn(),
  capture: vi.fn(),
  acknowledge: vi.fn(),
  send: vi.fn(),
}))
vi.mock('../renderer/community-cap', async (actual) => ({
  ...(await actual<typeof import('../renderer/community-cap')>()),
  communityCap: {
    acquire: mocks.acquire,
    sidebarAcquire: mocks.acquire,
    release: mocks.release,
    renderDisplay: mocks.open,
  },
}))
vi.mock('@/plugin-api', async (actual) => ({
  ...(await actual<typeof import('@/plugin-api')>()),
  trpc: {
    subscriptions: {
      fingerprintForDisplay: { query: mocks.capture },
      acknowledgeDisplay: { mutate: mocks.acknowledge },
    },
  },
}))
const fingerprint = 'a'.repeat(64)
const remote = 'test/vault'
const row: PluginRow = {
  id: 'sample',
  name: 'Sample',
  description: '',
  opens: [],
  folder: { suffix: '.deck', entry: 'slides.md' },
  sidebar: { label: 'Sample', icon: 'plug', serve: ['node', 'server', '{port}'] },
  status: 'ready',
  on: true,
  running: true,
  pin: null,
  install: { kind: 'dev', folder: '/plugin', version: '1' },
  setup: null,
  serve: null,
  apps: [],
  bin: [],
  cli: null,
  commandsNote: null,
  check: null,
}
const pending = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}
beforeEach(() => {
  mocks.acquire.mockResolvedValue({ id: 'sample', lease: 'exact-lease', port: 4810 })
  mocks.release.mockResolvedValue(undefined)
  mocks.open.mockResolvedValue({ path: 'talk.deck/slides.md', ownerToken: 'private-owner' })
  mocks.capture.mockResolvedValue({ fingerprint, receipt: 'private-receipt', revision: 'commit' })
  mocks.acknowledge.mockResolvedValue({ seen: 'commit' })
  Object.defineProperty(window, 'holi', {
    configurable: true,
    value: { plugin: { send: mocks.send } },
  })
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
    new DOMRect(0, 0, 400, 300),
  ] as unknown as DOMRectList)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

async function fixture(sidebar = false, initialVisible = true) {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  store.set(sessionAtom, { login: 'test', name: 'Test', avatarUrl: '' })
  store.set(rowsAtom, { remote, rows: [row] })
  const tree = (visible = initialVisible, path = 'talk.deck') => (
    <Provider store={store}>
      <PluginFrame {...(sidebar ? { sidebarId: 'sample' } : { path })} visible={visible} />
    </Provider>
  )
  const view = render(tree())
  const frame = (await screen.findByLabelText(
    `Sample: ${sidebar ? 'sidebar' : 'talk.deck'}`,
  )) as HTMLIFrameElement
  const messages: any[] = []
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((message) => {
    messages.push(message)
  })
  fireEvent.load(frame)
  const handshake = () =>
    messages.filter((message) => message.type === 'holi:render-source:handshake').at(-1)
  if (!sidebar && initialVisible) await waitFor(() => expect(handshake()).toBeDefined())
  const report = (
    changes: Record<string, unknown> = {},
    origin = new URL(frame.src).origin,
    source: MessageEventSource | null = frame.contentWindow,
  ) => {
    const data = {
      ...handshake(),
      type: 'holi:render-source:report',
      status: 'installed',
      renderGeneration: 1,
      fingerprint,
      ...changes,
    }
    act(() => window.dispatchEvent(new MessageEvent('message', { source, origin, data })))
  }
  return { store, view, tree, frame, messages, report }
}

test('only an installed source matching captured entry bytes acknowledges; load and missing producer do not', async () => {
  const h = await fixture()
  expect(mocks.acknowledge).not.toHaveBeenCalled()
  h.report()
  await waitFor(() =>
    expect(mocks.acknowledge).toHaveBeenCalledWith({
      remote,
      path: 'talk.deck/slides.md',
      receipt: 'private-receipt',
    }),
  )
  expect(h.messages.every((message) => !JSON.stringify(message).includes('private-'))).toBe(true)
})

test.each(['sidebar', 'hidden'])('%s frames never capture or acknowledge', async (kind) => {
  const h = await fixture(kind === 'sidebar', kind !== 'hidden')
  h.report()
  await act(async () => {})
  expect(mocks.capture).not.toHaveBeenCalled()
  expect(mocks.acknowledge).not.toHaveBeenCalled()
})

test.each(['sender', 'origin', 'nonce', 'frame', 'generation', 'fingerprint', 'malformed'])(
  'rejects a wrong %s report',
  async (kind) => {
    const h = await fixture()
    const changes =
      kind === 'nonce'
        ? { nonce: 'wrong' }
        : kind === 'frame'
          ? { frameGeneration: 999 }
          : kind === 'generation'
            ? { renderGeneration: 0 }
            : kind === 'fingerprint'
              ? { fingerprint: 'b'.repeat(64) }
              : kind === 'malformed'
                ? { fingerprint: 'NOT-A-HASH' }
                : {}
    h.report(
      changes,
      kind === 'origin' ? 'http://localhost:9999' : undefined,
      kind === 'sender' ? window : h.frame.contentWindow,
    )
    await act(async () => {})
    expect(mocks.acknowledge).not.toHaveBeenCalled()
  },
)

test.each(['pending', 'failed', 'conflict', 'regress', 'malformed'])(
  '%s retires evidence while capture is delayed',
  async (kind) => {
    const captured = pending<{ fingerprint: string; receipt: string; revision: string }>()
    mocks.capture.mockReturnValue(captured.promise)
    const h = await fixture()
    h.report({ renderGeneration: 2 })
    await waitFor(() => expect(mocks.capture).toHaveBeenCalled())
    h.report(
      kind === 'pending' || kind === 'failed'
        ? { renderGeneration: 3, status: kind, fingerprint: undefined }
        : kind === 'conflict'
          ? { renderGeneration: 2, fingerprint: 'b'.repeat(64) }
          : kind === 'regress'
            ? {}
            : { renderGeneration: 2, fingerprint: 'bad' },
    )
    await act(async () => captured.resolve({ fingerprint, receipt: 'retired', revision: 'commit' }))
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    expect(mocks.send).toHaveBeenCalledWith(
      'community',
      expect.objectContaining({
        name: 'render-display',
        payload: expect.objectContaining({ active: false }),
      }),
    )
  },
)

test.each(['hidden', 'inert', 'lock', 'upgrade', 'target', 'frame', 'remote', 'account', 'a-b-a'])(
  '%s changes refuse a delayed admission',
  async (kind) => {
    const opening = pending<{ path: string; ownerToken: string }>()
    mocks.open.mockReturnValue(opening.promise)
    const h = await fixture()
    h.report()
    await waitFor(() => expect(mocks.open).toHaveBeenCalled())
    act(() => {
      if (kind === 'hidden') h.view.rerender(h.tree(false))
      if (kind === 'inert') h.frame.parentElement!.setAttribute('inert', '')
      if (kind === 'lock')
        h.store.set(documentRunsAtom, {
          'talk.deck/slides.md': {
            kind: 'write',
            label: 'Write',
            agent: 'test',
            provider: 'claude',
            sessionId: 'run',
            status: 'working',
            seenWorking: true,
          },
        })
      if (kind === 'upgrade') h.store.set(documentUpgradesAtom, new Set(['talk.deck/slides.md']))
      if (kind === 'target') h.view.rerender(h.tree(true, 'other.deck'))
      if (kind === 'frame') fireEvent.load(h.frame)
      if (kind === 'error') fireEvent.error(h.frame)
      if (kind === 'remote' || kind === 'a-b-a') h.store.set(activeRemoteAtom, 'other/vault')
      if (kind === 'account') h.store.set(sessionAtom, null)
      if (kind === 'a-b-a') {
        h.store.set(activeRemoteAtom, remote)
      }
    })
    await act(async () => opening.resolve({ path: 'talk.deck/slides.md', ownerToken: 'retired' }))
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.acknowledge).not.toHaveBeenCalled()
  },
)

test('the producer reporter authenticates its parent and replays latest state on a new handshake', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'parent')!
  const parent = { postMessage: vi.fn() }
  Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  const reporter = createRenderSourceReporter()
  try {
    reporter.pending(1)
    reporter.installed({ renderGeneration: 1, fingerprint })
    const handshake = (nonce: string, origin: string, source: MessageEventSource | null) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source,
          origin,
          data: { type: 'holi:render-source:handshake', version: 1, nonce, frameGeneration: 2 },
        }),
      )
    parent.postMessage.mockClear()
    handshake('wrong', 'https://parent.invalid', window)
    expect(parent.postMessage).not.toHaveBeenCalled()
    handshake('one', 'https://parent.invalid', parent as unknown as Window)
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ nonce: 'one', status: 'installed', fingerprint }),
      'https://parent.invalid',
    )
    reporter.failed(1)
    handshake('two', 'null', parent as unknown as Window)
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ nonce: 'two', status: 'failed' }),
      '*',
    )
    reporter.installed({ renderGeneration: 2, fingerprint })
    window.dispatchEvent(new Event('pagehide'))
    expect(parent.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ renderGeneration: 2, status: 'failed' }),
      '*',
    )
    parent.postMessage.mockClear()
    handshake('three', 'null', parent as unknown as Window)
    expect(parent.postMessage).not.toHaveBeenCalled()
  } finally {
    reporter.dispose()
    Object.defineProperty(window, 'parent', original)
  }
})

test.each(['ancestor-modal', 'own-hidden', 'own-style', 'inert', 'document', 'lock', 'retained'])(
  'a source hidden by %s can install again only with fresh evidence after restoration',
  async (kind) => {
    const captured = pending<{ fingerprint: string; receipt: string; revision: string }>()
    mocks.capture.mockReturnValueOnce(captured.promise)
    const h = await fixture()
    h.report()
    await waitFor(() => expect(mocks.capture).toHaveBeenCalled())
    const old = h.messages
      .filter((message) => message.type === 'holi:render-source:handshake')
      .at(-1)
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    const change = (hidden: boolean) => {
      if (kind === 'ancestor-modal') {
        if (hidden) h.frame.parentElement!.setAttribute('aria-hidden', 'true')
        else h.frame.parentElement!.removeAttribute('aria-hidden')
      }
      if (kind === 'own-hidden') h.frame.hidden = hidden
      if (kind === 'own-style') h.frame.style.display = hidden ? 'none' : ''
      if (kind === 'inert') h.frame.toggleAttribute('inert', hidden)
      if (kind === 'document') {
        visibility.mockReturnValue(hidden ? 'hidden' : 'visible')
        document.dispatchEvent(new Event('visibilitychange'))
      }
      if (kind === 'retained') h.view.rerender(h.tree(!hidden))
      if (kind === 'lock')
        h.store.set(documentUpgradesAtom, new Set(hidden ? ['talk.deck/slides.md'] : []))
    }
    await act(async () => change(true))
    await act(async () =>
      captured.resolve({ fingerprint, receipt: 'stale-hidden', revision: 'commit' }),
    )
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    await act(async () => change(false))
    h.report({ nonce: old.nonce, frameGeneration: old.frameGeneration })
    await act(async () => {})
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    h.report()
    await waitFor(() =>
      expect(mocks.acknowledge).toHaveBeenCalledWith({
        remote,
        path: 'talk.deck/slides.md',
        receipt: 'private-receipt',
      }),
    )
  },
)

test.each(['history', 'subscription'])(
  '%s availability requires fresh producer evidence before retrying an uncommitted installation',
  async (kind) => {
    mocks.capture.mockResolvedValueOnce({ fingerprint, receipt: null, revision: null })
    const h = await fixture()
    h.report()
    await act(async () => {})
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    h.report()
    act(() => h.store.set(historyEpochsAtom, { all: 0, byPath: { 'unrelated.md': 1 } }))
    await act(async () => {})
    expect(mocks.capture).toHaveBeenCalledTimes(1)
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    const old = h.messages
      .filter((message) => message.type === 'holi:render-source:handshake')
      .at(-1)
    act(() => {
      if (kind === 'history') h.store.set(historyEpochsAtom, { all: 1, byPath: {} })
      else h.store.set(subscriptionEpochAtom, 1)
    })
    h.report({ nonce: old.nonce, frameGeneration: old.frameGeneration })
    await act(async () => {})
    expect(mocks.acknowledge).not.toHaveBeenCalled()
    h.report()
    await waitFor(() =>
      expect(mocks.acknowledge).toHaveBeenCalledWith({
        remote,
        path: 'talk.deck/slides.md',
        receipt: 'private-receipt',
      }),
    )
    await act(async () => {})
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1)
  },
)

test('history advancing during capture rejects its receipt and requires a newly correlated installation', async () => {
  const captured = pending<{ fingerprint: string; receipt: string; revision: string }>()
  mocks.capture.mockReturnValueOnce(captured.promise)
  const h = await fixture()
  h.report()
  await waitFor(() => expect(mocks.capture).toHaveBeenCalled())
  act(() => h.store.set(historyEpochsAtom, { all: 1, byPath: {} }))
  await act(async () =>
    captured.resolve({ fingerprint, receipt: 'superseded-history', revision: 'older' }),
  )
  expect(mocks.acknowledge).not.toHaveBeenCalled()
  h.report()
  await waitFor(() =>
    expect(mocks.acknowledge).toHaveBeenCalledWith({
      remote,
      path: 'talk.deck/slides.md',
      receipt: 'private-receipt',
    }),
  )
})

test.each(['hidden', 'failed', 'replaced'])(
  'history retry cannot acknowledge a %s producer',
  async (kind) => {
    mocks.capture.mockResolvedValueOnce({ fingerprint, receipt: null, revision: null })
    const h = await fixture()
    h.report()
    await act(async () => {})
    const old = h.messages
      .filter((message) => message.type === 'holi:render-source:handshake')
      .at(-1)
    if (kind === 'hidden') await act(async () => h.frame.setAttribute('aria-hidden', 'true'))
    if (kind === 'replaced') act(() => fireEvent.load(h.frame))
    if (kind === 'failed') h.report({ status: 'failed', fingerprint: undefined })
    act(() => h.store.set(historyEpochsAtom, { all: 1, byPath: {} }))
    h.report({ nonce: old.nonce, frameGeneration: old.frameGeneration })
    if (kind === 'failed') h.report({ status: 'failed', fingerprint: undefined })
    await act(async () => {})
    expect(mocks.acknowledge).not.toHaveBeenCalled()
  },
)
