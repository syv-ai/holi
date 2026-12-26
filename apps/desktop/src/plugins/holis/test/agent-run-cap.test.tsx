import { act, renderHook } from '@/test/render'
import type { AgentProviderId, VaultRun } from '@holi/shared'
import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { useAgentRun } from '../renderer/agent-run-cap'

const ask = vi.hoisted(() => vi.fn<() => Promise<VaultRun | null>>())
vi.mock('@/lib/trpc', () => ({ trpc: { cap: { run: { mutate: ask } } } }))
vi.mock('@/plugin-api', async (original) => {
  const { atom } = await import('jotai')
  return {
    ...(await original<typeof import('@/plugin-api')>()),
    agentProviderSettingAtom: atom<AgentProviderId>('claude'),
  }
})

const CLAUDE: VaultRun = { holiCommands: true, beyondRules: 'asks', reports: 'command' }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test('asks again when the question failed, and tells no runs from no answer', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  ask.mockRejectedValueOnce(new Error('not open yet')).mockResolvedValueOnce(CLAUDE)
  const { result } = renderHook(() => useAgentRun(), {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  })
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(result.current).toBeUndefined()
  await act(() => vi.runAllTimersAsync())
  expect(result.current).toEqual(CLAUDE)
  ask.mockResolvedValue(null)
  await act(async () => store.set(activeRemoteAtom, 'o/other'))
  await act(() => vi.runAllTimersAsync())
  expect(result.current).toBeNull()
})
