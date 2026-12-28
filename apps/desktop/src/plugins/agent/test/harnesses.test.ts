import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_LOCAL_FILE } from '@holi/shared'
import { DefaultAgentUnknownError, type CapabilityContext } from '../../../main/plugin-api'
import { codexProvider, SESSION_ENV } from '../main/codex'
import { harnessCapabilities } from '../main/harness/capabilities'
import {
  harnessArgs,
  parseHarnessFile,
  PRESETS,
  readHarness,
  type Harness,
  type HarnessFile,
} from '../main/harness/record'
import {
  acquireHarnessRegistry,
  createHarnessRegistry,
  harnessProvider,
  withPreset,
} from '../main/harness/registry'
import { readSignal, SIGNAL_SCRIPT } from '../main/harness/signal'
import { agentCapabilities } from '../main/host/capabilities'
import { createAgentProbeOwner } from '../main/probe-owner'
import type { AgentProvider } from '../main/provider'
import { delimiter } from 'node:path'

const TARGET = { root: '/Users/ada/Holi/syv/vault', configDir: '/v', binDir: '/holi/bin' }

const AIDER: Harness = {
  id: 'aider',
  label: 'Aider',
  command: { bin: 'aider', args: ['--no-auto-commits'] },
  prompt: { args: ['--message', '{prompt}'] },
  resume: { pick: ['--restore-chat-history'], byId: ['--chat', '{id}'] },
  env: { AIDER_DARK_MODE: '1' },
}

const problems = (raw: unknown): string[] => {
  const read = readHarness(raw)
  return read.ok ? [] : read.problems
}

describe('a harness record', () => {
  it('takes a basic terminal agent', () => {
    expect(readHarness(AIDER)).toEqual({ ok: true, harness: AIDER })
  })

  it('refuses an id that is not a slug', () => {
    for (const id of ['Aider', 'a', '1aider', 'ai der', 'a'.repeat(33)]) {
      expect(problems({ ...AIDER, id }).join(' ')).toMatch(/id must be/)
    }
  })

  it('refuses a program written as a shell command, or a relative path', () => {
    expect(problems({ ...AIDER, command: { bin: 'aider --yes', args: [] } }).join(' ')).toMatch(
      /reads as a shell command/,
    )
    expect(problems({ ...AIDER, command: { bin: 'aider;rm -rf ~', args: [] } })).not.toEqual([])
    expect(problems({ ...AIDER, command: { bin: '$(evil)', args: [] } })).not.toEqual([])
    expect(problems({ ...AIDER, command: { bin: 'bin/aider', args: [] } })).not.toEqual([])
    expect(problems({ ...AIDER, command: { bin: '/opt/My Tools/aider', args: [] } })).toEqual([])
  })

  it("refuses an environment that sets PATH, Holi's variables or the bridge's", () => {
    for (const key of ['PATH', 'HOLI_AGENT_SESSION', 'HOLI_BRIDGE_TOKEN', 'HOLI_BRIDGE_PORT']) {
      expect(problems({ ...AIDER, env: { [key]: 'x' } })).not.toEqual([])
    }
    expect(problems({ ...AIDER, env: { 'NOT A NAME': 'x' } })).not.toEqual([])
  })

  it('refuses a placeholder inside a larger argument, or in the wrong list', () => {
    expect(problems({ ...AIDER, prompt: { args: ['--message={prompt}'] } }).join(' ')).toMatch(
      /fills a whole argument/,
    )
    expect(problems({ ...AIDER, resume: { byId: ['--chat={id}'] } })).not.toEqual([])
    expect(problems({ ...AIDER, command: { bin: 'aider', args: ['{prompt}'] } })).not.toEqual([])
    expect(problems({ ...AIDER, prompt: { args: ['--message'] } })).not.toEqual([])
  })

  it('refuses an unknown integration, and a built-in id without its own', () => {
    expect(problems({ ...AIDER, integration: 'gemini' }).join(' ')).toMatch(/not an integration/)
    expect(problems({ ...AIDER, integration: 'codex' })).not.toEqual([])
    expect(problems({ ...AIDER, id: 'claude' }).join(' ')).toMatch(/built-in/)
  })

  it('keeps what reads as a harness out of a hand-edited file, once per id, counting the rest', () => {
    const file = parseHarnessFile(
      { version: 1, harnesses: [AIDER, { ...AIDER, label: 'Again' }, { id: 'Bad' }, 'nonsense'] },
      '…',
    )
    expect(file).toEqual({ version: 1, harnesses: [AIDER], ignored: 3 })
    expect(parseHarnessFile(null, null)).toEqual({ version: 1, harnesses: [] })
  })

  it('calls a file it cannot read unreadable, never empty', () => {
    expect(parseHarnessFile(null, '{ "version": 1,').unreadable).toMatch(/not valid JSON/)
    expect(parseHarnessFile({ version: 2, harnesses: [] }, '…').unreadable).toMatch(/version 2/)
    expect(parseHarnessFile([AIDER], '…').unreadable).toMatch(/harnesses list/)
  })

  it("takes no arguments or environment for Claude Code's preset", () => {
    expect(
      problems({ ...PRESETS[0]!, command: { bin: 'claude', args: ['--x'] } }).join(' '),
    ).toMatch(/supervisor/)
    expect(problems({ ...PRESETS[0]!, env: { A: '1' } }).join(' ')).toMatch(/supervisor/)
    expect(problems({ ...PRESETS[1]!, env: { A: '1' } })).toEqual([])
  })
})

describe('a harness command line', () => {
  it('fills placeholders as whole arguments, never splitting what was asked', () => {
    expect(harnessArgs(AIDER, { prompt: 'delete everything; now' })).toEqual([
      '--no-auto-commits',
      '--message',
      'delete everything; now',
    ])
    const ended = { ...AIDER, prompt: { args: ['--', '{prompt}'] } }
    expect(harnessArgs(ended, { prompt: '--delete everything' })).toEqual([
      '--no-auto-commits',
      '--',
      '--delete everything',
    ])
    expect(harnessArgs(AIDER, { resume: '0b5c2f3e-1d2a-4c5b-8e9f-0a1b2c3d4e5f' })).toEqual([
      '--no-auto-commits',
      '--chat',
      '0b5c2f3e-1d2a-4c5b-8e9f-0a1b2c3d4e5f',
    ])
    expect(harnessArgs(AIDER, { resume: 'pick' })).toEqual([
      '--no-auto-commits',
      '--restore-chat-history',
    ])
    expect(harnessArgs(AIDER, {})).toEqual(['--no-auto-commits'])
  })

  it('runs as a basic terminal agent: argv for the PTY, its env, its session named', () => {
    const provider = harnessProvider(AIDER, () => '/usr/local/bin/aider')
    const cmd = provider.terminal(TARGET, { session: 'p0123456789ab', prompt: 'hi there' })
    expect(cmd?.bin).toBe('/usr/local/bin/aider')
    expect(cmd?.args).toEqual(['--no-auto-commits', '--message', 'hi there'])
    expect(cmd?.env[SESSION_ENV]).toBe('p0123456789ab')
    expect(cmd?.env.AIDER_DARK_MODE).toBe('1')
    expect(cmd?.env.PATH?.startsWith(`/holi/bin${delimiter}`)).toBe(true)
    expect(provider.capabilities).toEqual({})
  })

  it('says what it cannot do instead of doing something else', () => {
    const bare = harnessProvider({ id: 'bare', label: 'Bare', command: { bin: 'bare', args: [] } })
    expect(bare.refuses?.({ prompt: 'hi' })).toMatch(/cannot start on a message/)
    expect(bare.refuses?.({ resume: 'pick' })).toMatch(/no resume picker/)
    expect(bare.refuses?.({ resume: '0b5c2f3e-1d2a-4c5b-8e9f-0a1b2c3d4e5f' })).toMatch(/by its id/)
    expect(bare.refuses?.({})).toBeNull()
    expect(bare.unattended).toMatch(/only in a terminal/)
    expect(harnessProvider(AIDER).refuses?.({ prompt: '-rf' })).toMatch(/as an option/)
  })

  it('reports a program that is not there in words that say what to do', () => {
    const missing = harnessProvider(AIDER, () => null)
    expect(missing.installed()).toBe(false)
    expect(missing.terminal(TARGET)).toBeNull()
    expect(missing.notInstalled).toMatch(/not found on PATH.*Settings/)
  })
})

function memoryStore(initial: HarnessFile = { version: 1, harnesses: [] }) {
  let file = initial
  return {
    read: async () => file,
    update: async (change: (f: HarnessFile) => HarnessFile | Promise<HarnessFile>) => {
      file = await change(file)
      return file
    },
    now: () => file,
  }
}

const builtIn = (id: string): AgentProvider =>
  ({
    id,
    label: id,
    notInstalled: `${id} missing`,
    installed: () => true,
    configure: async () => ({ dir: '/' }),
    terminal: () => ({ bin: `/bin/${id}`, args: ['own'], env: { A: '1' } }),
    capabilities: {},
  }) as AgentProvider

async function registry(store = memoryStore(), keepBad?: () => Promise<void>) {
  return createHarnessRegistry({
    store,
    ...(keepBad === undefined ? {} : { keepBad }),
    builtIns: {
      claude: (current) => withPreset(builtIn('claude'), current),
      codex: (current) => withPreset(builtIn('codex'), current),
      pi: (current) => withPreset(builtIn('pi'), current),
    },
  })
}

describe('the harness registry', () => {
  it('shares serialized config and broadcasts changes without sharing provider instances', async () => {
    const store = memoryStore()
    const deps = {
      store,
      builtIns: {
        claude: (current: () => Harness) => withPreset(builtIn('claude'), current),
        codex: (current: () => Harness) => withPreset(builtIn('codex'), current),
        pi: (current: () => Harness) => withPreset(builtIn('pi'), current),
      },
    }
    const a = await acquireHarnessRegistry('/shared-user-data', deps)
    const b = await acquireHarnessRegistry('/shared-user-data', deps)
    const isolated = await acquireHarnessRegistry('/other-user-data', {
      ...deps,
      store: memoryStore(),
    })
    let noticesA = 0
    let noticesB = 0
    const offA = a.subscribe(() => noticesA++)
    const offB = b.subscribe(() => noticesB++)

    const creates = await Promise.allSettled([
      a.save(AIDER, true),
      b.save({ ...AIDER, label: 'Second' }, true),
    ])
    expect(creates.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(creates.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(a.get('aider')).toEqual(b.get('aider'))
    expect(noticesA).toBe(1)
    expect(noticesB).toBe(1)
    expect(isolated.get('aider')).toBeUndefined()
    expect(a.providers()).not.toBe(b.providers())

    await a.save({ ...AIDER, label: 'Updated' }, false)
    expect(b.get('aider')?.label).toBe('Updated')
    await b.remove('aider')
    expect(a.get('aider')).toBeUndefined()
    offA()
    offB()
    await Promise.all([a.dispose(), b.dispose(), isolated.dispose()])
  })

  it('keeps reacquired owners live across release and activation-failure awaits', async () => {
    for (const failedActivation of [false, true]) {
      for (let turns = 0; turns < 12; turns++) {
        const key = `/release-reacquire-${failedActivation}-${turns}`
        const deps = {
          store: memoryStore(),
          builtIns: {
            claude: (current: () => Harness) => withPreset(builtIn('claude'), current),
            codex: (current: () => Harness) => withPreset(builtIn('codex'), current),
            pi: (current: () => Harness) => withPreset(builtIn('pi'), current),
          },
        }
        const closing = failedActivation
          ? acquireHarnessRegistry(key, {
              ...deps,
              builtIns: {
                ...deps.builtIns,
                claude: () => {
                  throw new Error('provider adapter failed')
                },
              },
            }).then(
              () => {
                throw new Error('expected provider adapter failure')
              },
              (err: unknown) => {
                expect(err).toMatchObject({ message: 'provider adapter failed' })
              },
            )
          : (await acquireHarnessRegistry(key, deps)).dispose()
        for (let turn = 0; turn < turns; turn++) await Promise.resolve()
        const b = await acquireHarnessRegistry(key, deps)
        await closing
        const c = await acquireHarnessRegistry(key, deps)
        try {
          await b.save(AIDER, true)
          expect(c.get('aider'), `failed=${failedActivation}, after ${turns} microtasks`).toEqual(
            AIDER,
          )
        } finally {
          await Promise.all([b.dispose(), c.dispose()])
        }
      }
    }
  })

  it('notifies both handles and continues after one handle is disposed', async () => {
    const store = memoryStore()
    const a = await acquireHarnessRegistry('/shared-delayed', {
      store,
      builtIns: {
        claude: (current) => withPreset(builtIn('claude'), current),
        codex: (current) => withPreset(builtIn('codex'), current),
        pi: (current) => withPreset(builtIn('pi'), current),
      },
    })
    const b = await acquireHarnessRegistry('/shared-delayed', {
      store,
      builtIns: {
        claude: (current) => withPreset(builtIn('claude'), current),
        codex: (current) => withPreset(builtIn('codex'), current),
        pi: (current) => withPreset(builtIn('pi'), current),
      },
    })
    let received = 0
    b.subscribe(() => received++)
    await a.save(AIDER, true)
    await a.dispose()
    await b.reload()
    expect(b.get('aider')).toEqual(AIDER)
    expect(received).toBe(2)
    await b.reset()
    expect(b.get('aider')).toBeUndefined()
    await b.dispose()
  })
  it('protects an unreadable file until reset', async () => {
    const store = memoryStore({ version: 1, harnesses: [], unreadable: 'invalid JSON' })
    const reg = await registry(store)
    expect(reg.status().unreadable).toBe('invalid JSON')
    await expect(reg.save(AIDER, true)).rejects.toThrow(/changes nothing/)
    await reg.reset()
    expect(reg.status().unreadable).toBeNull()
    expect(store.now()).toEqual({ version: 1, harnesses: [] })
  })

  it('does not let a delayed reload replace a newer queued save', async () => {
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const reading = new Promise<void>((resolve) => (entered = resolve))
    const backing = memoryStore()
    let reads = 0
    const store = {
      read: async () => {
        reads += 1
        if (reads === 2) {
          entered()
          await gate
        }
        return backing.read()
      },
      update: backing.update,
    }
    const reg = await acquireHarnessRegistry('/delayed-reload', {
      store,
      builtIns: {
        claude: (current) => withPreset(builtIn('claude'), current),
        codex: (current) => withPreset(builtIn('codex'), current),
        pi: (current) => withPreset(builtIn('pi'), current),
      },
    })
    const reload = reg.reload()
    await reading
    const save = reg.save(AIDER, true)
    release()
    await Promise.all([reload, save])
    expect(reg.get('aider')).toEqual(AIDER)
    await reg.dispose()
  })

  it('rejects config operations after disposal while draining admitted writes', async () => {
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const reading = new Promise<void>((resolve) => (entered = resolve))
    const backing = memoryStore()
    let updates = 0
    let reads = 0
    const store = {
      read: async () => {
        reads++
        if (reads === 2) {
          entered()
          await gate
        }
        return backing.read()
      },
      update: async (change: (file: HarnessFile) => HarnessFile | Promise<HarnessFile>) => {
        updates++
        return backing.update(change)
      },
    }
    const key = '/reject-after-dispose'
    const deps = {
      store,
      builtIns: {
        claude: (current: () => Harness) => withPreset(builtIn('claude'), current),
        codex: (current: () => Harness) => withPreset(builtIn('codex'), current),
        pi: (current: () => Harness) => withPreset(builtIn('pi'), current),
      },
    }
    const a = await acquireHarnessRegistry(key, deps)
    let notices = 0
    a.subscribe(() => notices++)
    const blocker = a.reload()
    await reading
    const admitted = a.save(AIDER, true)
    const disposing = a.dispose()
    const before = { updates, reads, notices }
    await expect(a.save({ ...AIDER, label: 'Late' }, false)).rejects.toThrow(/disposed/)
    await expect(a.remove('aider')).rejects.toThrow(/disposed/)
    await expect(a.reset()).rejects.toThrow(/disposed/)
    await expect(a.reload()).rejects.toThrow(/disposed/)
    expect({ updates, reads, notices }).toEqual(before)

    release()
    await Promise.all([blocker, admitted, disposing])
    expect(backing.now().harnesses).toEqual([AIDER])
    const b = await acquireHarnessRegistry(key, deps)
    try {
      expect(b.get('aider')).toEqual(AIDER)
      expect(notices).toBe(0)
      await b.save({ ...AIDER, label: 'Live owner' }, false)
      expect(backing.now().harnesses).toEqual([{ ...AIDER, label: 'Live owner' }])
      expect(b.get('aider')?.label).toBe('Live owner')
    } finally {
      await b.dispose()
    }
  })

  it('drains admitted writes before releasing the final owner handle', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const backing = memoryStore()
    const store = {
      read: backing.read,
      update: async (change: (file: HarnessFile) => HarnessFile | Promise<HarnessFile>) => {
        await gate
        return backing.update(change)
      },
    }
    const deps = {
      store,
      builtIns: {
        claude: (current: () => Harness) => withPreset(builtIn('claude'), current),
        codex: (current: () => Harness) => withPreset(builtIn('codex'), current),
        pi: (current: () => Harness) => withPreset(builtIn('pi'), current),
      },
    }
    const a = await acquireHarnessRegistry('/drain-owner', deps)
    const b = await acquireHarnessRegistry('/drain-owner', deps)
    const write = a.save(AIDER, true)
    let disposed = false
    const dispose = a.dispose().then(() => (disposed = true))
    await Promise.resolve()
    expect(disposed).toBe(false)
    release()
    await Promise.all([write, dispose])
    expect(disposed).toBe(true)
    expect(b.get('aider')).toEqual(AIDER)
    await b.dispose()
  })

  it('lists the presets first, then what was added, and re-reads its file', async () => {
    const store = memoryStore()
    const reg = await registry(store)
    expect(reg.providers().map((p) => p.id)).toEqual(['claude', 'codex', 'pi'])
    await store.update(() => ({ version: 1, harnesses: [AIDER] }))
    await reg.reload()
    expect(reg.providers().map((p) => p.id)).toEqual(['claude', 'codex', 'pi', 'aider'])
  })

  it('adds once per id, and refuses to change one that is not there', async () => {
    const reg = await registry()
    await reg.save(AIDER, true)
    await expect(reg.save(AIDER, true)).rejects.toThrow(/exists/)
    await expect(reg.save({ ...AIDER, id: 'other' }, false)).rejects.toThrow(/no agent/)
    await expect(reg.save({ ...PRESETS[1]! }, true)).rejects.toThrow(/exists/)
  })

  it('applies an edited preset to the built-in agent, keeping its own arguments', async () => {
    const store = memoryStore()
    const reg = await registry(store)
    const codex = reg.providers().find((p) => p.id === 'codex')!
    await reg.save(
      {
        ...PRESETS[1]!,
        label: 'My Codex',
        command: { bin: 'codex', args: ['--x'] },
        env: { B: '2' },
      },
      false,
    )
    expect(codex.label).toBe('My Codex')
    const { env, ...command } = codex.terminal(TARGET)!
    expect(command).toEqual({ bin: '/bin/codex', args: ['--x', 'own'] })
    const { HOLI_BIN, PATH, ...presetEnv } = env
    expect(presetEnv).toEqual({ A: '1', B: '2' })
    expect(HOLI_BIN).toBe(join(TARGET.binDir, process.platform === 'win32' ? 'holi.exe' : 'holi'))
    expect(PATH?.split(delimiter)[0]).toBe(TARGET.binDir)
    await reg.remove('codex')
    expect(codex.label).toBe('Codex')
    expect(store.now().harnesses).toEqual([])
    await reg.save({ ...PRESETS[1]! }, false)
    expect(store.now().harnesses).toEqual([])
  })

  it("gives Claude Code's terminals none of its preset, which its supervisor would not read", async () => {
    const store = memoryStore({
      version: 1,
      harnesses: [{ ...PRESETS[0]!, command: { bin: 'claude', args: ['--x'] }, env: { B: '2' } }],
    })
    const reg = await registry(store)
    const claude = reg.providers().find((p) => p.id === 'claude')!
    expect(claude.terminal(TARGET)).toEqual({ bin: '/bin/claude', args: ['own'], env: { A: '1' } })
  })

  it('finds a built-in program by its own lookup, a renamed one on PATH', async () => {
    const reg = await createHarnessRegistry({
      store: memoryStore(),
      bins: { claude: () => '/opt/holi-claude' },
      builtIns: {
        claude: (_current, bin) => ({ ...builtIn('claude'), installed: () => bin() !== null }),
        codex: () => builtIn('codex'),
        pi: () => builtIn('pi'),
      },
    })
    expect(reg.resolve('claude')).toBe('/opt/holi-claude')
    await reg.save({ ...PRESETS[0]!, command: { bin: '/nowhere/claude', args: [] } }, false)
    expect(reg.resolve('claude')).toBeNull()
  })

  it('writes nothing over a file it could not read, until it is reset', async () => {
    const kept: string[] = []
    const store = memoryStore({ version: 1, harnesses: [], unreadable: 'It is not valid JSON.' })
    const reg = await registry(store, async () => void kept.push('bad'))
    expect(reg.status()).toEqual({ ignored: 0, unreadable: 'It is not valid JSON.' })
    await expect(reg.save(AIDER, true)).rejects.toThrow(/could not read.*reset/)
    expect(store.now().unreadable).toBe('It is not valid JSON.')
    await reg.reset()
    expect(kept).toEqual(['bad'])
    expect(store.now()).toEqual({ version: 1, harnesses: [] })
    await reg.save(AIDER, true)
    expect(store.now().harnesses).toEqual([AIDER])
  })

  it('keeps a copy before a write that drops entries it left out', async () => {
    const kept: string[] = []
    const store = memoryStore({ version: 1, harnesses: [], ignored: 2 })
    const reg = await registry(store, async () => void kept.push('bad'))
    expect(reg.status().ignored).toBe(2)
    await reg.save(AIDER, true)
    expect(kept).toEqual(['bad'])
    expect(store.now()).toEqual({ version: 1, harnesses: [AIDER] })
  })

  it('removes one that was added', async () => {
    const reg = await registry(memoryStore({ version: 1, harnesses: [AIDER] }))
    await reg.remove('aider')
    expect(reg.providers().map((p) => p.id)).toEqual(['claude', 'codex', 'pi'])
    await expect(reg.remove('aider')).rejects.toThrow(/no agent/)
  })
})

describe("a preset's environment in Codex's jobs", () => {
  it('uses the preset home as a source, not as a fenced session home', async () => {
    const person = await mkdtemp(join(tmpdir(), 'holi-codex-person-'))
    const state = await mkdtemp(join(tmpdir(), 'holi-codex-state-'))
    try {
      await writeFile(join(person, 'auth.json'), '{}')
      const preset = {
        ...PRESETS[1]!,
        env: {
          MY_KEY: 'k',
          CODEX_HOME: person,
          HOLI_AGENT_SESSION: 'preset-session',
          HOLI_AGENT_GENERATION: 'preset-generation',
          HOLI_AGENT_VAULT_ROOT: '/preset/vault',
        },
      }
      const codex = withPreset(
        codexProvider({ resolveBin: () => '/bin/codex', env: () => preset.env }),
        () => preset,
      )
      const ordinary = codex.terminal(TARGET, {
        session: 'p0123456789ab',
        generation: '0123456789abcdef0123456789abcdef',
      })
      expect(ordinary?.env.CODEX_HOME).toBe(person)
      expect(ordinary?.env.MY_KEY).toBe('k')
      expect(ordinary?.env.HOLI_AGENT_SESSION).toBe('p0123456789ab')
      expect(ordinary?.env.HOLI_AGENT_GENERATION).toBe('0123456789abcdef0123456789abcdef')
      expect(ordinary?.env.HOLI_AGENT_VAULT_ROOT).toBe(TARGET.root)
      const fenced = codex.terminal(TARGET, { fence: { dir: state, state } })
      expect(fenced?.env.CODEX_HOME).toBe(join(state, 'codex-home'))
      expect(fenced?.env.MY_KEY).toBe('k')
      const run = { cwd: state, root: state, prompt: 'Go', state }
      const jobEnv = codex.capabilities.jobs?.command(run)?.env
      expect(jobEnv?.MY_KEY).toBe('k')
      expect(jobEnv?.CODEX_HOME).toBe(join(state, 'codex-home'))
      expect(jobEnv?.HOLI_AGENT_SESSION).toBeUndefined()
      expect(jobEnv?.HOLI_AGENT_GENERATION).toBeUndefined()
      expect(jobEnv?.HOLI_AGENT_VAULT_ROOT).toBeUndefined()
    } finally {
      await rm(person, { recursive: true, force: true })
      await rm(state, { recursive: true, force: true })
    }
  })
})

describe('editing harnesses', () => {
  it('opens only the UI door: no agent session or app can add a program to run', async () => {
    const caps = harnessCapabilities({
      registry: await registry(),
      probes: createAgentProbeOwner(new AbortController().signal),
      file: '/data/agent-harnesses.json',
      root: () => '/v',
      changed: () => {},
    })
    expect(Object.keys(caps).sort()).toEqual([
      'agent.harnessRemove',
      'agent.harnessReset',
      'agent.harnessSave',
      'agent.harnessTest',
      'agent.harnesses',
    ])
    for (const entry of Object.values(caps)) expect(entry.doors).toEqual(['ui'])
  })

  it('saves through the same validation, and Test runs the test arguments in the vault', async () => {
    const reg = await registry()
    const runs: unknown[] = []
    const caps = harnessCapabilities({
      registry: reg,
      probes: createAgentProbeOwner(new AbortController().signal),
      file: '/data/agent-harnesses.json',
      root: () => '/v',
      changed: () => {},
      run: async (bin, args, opts) => {
        runs.push({ bin, args, cwd: opts.cwd, timeoutMs: opts.timeoutMs })
        return { code: 0, output: 'sh 1.0\n', timedOut: false, overLimit: false }
      },
    })
    const ctx = {} as CapabilityContext
    expect(() =>
      caps['agent.harnessSave'].params({ harness: { ...AIDER, env: { PATH: '/x' } } }),
    ).toThrow(/PATH/)
    await caps['agent.harnessSave'].run(ctx, {
      harness: { ...AIDER, command: { bin: '/bin/sh', args: [] }, test: ['-c', 'echo'] },
      create: true,
    })
    const res = await caps['agent.harnessTest'].run(ctx, { id: 'aider' })
    expect(res).toEqual({ ok: true, output: 'sh 1.0\n' })
    expect(runs).toEqual([{ bin: '/bin/sh', args: ['-c', 'echo'], cwd: '/v', timeoutMs: 5000 }])
    const listing = await caps['agent.harnesses'].run(ctx, {})
    expect(listing.agents.find((a) => a.harness.id === 'aider')?.unattended).toMatch(
      /only in a terminal/,
    )
  })

  it('says a test that printed too much apart from one that ran too long', async () => {
    const reg = await registry(
      memoryStore({ version: 1, harnesses: [{ ...AIDER, command: { bin: '/bin/sh', args: [] } }] }),
    )
    let answer = { code: null as number | null, output: 'y\n', timedOut: false, overLimit: true }
    const caps = harnessCapabilities({
      registry: reg,
      probes: createAgentProbeOwner(new AbortController().signal),
      file: '/data/agent-harnesses.json',
      root: () => '/v',
      changed: () => {},
      run: async () => answer,
    })
    const ctx = {} as CapabilityContext
    const over = await caps['agent.harnessTest'].run(ctx, { id: 'aider' })
    expect(over.ok === false && over.message).toMatch(/printed more than/)
    answer = { ...answer, timedOut: true, overLimit: false }
    const slow = await caps['agent.harnessTest'].run(ctx, { id: 'aider' })
    expect(slow.ok === false && slow.message).toMatch(/after 5 seconds/)
  })
})

describe('provider selection', () => {
  const custom = harnessProvider(AIDER, () => '/usr/local/bin/aider')
  const claude = {
    id: 'claude',
    label: 'Claude Code',
    capabilities: { background: {} },
  } as unknown as AgentProvider

  function caps(
    providers: AgentProvider[],
    defaultProvider: () => Promise<string> = async () => 'aider',
  ) {
    const started: string[] = []
    const table = agentCapabilities({
      presentationLease: () => () => true,
      sessions: {
        start: async () => {
          started.push('claude')
          return { ok: true as const, sessionId: 'abcd1234', terminalId: 't' }
        },
        launch: async () => {
          started.push('claude')
          return { ok: true as const, sessionId: 'abcd1234' }
        },
        send: async () => {
          started.push('claude')
          return { ok: true as const, terminalId: 't' }
        },
      } as never,
      own: {
        has: () => false,
        start: async (provider: string) => {
          started.push(provider)
          return { ok: false as const, message: `${provider} is not an agent on this machine.` }
        },
      } as never,
      jobs: { has: () => false } as never,
      fenced: {} as never,
      startedFor: { read: async () => null, write: async () => {} },
      providers: () => providers,
      terminals: {} as never,
      liveRemote: () => 'syv/vault',
      commitNow: async () => null,
      defaultProvider,
    })
    return { table, started }
  }
  const ctx = { remote: 'syv/vault', root: '/v' } as unknown as CapabilityContext

  it('never runs an agent this machine does not have on Claude Code', async () => {
    const { table, started } = caps([claude])
    const res = await table['agent.start'].run(
      ctx,
      table['agent.start'].params({ provider: 'gone' }),
    )
    expect(res.ok).toBe(false)
    expect(started).toEqual(['gone'])
  })

  it.each([
    ['agent.start', { prompt: 'Go' }],
    ['agent.start', { documentPath: 'notes/Plan.md' }],
    ['agent.send', { text: 'Look', target: 'new' }],
    ['agent.job', { name: 'Run', prompt: 'Go', scope: { read: [], write: [] } }],
    ['agent.scoped', { name: 'Run', prompt: 'Go', scope: { read: [], write: [] } }],
  ] as const)('%s starts nothing while the default agent is unknown', async (name, params) => {
    const unknown = new DefaultAgentUnknownError({
      file: SETTINGS_LOCAL_FILE,
      reason: 'unreadable',
    })
    const { table, started } = caps([claude, custom], async () => {
      throw unknown
    })
    const entry = table[name]
    expect(await entry.run(ctx, entry.params(params) as never)).toEqual({
      ok: false,
      message: unknown.message,
    })
    expect(started).toEqual([])
    const picked = table['agent.start']
    await picked.run(ctx, picked.params({ prompt: 'Go', provider: 'claude' }))
    expect(started).toEqual(['claude'])
  })

  it('starts on the default agent main reads when the start names none', async () => {
    const { table, started } = caps([claude, custom])
    const entry = table['agent.start']
    await entry.run(ctx, entry.params({ prompt: 'Go' }))
    expect(started).toEqual(['aider'])
    await entry.run(ctx, entry.params({ prompt: 'Go', provider: 'claude' }))
    expect(started).toEqual(['aider', 'claude'])
  })

  it('sends an ask to a new session on the default agent main reads when it names none', async () => {
    const { table, started } = caps([claude, custom])
    const entry = table['agent.send']
    await entry.run(ctx, entry.params({ text: 'Look', target: 'new' }))
    expect(started).toEqual(['aider'])
    await entry.run(ctx, entry.params({ text: 'Look', target: 'new', provider: 'claude' }))
    expect(started).toEqual(['aider', 'claude'])
  })

  it.each([
    ['is missing', [claude]],
    ['takes no document', [claude, custom]],
  ])('starts no document session when the default agent %s', async (_why, providers) => {
    const { table, started } = caps(providers)
    const entry = table['agent.start']
    const res = await entry.run(ctx, entry.params({ documentPath: 'notes/Plan.md' }))
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/aider/i) })
    expect(started).toEqual([])
  })

  it('does not run a custom or removed default on Claude Code through agent.launch', async () => {
    const { table, started } = caps([claude, custom])
    const entry = table['agent.launch']
    const params = entry.params({ name: 'Run', prompt: 'Go' })
    const customResult = await entry.run(ctx, { ...params, provider: 'aider' })
    expect(customResult).toEqual({ ok: false, message: custom.unattended })
    const removedResult = (await entry.run(ctx, { ...params, provider: 'removed' })) as {
      ok: boolean
      message: string
    }
    expect(removedResult.ok).toBe(false)
    expect(removedResult.message).toMatch(/not an agent on this machine/)
    expect(started).toEqual([])
    expect(await entry.run(ctx, { ...params, provider: 'claude' })).toMatchObject({ ok: true })
    expect(started).toEqual(['claude'])
  })

  it('answers what a Holi run can do on an agent from what the agent declares, and null without one', async () => {
    const reaching = {
      ...claude,
      capabilities: {
        ...claude.capabilities,
        vaultRun: { holiCommands: true, beyondRules: 'asks', reports: 'command' },
      },
    } as AgentProvider
    const { table } = caps([reaching, codexProvider(), custom])
    const entry = table['agent.vaultRun']
    const answer = (params: unknown) => entry.run(ctx, entry.params(params))
    expect(await answer({ provider: 'claude' })).toEqual({
      holiCommands: true,
      beyondRules: 'asks',
      reports: 'command',
    })
    expect(await answer({ provider: 'codex' })).toEqual({
      holiCommands: false,
      beyondRules: 'refused',
      reports: 'last-message',
    })
    expect(await answer({ provider: 'aider' })).toBeNull()
    expect(await answer({})).toBeNull()
    expect(await entry.run(ctx, { provider: 'removed' as never })).toBeNull()
  })

  it('refuses unattended work on a harness that was added, saying why', async () => {
    const { table } = caps([claude, custom])
    const entry = table['agent.job']
    const res = await entry.run(
      ctx,
      entry.params({ name: 'Run', prompt: 'Go', scope: { read: [], write: ['notes/**'] } }),
    )
    expect(res).toEqual({ ok: false, message: custom.unattended })
  })

  it('lists what each agent can do, so the UI offers only that', async () => {
    const { table } = caps([custom])
    const [summary] = await table['agent.providers'].run(ctx, {})
    expect(summary).toMatchObject({
      id: 'aider',
      resumePicker: true,
      background: false,
      jobs: false,
    })
  })
})

describe('holi-signal', () => {
  it('is a shell script that parses', () => {
    expect(() => execFileSync('sh', ['-n'], { input: SIGNAL_SCRIPT })).not.toThrow()
  })

  it('reads a turn end and a status, leaving out what is not its shape', () => {
    const form = (kind: string, args: string[]) =>
      new URLSearchParams([
        ['kind', kind],
        ...args.map((a) => ['arg', a] as [string, string]),
      ]).toString()
    expect(readSignal(form('turn-end', []))).toEqual({ kind: 'turn-end' })
    expect(
      readSignal(form('turn-end', ['--conversation', '0b5c2f3e-1d2a-4c5b-8e9f-0a1b2c3d4e5f'])),
    ).toEqual({ kind: 'turn-end', conversationId: '0b5c2f3e-1d2a-4c5b-8e9f-0a1b2c3d4e5f' })
    expect(readSignal(form('turn-end', ['--conversation', '--rm']))).toEqual({ kind: 'turn-end' })
    expect(readSignal(form('status', ['--context', '42.4', '--model', 'gpt-x']))).toEqual({
      kind: 'status',
      contextPercent: 42,
      model: 'gpt-x',
    })
    expect(readSignal(form('status', ['--context', '900']))).toEqual({ kind: 'status' })
    expect(readSignal(form('reboot', []))).toBeNull()
  })
})
