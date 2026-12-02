import { act, cleanup, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { pickedProviderAtom } from '../../agent/renderer/state/providers'
import type { CapabilityContext } from '../../../main/plugin-api'
import { agentCapabilities } from '../../agent/main/host/capabilities'
import type { PtyProcess } from '../../agent/main/host/pty'
import { createPtySessions } from '../../agent/main/host/pty-sessions'
import { createAgentTerminals } from '../../agent/main/host/terminals'
import type { AgentProvider } from '../../agent/main/provider'
import { AGENT_INFO } from '../../agent/info'
import { AGENT_SERVICE } from '../../agent/renderer/service'
import { newSessionAtom } from '../../agent/renderer/state/session-list'
import { agentEvents } from '../../agent/renderer/state/sessions'

const mutate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({ trpc: { cap: { run: { mutate } } } }))

const { useAgentService } = await import('@/state/agent-service')
const { installedPluginsAtom } = await import('@/state/plugins')

const REMOTE = 'review/mail-catch-up'
const disposals: Array<() => Promise<void>> = []

afterEach(async () => {
  cleanup()
  for (const dispose of disposals.splice(0)) await dispose()
  mutate.mockReset()
})

class FixturePty implements PtyProcess {
  readonly writes: string[] = []
  private exited: ((event: { exitCode: number }) => void) | undefined

  constructor(readonly pid: number) {}

  onData() {}
  onExit(callback: (event: { exitCode: number }) => void) {
    this.exited = callback
  }
  write(data: string) {
    this.writes.push(data)
  }
  resize() {}
  kill() {
    this.exited?.({ exitCode: 0 })
  }
}

test('starts catch-up on Pi', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(pickedProviderAtom, 'pi')
  store.set(installedPluginsAtom, [
    {
      info: AGENT_INFO,
      agent: AGENT_SERVICE,
      agentsMode: {
        sidebar: () => null,
        main: () => null,
        status: { read: () => ({}) } as never,
        newSession: newSessionAtom,
      },
    },
  ])

  const processes: FixturePty[] = []
  const terminals = createAgentTerminals({
    emit: (remote, name, payload) => agentEvents[name]?.({ remote, payload }, store),
    spawnPty: () => {
      const process = new FixturePty(400_000 + processes.length)
      processes.push(process)
      return process
    },
    probePid: () => 'gone',
    log: () => {},
  })
  const pi: AgentProvider = {
    id: 'pi',
    label: 'Pi',
    notInstalled: 'Pi is not installed',
    installed: () => true,
    configure: async () => ({ dir: '/fixture/pi' }),
    terminal: () => ({ bin: '/fixture/pi', args: [], env: {} }),
    capabilities: {},
  }
  const own = createPtySessions({
    vault: { remote: REMOTE, root: '/fixture/vault' },
    providers: () => [pi],
    terminals,
    bracket: () => {},
    binDir: () => null,
    onChange: (payload) => agentEvents.sessions?.({ remote: REMOTE, payload }, store),
    log: () => {},
  })
  disposals.push(async () => {
    for (const process of processes) process.kill()
    await own.leave()
    await terminals.closeAll()
  })

  const unexpected = (): never => {
    throw new Error('Catch-up must start as a foreground session')
  }
  const table = agentCapabilities({
    presentationLease: () => () => true,
    sessions: {
      ensure: async () => {},
      sessions: () => [],
      past: () => [],
      start: unexpected,
      open: unexpected,
      launch: unexpected,
      watched: () => false,
      send: unexpected,
      message: unexpected,
      stop: unexpected,
      respawn: unexpected,
      duplicate: unexpected,
    },
    own,
    jobs: {
      has: () => false,
      sessions: () => [],
      start: unexpected,
      message: unexpected,
      stop: unexpected,
    },
    fenced: { start: unexpected },
    defaultProvider: async () => 'pi',
    providers: () => [pi],
    terminals,
    liveRemote: () => REMOTE,
    commitNow: async () => {},
  })
  mutate.mockImplementation(
    async (input: { remote: string; name: string; paramsJson?: string }) => {
      expect(input.remote).toBe(REMOTE)
      if (input.name !== 'agent.start') throw new Error(`Unexpected capability: ${input.name}`)
      const ctx = { remote: input.remote } as CapabilityContext
      const params = input.paramsJson === undefined ? undefined : JSON.parse(input.paramsJson)
      return table['agent.start'].run(ctx, table['agent.start'].params(params))
    },
  )
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  )
  const service = renderHook(() => useAgentService(), { wrapper }).result.current
  if (service === null) throw new Error('The real agent service was not registered')

  await act(async () => {
    await expect(
      service.start({ name: 'Mail catch-up', prompt: 'Read my unread mail' }),
    ).resolves.toEqual({
      ok: true,
    })
  })

  expect(own.sessions()).toHaveLength(1)
  expect(own.sessions()[0]).toMatchObject({ provider: 'pi', name: 'Mail catch-up' })
  expect(processes).toHaveLength(1)
})
