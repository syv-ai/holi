import { expect, it, vi } from 'vitest'
import { agentCapabilities, type AgentCapabilitiesDeps } from '../main/host/capabilities'
import { parseStartedFor } from '../main/host/one-session'
import {
  createCapabilityRegistry,
  type CapabilityContext,
} from '../../../main/capabilities/registry'

const REMOTE = 'syv/vault'

function machine() {
  let kept: unknown = {}
  const running: { id: string; state: string; name?: string }[] = []
  let made = 0

  function holi({ listed = true, pending = false, unreadable = false } = {}) {
    const start = vi.fn(async () => {
      const id = `abcd000${++made}`
      running.push({ id, state: 'working' })
      return { ok: true as const, sessionId: id, terminalId: `t-${id}` }
    })
    const none = { sessions: () => [] } as never
    const deps: AgentCapabilitiesDeps = {
      presentationLease: () => () => true,
      sessions: {
        ensure: async () => {},
        refresh: async () => listed,
        sessions: () => (listed && !pending ? running : []),
        runStatus: async () => ({ kind: pending || !listed ? 'unknown' : 'gone' }),
        start,
      } as never,
      own: none,
      jobs: none,
      fenced: none,
      startedFor: {
        read: async () => parseStartedFor(kept)[REMOTE] ?? null,
        write: async (started) => void (kept = { [REMOTE]: started }),
      },
      providers: () => [{ id: 'claude', capabilities: { background: {} } }] as never,
      terminals: none,
      liveRemote: () => REMOTE,
      commitNow: async () => null,
      defaultProvider: async () => {
        if (unreadable) throw new Error('conflicting settings')
        return 'claude' as const
      },
    }
    const registry = createCapabilityRegistry()
    registry.register(['agent'], agentCapabilities(deps))
    const ctx = { remote: REMOTE, root: '/tmp/vault', bundle: null } as CapabilityContext
    const ask = async (work: string, provider?: string) => {
      const params = { work, name: 'Merge', prompt: 'go', provider }
      return (await registry.run('agent.startOnce', 'ui', ctx, params)).value
    }
    return { start, ask }
  }
  return { holi, running }
}

const FOUND = { ok: true, sessionId: 'abcd0001', terminalId: null }

it('answers with the first session while it is there, also after a restart', async () => {
  const { holi, running } = machine()
  const { start, ask } = holi()

  const [first, second] = await Promise.all([ask('merge-1'), ask('merge-1')])
  expect(first).toMatchObject({ ok: true, sessionId: 'abcd0001' })
  expect(second).toEqual(FOUND)
  running[0]!.state = 'idle'
  expect(await ask('merge-1')).toEqual(FOUND)
  expect(await holi().ask('merge-1')).toEqual(FOUND)
  expect(await holi({ unreadable: true }).ask('merge-1')).toEqual(FOUND)

  running.length = 0
  expect(await ask('merge-1')).toMatchObject({ ok: true, sessionId: 'abcd0002' })
  expect(start).toHaveBeenCalledTimes(2)
})

it('starts none while it cannot see if the first is still there', async () => {
  const { holi } = machine()
  await holi().ask('merge-1')
  const { start, ask } = holi({ listed: false })
  expect(await ask('merge-1')).toMatchObject({ ok: false })
  expect(start).not.toHaveBeenCalled()
})

it('uses the provider selected before the merge made the settings unreadable', async () => {
  const { ask } = machine().holi({ unreadable: true })
  expect(await ask('merge-1', 'claude')).toMatchObject({ ok: true, sessionId: 'abcd0001' })
})

it('does not replace a pending resolver absent from a successful listing', async () => {
  const { holi } = machine()
  const { ask, start } = holi({ pending: true })
  await ask('merge-1')
  expect(await ask('merge-1')).toMatchObject({ ok: false })
  expect(start).toHaveBeenCalledOnce()
})

it('starts none beside another agent that is working', async () => {
  const { holi, running } = machine()
  running.push({ id: 'ffff0001', state: 'working', name: 'Tidy the budget' })
  const { start, ask } = holi()
  const named = { ok: false, message: expect.stringContaining('Tidy the budget') }
  const whileWorking = await ask('merge-1')
  expect(whileWorking).toMatchObject(named)
  running[0]!.state = 'needs-you'
  const whileWaiting = await ask('merge-1')
  expect(whileWaiting).toMatchObject(named)
  expect(whileWaiting).not.toEqual(whileWorking)
  running[0]!.state = 'idle'
  expect(await ask('merge-1')).toMatchObject({ ok: true, sessionId: 'abcd0001' })
  expect(start).toHaveBeenCalledOnce()
})
