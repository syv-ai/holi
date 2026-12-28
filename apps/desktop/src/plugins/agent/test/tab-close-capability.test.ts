import { expect, it } from 'vitest'
import { agentCapabilities } from '../main/host/capabilities'
import type { CapabilityContext } from '../../../main/plugin-api'

function setup(enabled: boolean, afterPiCheck?: () => void) {
  const background = new Set(['background-tab', 'background-only'])
  const own = new Set(['own-tab', 'own-only'])
  const jobs = new Set(['job-only'])
  const pi = new Set(['pi-tab', 'pi-only'])
  const attached = new Map([['terminal', 'background-tab']])
  const rows = (items: Set<string>) => [...items].map((id) => ({ id }))
  const stop = (items: Set<string>) => async (id: string) => {
    if (!items.has(id)) return { ok: false as const, message: 'Unknown session' }
    items.delete(id)
    return { ok: true as const }
  }
  const table = agentCapabilities({
    sessions: {
      ensure: async () => {},
      sessions: () => rows(background),
      stop: stop(background),
    } as never,
    own: {
      has: (id: string) => own.has(id),
      sessions: () => rows(own),
      stop: stop(own),
      ownsTerminal: () => false,
    } as never,
    jobs: {
      has: (id: string) => jobs.has(id),
      sessions: () => rows(jobs),
      stop: stop(jobs),
    } as never,
    pi: {
      sessions: () => rows(pi),
      stopOwned: async (id: string) => {
        if (pi.has(id)) return stop(pi)(id)
        afterPiCheck?.()
        return null
      },
    } as never,
    terminals: {
      list: () =>
        [...attached].map(([id, launchedFor]) => ({ id, launchedFor, title: 'Untrusted title' })),
      close: async (id: string) => {
        attached.delete(id)
      },
    } as never,
    fenced: {} as never,
    startedFor: { read: async () => null, write: async () => {} },
    providers: () => [],
    liveRemote: () => 'owner/vault',
    presentationLease: () => () => true,
    defaultProvider: async () => 'claude',
    commitNow: async () => null,
    killAgentSessionWhenClosing: () => enabled,
  })
  const capability = table['agent.closeTabs']
  const close = (targets: unknown) =>
    capability.run({ remote: 'owner/vault' } as CapabilityContext, capability.params({ targets }))
  return { close, background, own, jobs, pi, attached }
}

it('does not fall through to a background stop after confirmed retirement during owner routing', async () => {
  const rig = setup(true, () => {
    rig.background.delete('background-tab')
  })
  expect(await rig.close([{ kind: 'session', id: 'background-tab' }])).toEqual({ ok: true })
  expect([...rig.background]).toEqual(['background-only'])
})

it('defaults to detaching a terminal without ending its session when disabled', async () => {
  const rig = setup(false)
  expect(
    await rig.close([
      { kind: 'terminal', id: 'terminal' },
      { kind: 'session', id: 'own-tab' },
    ]),
  ).toEqual({ ok: true })
  expect(rig.attached.size).toBe(0)
  expect(rig.background.has('background-tab')).toBe(true)
  expect(rig.own.has('own-tab')).toBe(true)
})

it('ends only represented sessions across provider kinds, preserving background-only work', async () => {
  const rig = setup(true)
  expect(
    await rig.close([
      { kind: 'terminal', id: 'terminal' },
      { kind: 'session', id: 'own-tab' },
      { kind: 'session', id: 'pi-tab' },
      { kind: 'session', id: 'missing' },
    ]),
  ).toEqual({ ok: true })
  expect([...rig.background]).toEqual(['background-only'])
  expect([...rig.own]).toEqual(['own-only'])
  expect([...rig.pi]).toEqual(['pi-only'])
  expect([...rig.jobs]).toEqual(['job-only'])
  expect(rig.attached.size).toBe(0)
})
