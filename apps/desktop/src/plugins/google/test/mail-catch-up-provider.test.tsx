import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, renderHook } from '@testing-library/react'
import { VAULT_SETTING_DEFAULTS, resolvePluginSettings } from '@holi/shared'
import { createStore, Provider } from 'jotai'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import { pickedProviderAtom } from '../../agent/renderer/state/providers'
import type { CapabilityContext } from '../../../main/plugin-api'
import { createClaudeCli, terminalCommand } from '../../agent/main/claude/cli'
import { isLive, parseListing, summarise, watchConfigDir } from '../../agent/main/claude/listing'
import { codexProvider } from '../../agent/main/codex'
import { agentCapabilities } from '../../agent/main/host/capabilities'
import type { PtyProcess } from '../../agent/main/host/pty'
import { createPtySessions } from '../../agent/main/host/pty-sessions'
import { createAgentSessions } from '../../agent/main/host/sessions'
import { createAgentTerminals } from '../../agent/main/host/terminals'
import { piProvider } from '../../agent/main/pi'
import type { BackgroundProvider } from '../../agent/main/provider'
import { AGENT_INFO } from '../../agent/info'
import { AGENT_SERVICE } from '../../agent/renderer/service'
import { newSessionAtom } from '../../agent/renderer/state/session-list'
import { agentEvents } from '../../agent/renderer/state/sessions'

const mutate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({ trpc: { cap: { run: { mutate } } } }))

const { useAgentService } = await import('@/state/agent-service')
const { installedPluginsAtom } = await import('@/state/plugins')
const { vaultSettingsAtom } = await import('@/state/settings')

const REMOTE = 'review/mail-catch-up'
const REQUEST = { name: 'Mail catch-up', prompt: 'Read my unread mail\nDo not mark mail read.' }
const disposals: Array<() => Promise<void>> = []
type ProviderId = 'claude' | 'codex' | 'pi'

afterEach(async () => {
  cleanup()
  for (const dispose of disposals.splice(0)) await dispose()
  mutate.mockReset()
})

class FixturePty extends EventEmitter implements PtyProcess {
  readonly writes: string[] = []

  constructor(
    readonly pid: number,
    readonly bin: string,
    readonly args: string[],
    readonly cwd: string,
  ) {
    super()
  }

  onData(callback: (data: string) => void) {
    this.on('data', callback)
  }
  onExit(callback: (event: { exitCode: number }) => void) {
    this.once('exit', callback)
  }
  write(data: string) {
    this.writes.push(data)
  }
  resize() {}
  kill() {
    this.emit('exit', { exitCode: 0 })
  }
}

async function setup(
  provider: ProviderId,
  {
    machineDefault = provider,
    claude = 'unavailable',
    available = true,
  }: {
    machineDefault?: ProviderId
    claude?: 'unavailable' | 'untrusted'
    available?: boolean
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'holi-mail-provider-'))
  disposals.push(() => rm(root, { recursive: true, force: true }))
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  const resolved = resolvePluginSettings('plugins: {}\n', null, [AGENT_INFO])
  store.set(vaultSettingsAtom, {
    remote: REMOTE,
    settings: {
      ...VAULT_SETTING_DEFAULTS,
      agentProvider: machineDefault,
      plugins: resolved.plugins,
      pluginValues: resolved.values,
      warnings: resolved.warnings,
    },
  })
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
    spawnPty: (bin, args, { cwd }) => {
      const process = new FixturePty(400_000 + processes.length, bin, args, cwd)
      processes.push(process)
      return process
    },
    probePid: () => 'gone',
    log: () => {},
  })
  const unexpected = (): never => {
    throw new Error('Catch-up must start as a foreground session')
  }
  const claudeAccess = vi.fn((): never => {
    throw new Error(`Catch-up must not touch the ${claude} Claude session path`)
  })
  const binary = (id: ProviderId) => join(root, id)
  const receivedPrompts: Array<string | undefined> = []
  let rows: Array<Record<string, unknown>> = []
  const backgroundProvider: BackgroundProvider = {
    id: 'claude',
    label: 'Claude Code',
    notInstalled: 'Claude Code is not installed',
    installed: () => provider === 'claude' || claude !== 'unavailable',
    configure: async () => (provider === 'claude' ? { dir: root } : claudeAccess()),
    terminal: (target, opts) =>
      provider === 'claude'
        ? terminalCommand(target, opts?.attach, () => binary('claude'))
        : claudeAccess(),
    capabilities: {
      background: {
        cli: createClaudeCli({
          resolveBin: () => binary('claude'),
          log: () => {},
          run: async (_bin, args, { cwd }) => {
            if (provider !== 'claude') return claudeAccess()
            if (args[0] === 'agents') return JSON.stringify(rows)
            if (args[0] === '--bg') {
              if (!available) throw new Error('Claude Code requires trust for this vault.')
              const name = args[args.indexOf('--name') + 1]
              const promptAt = args.indexOf('--')
              receivedPrompts.push(promptAt === -1 ? undefined : args[promptAt + 1])
              rows.push({
                id: 'c0ffee00',
                kind: 'background',
                cwd,
                name,
                pid: 400_100,
                status: 'busy',
                state: 'working',
              })
              return `backgrounded · c0ffee00 · ${name}`
            }
            if (args[0] === 'stop') {
              rows = rows.map((row) =>
                row.id === args[1] ? { ...row, pid: undefined, state: 'stopped' } : row,
              )
              return ''
            }
            return unexpected()
          },
        }),
        parseListing,
        isLive,
        summarise,
        watch: watchConfigDir,
        message: unexpected,
      },
    },
  }
  const providers = () => [
    backgroundProvider,
    codexProvider({
      resolveBin: () => (provider === 'codex' && !available ? null : binary('codex')),
      base: { HOME: root, USERPROFILE: root },
    }),
    piProvider({ resolveBin: () => (provider === 'pi' && !available ? null : binary('pi')) }),
  ]
  const background =
    provider === 'claude'
      ? createAgentSessions({
          provider: backgroundProvider,
          terminals,
          emit: (remote, name, payload) => agentEvents[name]?.({ remote, payload }, store),
          binDir: () => null,
          alive: () => false,
          log: () => {},
        })
      : null
  const own = createPtySessions({
    vault: { remote: REMOTE, root },
    providers,
    terminals,
    bracket: () => {},
    binDir: () => null,
    onChange: (payload) => agentEvents.sessions?.({ remote: REMOTE, payload }, store),
    log: () => {},
  })
  const dispose = async () => {
    for (const process of processes) process.kill()
    await own.leave()
    await background?.leave()
    await terminals.closeAll()
    expect(claudeAccess).not.toHaveBeenCalled()
  }
  disposals.unshift(dispose)
  await background?.ensure({
    remote: REMOTE,
    root,
    head: async () => null,
    commitNow: async () => null,
    pauseSync: () => () => {},
  })

  const table = agentCapabilities({
    presentationLease: () => () => true,
    sessions: background ?? {
      ensure: claudeAccess,
      refresh: claudeAccess,
      sessions: claudeAccess,
      past: claudeAccess,
      start: claudeAccess,
      open: claudeAccess,
      launch: claudeAccess,
      watched: claudeAccess,
      send: claudeAccess,
      message: claudeAccess,
      stop: claudeAccess,
      goneRuns: claudeAccess,
      runStatus: claudeAccess,
      stopRuns: claudeAccess,
      respawn: claudeAccess,
      duplicate: claudeAccess,
    },
    own,
    jobs: {
      has: () => false,
      reply: () => null,
      sessions: () => [],
      start: unexpected,
      message: unexpected,
      stop: unexpected,
    },
    fenced: { start: unexpected },
    startedFor: { read: async () => null, write: async () => {} },
    defaultProvider: async () => machineDefault,
    providers,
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

  return {
    store,
    service,
    allowStart: () => {
      available = true
    },
    sessions: () => [...(background?.sessions() ?? []), ...own.sessions()],
    terminals,
    processes,
    expectStarted() {
      const sessions = [...(background?.sessions() ?? []), ...own.sessions()]
      expect(sessions).toHaveLength(1)
      expect(sessions[0]).toMatchObject({ provider, name: REQUEST.name })
      expect(terminals.list()).toHaveLength(1)
      expect(terminals.launchedFor(sessions[0]!.id)).toBe(terminals.list()[0]!.id)
      expect(processes).toHaveLength(1)
      expect(processes[0]).toMatchObject({ bin: binary(provider), cwd: root })
      if (provider === 'claude') {
        expect(receivedPrompts).toEqual([REQUEST.prompt])
        expect(processes[0]!.args).toEqual(['attach', sessions[0]!.id])
      } else {
        const args = processes[0]!.args
        expect(args.slice(args.indexOf('--'))).toEqual(['--', REQUEST.prompt])
      }
      expect(claudeAccess).not.toHaveBeenCalled()
    },
  }
}

test.each(['claude', 'codex', 'pi'] as const)(
  'starts catch-up on the machine-default %s (with Claude unavailable for other agents)',
  async (provider) => {
    const fixture = await setup(provider)
    await act(async () => {
      await expect(fixture.service.start(REQUEST)).resolves.toEqual({ ok: true })
    })
    fixture.expectStarted()
  },
)

test.each([
  {
    provider: 'claude',
    message:
      /^Claude Code could not start a session\. Check that you can run claude and are signed in, then try again\.$/,
  },
  { provider: 'codex', message: /Codex.*not found/i },
  { provider: 'pi', message: /Pi.*not installed/i },
] as const)(
  'returns the default $provider refusal and retries without fallback or trusting Claude for other agents',
  async ({ provider, message }) => {
    const fixture = await setup(provider, { available: false, claude: 'untrusted' })
    await act(async () => {
      await expect(fixture.service.start(REQUEST)).resolves.toMatchObject({
        ok: false,
        message: expect.stringMatching(message),
      })
    })
    expect(fixture.sessions()).toEqual([])
    expect(fixture.terminals.list()).toEqual([])
    expect(fixture.processes).toEqual([])

    fixture.allowStart()
    await act(async () => {
      await expect(fixture.service.start(REQUEST)).resolves.toEqual({ ok: true })
    })
    fixture.expectStarted()
  },
)

test('an explicit new-session pick overrides the machine default for the shared service', async () => {
  const fixture = await setup('pi', { machineDefault: 'claude' })
  fixture.store.set(pickedProviderAtom, 'pi')
  await act(async () => {
    await expect(fixture.service.start(REQUEST)).resolves.toEqual({ ok: true })
  })
  fixture.expectStarted()
})

test("the shared service starts on the default main reads, not the renderer's", async () => {
  const fixture = await setup('codex')
  const loaded = fixture.store.get(vaultSettingsAtom)!
  fixture.store.set(vaultSettingsAtom, {
    ...loaded,
    settings: { ...loaded.settings, agentProvider: 'claude' },
  })
  await act(async () => {
    await expect(fixture.service.start(REQUEST)).resolves.toEqual({ ok: true })
  })
  fixture.expectStarted()
})
