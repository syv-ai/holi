import { createStore } from 'jotai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { startDocumentSessionAtom } from '../renderer/state/document-session'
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
}))

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  const { atom } = await import('jotai')
  const capture = atom(() => () => sessionState.target)
  const open = atom(null, () => sessionState.place)
  return {
    ...actual,
    activeRemoteAtom: atom('owner/vault'),
    captureDocumentSessionAtom: capture,
    openDocumentSessionAtom: open,
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  sessionState.target = { remote: 'owner/vault', path: 'note.md', navigationEpoch: 1 }
  sessionState.place = true
  start.mockResolvedValue({ ok: true, sessionId: 'session-1', terminalId: 'terminal-1' } as never)
  stop.mockResolvedValue({ ok: true } as never)
})

describe('document sessions', () => {
  it('starts with native document context and no prompt, leaving the agent to main', async () => {
    const store = createStore()
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toEqual({ ok: true })
    expect(start).toHaveBeenCalledWith(
      'owner/vault',
      expect.objectContaining({ documentPath: 'note.md' }),
    )
    expect(start.mock.calls[0]?.[1]).not.toHaveProperty('provider')
    expect(start.mock.calls[0]?.[1]).not.toHaveProperty('prompt')
    expect(store.get(viewTerminalsAtom)).toEqual({ 'session-1': 'terminal-1' })
  })

  it('cleans up a new session when navigation invalidates placement', async () => {
    const store = createStore()
    sessionState.place = false
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
      ok: false,
    })
    expect(stop).toHaveBeenCalledWith('owner/vault', { id: 'session-1' })
    expect(store.get(viewTerminalsAtom)).toEqual({})
  })

  it('reports an unconfirmed cleanup with the new session id', async () => {
    const store = createStore()
    sessionState.place = false
    stop.mockRejectedValue(new Error('IPC unavailable'))
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toMatchObject({
      ok: false,
      cleanupUnconfirmed: true,
      sessionId: 'session-1',
    })
  })

  it('reports a refused start without opening or cleaning up a nonexistent session', async () => {
    const store = createStore()
    start.mockResolvedValueOnce({ ok: false, message: 'Provider unavailable' } as never)
    expect(await store.set(startDocumentSessionAtom, { path: 'note.md' })).toEqual({
      ok: false,
      message: 'Provider unavailable',
    })
    expect(store.get(viewTerminalsAtom)).toEqual({})
    expect(stop).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent requests from one store', async () => {
    const store = createStore()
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
