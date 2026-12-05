import { createStore } from 'jotai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  documentSessionAvailableAtom,
  startDocumentSessionAtom,
} from '../renderer/state/document-session'
import { providersAtom } from '../renderer/state/providers'
import { agentCap } from '../renderer/agent-cap'
import { viewTerminalsAtom } from '../renderer/state/agents-view'

vi.mock('../renderer/agent-cap', () => ({
  agentCap: { start: vi.fn(), stop: vi.fn() },
}))

const start = vi.mocked(agentCap.start)
const stop = vi.mocked(agentCap.stop)
const sessionState = vi.hoisted(() => ({
  target: { remote: 'owner/vault', path: 'note.md', navigationEpoch: 1 },
  place: true,
  provider: 'codex',
}))

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  const { atom } = await import('jotai')
  const capture = atom(() => () => sessionState.target)
  const open = atom(null, () => sessionState.place)
  return {
    ...actual,
    activeRemoteAtom: atom('owner/vault'),
    agentProviderSettingAtom: atom(() => sessionState.provider),
    captureDocumentSessionAtom: capture,
    openDocumentSessionAtom: open,
  }
})

function setup() {
  const store = createStore()
  store.set(providersAtom, {
    kind: 'ready',
    providers: [
      {
        id: 'codex',
        label: 'Codex',
        installed: true,
        background: true,
        jobs: true,
        resumePicker: true,
        documentContext: true,
      },
      {
        id: 'claude',
        label: 'Claude Code',
        installed: true,
        background: true,
        jobs: false,
        resumePicker: true,
        documentContext: true,
      },
      {
        id: 'pi',
        label: 'Pi',
        installed: true,
        background: false,
        jobs: false,
        resumePicker: true,
        documentContext: true,
      },
      {
        id: 'custom',
        label: 'Custom',
        installed: true,
        background: false,
        jobs: false,
        resumePicker: false,
        documentContext: false,
      },
    ],
  })
  return store
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionState.target = { remote: 'owner/vault', path: 'note.md', navigationEpoch: 1 }
  sessionState.place = true
  sessionState.provider = 'codex'
  start.mockResolvedValue({ ok: true, sessionId: 'session-1', terminalId: 'terminal-1' } as never)
  stop.mockResolvedValue({ ok: true } as never)
})

describe('document sessions', () => {
  it.each(['claude', 'codex', 'pi'])(
    'starts %s with native document context and no prompt',
    async (provider) => {
      sessionState.provider = provider
      const store = setup()
      expect(store.get(documentSessionAvailableAtom)).toBe(true)
      expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toEqual({ ok: true })
      expect(start).toHaveBeenCalledWith(
        'owner/vault',
        expect.objectContaining({
          provider,
          documentPath: 'note.md',
        }),
      )
      expect(start.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
      expect(store.get(viewTerminalsAtom)).toEqual({ 'session-1': 'terminal-1' })
    },
  )

  it('does not fall back when the default lacks document context', async () => {
    const store = setup()
    sessionState.provider = 'custom'
    expect(store.get(documentSessionAvailableAtom)).toBe(false)
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
      ok: false,
    })
    expect(start).not.toHaveBeenCalled()
  })

  it('cleans up a new session when navigation invalidates placement', async () => {
    const store = setup()
    sessionState.place = false
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
      ok: false,
    })
    expect(stop).toHaveBeenCalledWith('owner/vault', { id: 'session-1' })
    expect(store.get(viewTerminalsAtom)).toEqual({})
  })

  it('reports an unconfirmed cleanup with the new session id', async () => {
    const store = setup()
    sessionState.place = false
    stop.mockRejectedValue(new Error('IPC unavailable'))
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
      ok: false,
      cleanupUnconfirmed: true,
      sessionId: 'session-1',
    })
  })

  it.each(['claude', 'codex', 'pi'])(
    'reports %s start failures without opening or cleaning up a nonexistent session',
    async (provider) => {
      sessionState.provider = provider
      const store = setup()
      start.mockResolvedValueOnce({ ok: false, message: 'Provider unavailable' } as never)
      expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
        ok: false,
      })
      expect(store.get(viewTerminalsAtom)).toEqual({})
      expect(stop).not.toHaveBeenCalled()
    },
  )

  it('deduplicates concurrent requests from one store', async () => {
    const store = setup()
    let resolve!: (value: never) => void
    start.mockReturnValue(
      new Promise((done) => {
        resolve = done
      }) as never,
    )
    const first = store.set(startDocumentSessionAtom, { path: 'note.md' })
    const second = store.set(startDocumentSessionAtom, { path: 'note.md' })
    expect(start).toHaveBeenCalledTimes(1)
    resolve({ ok: true, sessionId: 'session-1', terminalId: 'terminal-1' } as never)
    expect(await Promise.all([first, second])).toEqual([{ ok: true }, { ok: true }])
  })
})
