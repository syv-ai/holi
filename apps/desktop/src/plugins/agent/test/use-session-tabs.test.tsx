import { act, render } from '@/test/render'
import { createStore, Provider } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'
import { agentsSelectionAtom, openTabAtom } from '@/plugin-api'
import { SessionTabsHost } from '@/test/session-tabs-host'
import {
  markSessionUnreadAtom,
  sessionListVault,
  sessionRowsAtom,
  sessionsSeenAtom,
} from '../renderer/state/session-list'
import { agentSessionsAtom } from '../renderer/state/sessions'

vi.mock('../renderer/agent-cap', () => ({ agentCap: {} }))
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
})

test('a hidden completion stays unread through Board and another document until revisited', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const store = createStore()
  store.set(sessionsSeenAtom, { since: 0, seen: {} })
  const session = { id: 'one', provider: 'claude' as const, name: 'One', state: 'working' as const }
  store.set(agentSessionsAtom, [session])
  const shell = render(
    <Provider store={store}>
      <SessionTabsHost />
    </Provider>,
  )
  const dispose = sessionListVault(store)
  const selection = { owner: 'agent', id: 'session:one' }
  const currentRow = () => store.get(sessionRowsAtom).find((row) => row.item.jobId === 'one')!
  try {
    act(() => store.set(agentsSelectionAtom, selection))
    expect(currentRow()).toMatchObject({ current: true, state: 'working' })
    act(() => store.set(openTabAtom, { kind: 'board' }))
    expect(store.get(agentsSelectionAtom)).toEqual(selection)
    expect(currentRow().current).toBe(false)
    vi.setSystemTime(2_000)
    act(() => store.set(agentSessionsAtom, [{ ...session, state: 'idle' }]))
    expect(currentRow()).toMatchObject({ current: false, state: 'done' })
    act(() => store.set(openTabAtom, { kind: 'doc', path: 'Other.md' }))
    expect(currentRow()).toMatchObject({ current: false, state: 'done' })
    vi.setSystemTime(3_000)
    act(() => store.set(agentsSelectionAtom, { ...selection }))
    expect(currentRow()).toMatchObject({ current: true, state: 'idle' })
    act(() => store.set(markSessionUnreadAtom, 'agent:one'))
    act(() => store.set(openTabAtom, { kind: 'board' }))
    act(() => store.set(openTabAtom, { kind: 'doc', path: 'Other.md' }))
    expect(currentRow()).toMatchObject({ current: false, state: 'done' })
    act(() => store.set(agentsSelectionAtom, { ...selection }))
    expect(currentRow()).toMatchObject({ current: true, state: 'idle' })
  } finally {
    dispose()
    shell.unmount()
  }
  act(() => store.set(agentSessionsAtom, [{ ...session, state: 'working' }]))
  vi.setSystemTime(4_000)
  act(() => store.set(agentSessionsAtom, [{ ...session, state: 'idle' }]))
  expect(currentRow().state).toBe('idle')
})
