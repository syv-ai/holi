import { afterEach, expect, it, vi } from 'vitest'
import type { CapabilityContext } from '../../../main/plugin-api'
import { agentCapabilities } from '../main/host/capabilities'
import type { ActionResult } from '../main/host/sessions'

afterEach(() => void vi.useRealTimers())

function stopping(stops: Record<string, () => Promise<ActionResult>>) {
  const capability = agentCapabilities({
    startedFor: { read: async () => null, write: async () => {} },
    sessions: {} as never,
    own: { has: () => false, sessions: () => [] } as never,
    jobs: {
      has: (id: string) => id in stops,
      sessions: () => Object.keys(stops).map((id) => ({ id })),
      stop: (id: string) => stops[id]!(),
    } as never,
    terminals: {} as never,
    fenced: {} as never,
    providers: () => [],
    liveRemote: () => 'owner/vault',
    presentationLease: () => () => true,
    defaultProvider: async () => 'codex',
    commitNow: async () => null,
  })['agent.stopRuns']
  return capability.run(
    { remote: 'owner/vault' } as CapabilityContext,
    capability.params({ ids: Object.keys(stops) }),
  )
}

it.each([
  ['is refused', async () => ({ ok: false as const, message: 'busy' })],
  ['throws', () => Promise.reject(new Error('busy'))],
  ['never answers', () => new Promise<never>(() => {})],
])('answers for every run when the stop of one it holds %s', async (_, refusing) => {
  vi.useFakeTimers()
  const answer = stopping({ j000000000001: refusing, j000000000002: async () => ({ ok: true }) })
  await vi.runAllTimersAsync()
  expect(await answer).toEqual({
    stopped: ['j000000000002'],
    gone: [],
    failed: [{ id: 'j000000000001', message: expect.any(String) }],
  })
})
