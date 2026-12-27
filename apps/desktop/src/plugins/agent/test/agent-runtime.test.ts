import { execFileSync } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAgentEnv, resolveClaudeBin } from '../main/claude/cli'
import { AgentRuntime, defaultProbePid, type PidState, type PtyProcess } from '../main/host/pty'
import { ownedProcessDrain, spawnOwnedProgram } from '../../../main/plugin-api'
import {
  kernelGroupAbsent,
  posixFixtureLedger,
} from '../../../../test/fixtures/posix-fixture-ledger'
import { randomUUID } from 'node:crypto'

const NO_SUCH_PID = 999_999

const probes = {
  leader: () => 'group-leader' as PidState,
  alive: () => 'alive' as PidState,
  gone: () => 'gone' as PidState,
}

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-runtime-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

class FakePty implements PtyProcess {
  readonly writes: string[] = []
  readonly resizes: Array<[number, number]> = []
  readonly kills: Array<string | undefined> = []
  private dataCb: ((d: string) => void) | null = null
  private exitCb: ((e: { exitCode: number; signal?: number }) => void) | null = null

  constructor(readonly pid = 4242) {}

  onData(cb: (d: string) => void) {
    this.dataCb = cb
  }
  onExit(cb: (e: { exitCode: number; signal?: number }) => void) {
    this.exitCb = cb
  }
  write(data: string) {
    this.writes.push(data)
  }
  resize(cols: number, rows: number) {
    this.resizes.push([cols, rows])
  }
  kill(signal?: string) {
    this.kills.push(signal)
  }

  emit(data: string) {
    this.dataCb?.(data)
  }
  exit(code = 0) {
    this.exitCb?.({ exitCode: code })
  }
}

interface Spawned {
  pty: FakePty
  file: string
  args: string[]
  opts: { cwd: string; env: Record<string, string> }
}

function fakeSpawn(pid?: number) {
  const spawns: Spawned[] = []
  const spawn = (file: string, args: string[], opts: any) => {
    const pty = new FakePty(pid)
    spawns.push({ pty, file, args, opts })
    return pty
  }
  return { spawn, spawns }
}

const buildPosixEnv = (base: NodeJS.ProcessEnv, opts: Parameters<typeof buildAgentEnv>[1] = {}) =>
  buildAgentEnv(base, { platform: 'linux', ...opts })

describe('buildAgentEnv', () => {
  it('strips the nested-session guards and sets TERM', () => {
    const env = buildPosixEnv({
      PATH: '/usr/bin',
      HOME: '/Users/nic',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      TERM: 'dumb',
      UNDEFINED_VAR: undefined,
    })
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
    expect(env.UNDEFINED_VAR).toBeUndefined()
    expect(env.PATH?.startsWith('/usr/bin:')).toBe(true)
    expect(env.HOME).toBe('/Users/nic')
    expect(env.TERM).toBe('xterm-256color')
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  it('inherits no parent job directory when Holi is launched from a Claude Code shell', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin', CLAUDE_JOB_DIR: '/parent/job' })
    expect(env.CLAUDE_JOB_DIR).toBeUndefined()
  })

  it('inherits no parent session identity when Holi is launched from a Claude Code shell', () => {
    const env = buildPosixEnv({
      PATH: '/usr/bin',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'abc-123',
      CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/parent.sock',
      CLAUDE_CODE_MESSAGING_TOKEN: 'parent-token',
      CLAUDE_CODE_EXECPATH: '/opt/claude',
    })
    expect(env.CLAUDE_CODE_CHILD_SESSION).toBeUndefined()
    expect(env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
    expect(env.CLAUDE_CODE_MESSAGING_SOCKET).toBeUndefined()
    expect(env.CLAUDE_CODE_MESSAGING_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CODE_EXECPATH).toBeUndefined()
  })

  it('leaves CLAUDE_CODE_* settings the user chose deliberately', () => {
    const env = buildPosixEnv({
      PATH: '/usr/bin',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192',
      CLAUDE_CODE_USE_BEDROCK: '1',
    })
    expect(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('8192')
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe('1')
  })

  it('hands the child no endpoint or bearer — there is no MCP server', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin' })
    expect(env.HOLI_AGENT_ENDPOINT).toBeUndefined()
    expect(env.HOLI_AGENT_TOKEN).toBeUndefined()
  })

  it('drops an inherited DISABLE_ALTERNATE_SCREEN, which would beat NO_FLICKER', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin', CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' })
    expect(env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN).toBeUndefined()
    expect(env.CLAUDE_CODE_NO_FLICKER).toBe('1')
  })

  it('keeps CLAUDE_CODE_ACCESSIBILITY, which also disables the renderer', () => {
    expect(
      buildPosixEnv({ PATH: '/usr/bin', CLAUDE_CODE_ACCESSIBILITY: '1' }).CLAUDE_CODE_ACCESSIBILITY,
    ).toBe('1')
  })

  it('forces NO_FLICKER on — the embedded xterm flickers under the full-redraw renderer', () => {
    expect(buildPosixEnv({ PATH: '/usr/bin' }).CLAUDE_CODE_NO_FLICKER).toBe('1')
  })

  it('prepends the Holi bin dir to PATH so the bare names resolve', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin:/bin', HOME: '/h' }, { binDir: '/data/bin' })

    expect(env.PATH!.startsWith('/data/bin:/usr/bin:/bin:')).toBe(true)
  })

  it('puts the usual tool directories after the inherited PATH, and Holi’s node last', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin:/bin', HOME: '/h' }, { binDir: '/data/bin' })
    const path = env.PATH!.split(':')

    expect(path).toContain('/opt/homebrew/bin')
    expect(path).toContain('/h/.local/bin')
    expect(path.indexOf('/opt/homebrew/bin')).toBeGreaterThan(path.indexOf('/bin'))
    expect(path.at(-1)).toBe('/data/bin/fallback')
  })

  it('adds the tool directories but no node of its own without a bin dir', () => {
    for (const opts of [{}, { binDir: null }]) {
      const path = buildPosixEnv({ PATH: '/usr/bin:/bin', HOME: '/h' }, opts).PATH!.split(':')
      expect(path.slice(0, 2)).toEqual(['/usr/bin', '/bin'])
      expect(path).toContain('/opt/homebrew/bin')
      expect(path.some((dir) => dir.endsWith('/fallback'))).toBe(false)
    }
  })

  it("appends the vault's plugin commands after Holi's node, so they never stand in for the machine's", () => {
    const path = buildPosixEnv(
      { PATH: '/usr/bin:/bin', HOME: '/h' },
      { binDir: '/data/bin', commandsDir: '/vault/.holi/state/commands.local.d' },
    ).PATH!.split(':')
    expect(path[0]).toBe('/data/bin')
    expect(path.slice(-2)).toEqual(['/data/bin/fallback', '/vault/.holi/state/commands.local.d'])
  })

  it('still sets a usable PATH when the parent had none', () => {
    const path = buildPosixEnv({ HOME: '/h' }, { binDir: '/data/bin' }).PATH!.split(':')
    expect(path[0]).toBe('/data/bin')
    expect(path.at(-1)).toBe('/data/bin/fallback')
  })

  it('strips inherited bridge keys so a vault cannot spoof them (reserved)', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin', HOLI_BRIDGE_PORT: '9', HOLI_BRIDGE_TOKEN: 'ab' })
    expect(env.HOLI_BRIDGE_PORT).toBeUndefined()
    expect(env.HOLI_BRIDGE_TOKEN).toBeUndefined()
  })

  it('points the agent at Holi own config directory when given one', () => {
    const env = buildPosixEnv({ PATH: '/usr/bin' }, { configDir: '/data/agent-config' })
    expect(env.CLAUDE_CONFIG_DIR).toBe('/data/agent-config')
  })

  it('strips an inherited CLAUDE_CONFIG_DIR (reserved)', () => {
    const base = { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/Users/ada/.claude' }
    expect(buildPosixEnv(base).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(buildPosixEnv(base, { configDir: null }).CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(buildPosixEnv(base, { configDir: '/data/agent-config' }).CLAUDE_CONFIG_DIR).toBe(
      '/data/agent-config',
    )
  })

  it('carries the config dir alongside the PATH prepend', () => {
    const env = buildPosixEnv(
      { PATH: '/usr/bin:/bin' },
      { configDir: '/data/agent-config', binDir: '/data/bin' },
    )
    expect(env.CLAUDE_CONFIG_DIR).toBe('/data/agent-config')
    expect(env.PATH!.startsWith('/data/bin:/usr/bin:/bin:')).toBe(true)
  })
})

describe('AgentRuntime.pid', () => {
  it('is the child pid while running, and null once it has exited', () => {
    const { spawn, spawns } = fakeSpawn(31337)
    const runtime = new AgentRuntime({ spawnPty: spawn })

    expect(runtime.pid).toBeNull()
    runtime.start({ bin: '/bin/claude', args: [], cwd: '/tmp', env: {} })
    expect(runtime.pid).toBe(31337)

    spawns[0]!.pty.exit(0)
    expect(runtime.pid).toBeNull()
  })
})

describe('resolveClaudeBin', () => {
  it.skipIf(process.platform === 'win32')('honours the HOLI_CLAUDE_BIN override', async () => {
    const dir = await tempDir()
    const bin = join(dir, 'fake-claude.mjs')
    await writeFile(bin, '#!/usr/bin/env node\n')
    await chmod(bin, 0o755)
    expect(resolveClaudeBin({ HOLI_CLAUDE_BIN: bin })).toBe(bin)
  })

  it.skipIf(process.platform === 'win32')('scans PATH for an executable claude', async () => {
    const dir = await tempDir()
    const bin = join(dir, 'claude')
    await writeFile(bin, '#!/bin/sh\n')
    await chmod(bin, 0o755)
    expect(resolveClaudeBin({ PATH: `/nonexistent:${dir}` })).toBe(bin)
  })

  it('returns null when claude is nowhere to be found', () => {
    expect(resolveClaudeBin({ PATH: '/nonexistent', HOME: '/nonexistent' })).toBeNull()
  })
})

describe('AgentRuntime', () => {
  const spawnArgs = { bin: '/bin/claude', args: ['--x'], cwd: '/work', env: { PATH: '/usr/bin' } }

  it('forwards data and exit, retaining ownership through exit callbacks', async () => {
    const { spawn, spawns } = fakeSpawn()
    const data: string[] = []
    const exits: Array<{ exitCode: number; running: boolean }> = []
    const runtime = new AgentRuntime({ spawnPty: spawn })
    runtime.onData((d) => data.push(d))
    runtime.onExit((e) => {
      exits.push({ exitCode: e.exitCode, running: runtime.isRunning })
    })

    runtime.start(spawnArgs)
    expect(runtime.isRunning).toBe(true)
    expect(spawns[0]!.file).toBe('/bin/claude')
    expect(spawns[0]!.opts.cwd).toBe('/work')
    expect(spawns[0]!.opts.env).toEqual({ PATH: '/usr/bin' })

    spawns[0]!.pty.emit('hello')
    expect(data).toEqual(['hello'])

    spawns[0]!.pty.exit(3)
    expect(exits).toEqual([{ exitCode: 3, running: true }])
    expect(runtime.isRunning).toBe(false)
  })

  it.each([false, true])('joins natural exit and callbacks, retaining failure=%s', async (fail) => {
    const { spawn, spawns } = fakeSpawn(4242)
    let physical!: () => void
    const drain = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          physical = resolve
        }),
    )
    const probePid = vi.fn(() => 'alive' as const)
    const runtime = new AgentRuntime({
      spawnPty: spawn,
      superviseGroup: () => ({ drain }),
      probePid,
    })
    const cause = new Error('callback persistence failed')
    let complete!: () => void
    let entered!: () => void
    const entry = new Promise<void>((resolve) => {
      entered = resolve
    })
    const callback = vi.fn(async () => {
      entered()
      await new Promise<void>((resolve) => {
        complete = resolve
      })
      if (fail) throw cause
    })
    runtime.onExit(callback)
    runtime.start(spawnArgs)
    spawns[0]!.pty.exit(7)
    const kill = runtime.kill()
    expect(runtime.kill()).toBe(kill)
    let settled = false
    void kill.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    try {
      expect(callback).not.toHaveBeenCalled()
      expect(() => runtime.start(spawnArgs)).toThrow(/already running/i)
      physical()
      await entry
      expect(settled).toBe(false)
      expect(() => runtime.start(spawnArgs)).toThrow(/already running/i)
      complete()
      if (fail) {
        await expect(kill).rejects.toBe(cause)
        await expect(runtime.kill()).rejects.toBe(cause)
        expect(() => runtime.start(spawnArgs)).toThrow(/already running/i)
      } else {
        await kill
        expect(runtime.kill()).toBe(kill)
        runtime.start(spawnArgs)
      }
      expect(drain).toHaveBeenCalledTimes(1)
      expect(probePid).not.toHaveBeenCalled()
      expect(spawns[0]!.pty.kills).toEqual([])
    } finally {
      physical()
      complete?.()
      await kill.catch(() => {})
    }
  })

  it('separates native root exit from tail output and public exit', async () => {
    const pty = Object.assign(new FakePty(), { _boundClose: false })
    let physical!: () => void
    const proof = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          physical = resolve
        }),
    )
    const runtime = new AgentRuntime({
      spawnPty: () => pty,
      platform: 'linux',
      superviseGroup: () => ({ drain: proof }),
    })
    const draining = vi.fn()
    const tail = vi.fn()
    const callback = vi.fn()
    runtime.onDraining(draining)
    runtime.onData(tail)
    runtime.onExit(callback)
    runtime.start(spawnArgs)

    pty._boundClose = true
    expect(draining).toHaveBeenCalledOnce()
    expect(proof).toHaveBeenCalledOnce()
    physical()
    const closed = runtime.kill()
    await Promise.resolve()
    expect(runtime.isRunning).toBe(true)
    expect(callback).not.toHaveBeenCalled()
    pty.emit('tail')
    expect(tail).toHaveBeenCalledWith('tail')
    pty.exit()
    await closed
    expect(callback).toHaveBeenCalledOnce()
    expect(proof).toHaveBeenCalledOnce()
  })

  it('bounds missing public exit after proof and keeps a late POSIX exit from retiring the owner', async () => {
    vi.useFakeTimers()
    const { spawn, spawns } = fakeSpawn()
    const runtime = new AgentRuntime({
      spawnPty: spawn,
      superviseGroup: () => ({
        drain: () => new Promise((resolve) => setTimeout(resolve, 12_000)),
      }),
    })
    const callback = vi.fn()
    runtime.onExit(callback)
    runtime.start(spawnArgs)
    const stop = runtime.kill()
    const observed = vi.fn()
    void stop.catch(observed)
    try {
      await vi.advanceTimersByTimeAsync(16_999)
      expect(observed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(observed).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/did not report process exit/) }),
      )
      spawns[0]!.pty.exit()
      expect(callback).not.toHaveBeenCalled()
      expect(runtime.isRunning).toBe(true)
      expect(runtime.kill()).toBe(stop)
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds a stuck exit callback only after proof and public exit', async () => {
    vi.useFakeTimers()
    const { spawn, spawns } = fakeSpawn()
    const runtime = new AgentRuntime({
      spawnPty: spawn,
      superviseGroup: () => ({
        drain: () => new Promise((resolve) => setTimeout(resolve, 12_000)),
      }),
    })
    const callback = vi.fn(() => new Promise<void>(() => {}))
    runtime.onExit(callback)
    runtime.start(spawnArgs)
    const stop = runtime.kill().catch((error: unknown) => error)
    const observed = vi.fn()
    void stop.then(observed)
    spawns[0]!.pty.exit()
    try {
      await vi.advanceTimersByTimeAsync(11_999)
      expect(callback).not.toHaveBeenCalled()
      expect(observed).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(5_001)
      expect(callback).toHaveBeenCalledOnce()
      expect(observed).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/exit callbacks.*timed out/i) }),
      )
      await expect(runtime.kill()).rejects.toBe(await stop)
      expect(runtime.isRunning).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects a second start while running, and forwards writes/resizes', () => {
    const { spawn, spawns } = fakeSpawn()
    const runtime = new AgentRuntime({ spawnPty: spawn })
    runtime.start(spawnArgs)
    expect(() => runtime.start(spawnArgs)).toThrow(/already running/i)

    runtime.write('hi\r')
    runtime.resize(120, 40)
    runtime.resize(0, -5)
    expect(spawns[0]!.pty.writes).toEqual(['hi\r'])
    expect(spawns[0]!.pty.resizes).toEqual([
      [120, 40],
      [1, 1],
    ])
  })

  it('a cooperative child dies on SIGTERM alone', async () => {
    const { spawn, spawns } = fakeSpawn(NO_SUCH_PID)
    const runtime = new AgentRuntime({
      platform: 'linux',
      spawnPty: spawn,
      killGraceMs: 50,
      probePid: probes.alive,
    })
    runtime.start(spawnArgs)
    const pty = spawns[0]!.pty
    const killed = runtime.kill()
    pty.exit(0)
    await killed
    expect(pty.kills).toEqual(['SIGTERM'])
    expect(runtime.isRunning).toBe(false)
  })

  it('a stubborn child escalates to SIGKILL after the grace period', async () => {
    const { spawn, spawns } = fakeSpawn(NO_SUCH_PID)
    const runtime = new AgentRuntime({
      platform: 'linux',
      spawnPty: spawn,
      killGraceMs: 30,
      killBackstopMs: 200,
      probePid: probes.alive,
    })
    runtime.start(spawnArgs)
    const pty = spawns[0]!.pty
    const killed = runtime.kill()
    await new Promise((r) => setTimeout(r, 80))
    expect(pty.kills).toEqual(['SIGTERM', 'SIGKILL'])
    pty.exit(137)
    await killed
    expect(runtime.isRunning).toBe(false)
  })

  it('killing a dead runtime is a no-op (before start and after exit)', async () => {
    const { spawn, spawns } = fakeSpawn(NO_SUCH_PID)
    const runtime = new AgentRuntime({
      platform: 'linux',
      spawnPty: spawn,
      killGraceMs: 30,
      probePid: probes.alive,
    })
    await runtime.kill()
    expect(spawns).toHaveLength(0)

    runtime.start(spawnArgs)
    spawns[0]!.pty.exit(0)
    expect(runtime.isRunning).toBe(false)
    await runtime.kill()
    expect(spawns[0]!.pty.kills).toEqual([])
  })

  it('signals the group only when the pid still leads its own group', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      const { spawn, spawns } = fakeSpawn(4242)
      const runtime = new AgentRuntime({
        platform: 'linux',
        spawnPty: spawn,
        killGraceMs: 50,
        probePid: probes.leader,
      })
      runtime.start(spawnArgs)
      const pty = spawns[0]!.pty
      const killed = runtime.kill()
      pty.exit(0)
      await killed
      expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGTERM')
      expect(pty.kills).toEqual([])
    } finally {
      killSpy.mockRestore()
    }
  })

  it('never signals a pid the OS has already reaped', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    try {
      const { spawn, spawns } = fakeSpawn(4242)
      const runtime = new AgentRuntime({
        platform: 'linux',
        spawnPty: spawn,
        killGraceMs: 20,
        killBackstopMs: 200,
        probePid: probes.gone,
      })
      runtime.start(spawnArgs)
      const pty = spawns[0]!.pty
      const killed = runtime.kill()
      await new Promise((r) => setTimeout(r, 60))
      expect(killSpy).not.toHaveBeenCalled()
      expect(pty.kills).toEqual([])
      pty.exit(0)
      await killed
    } finally {
      killSpy.mockRestore()
    }
  })
})

describe('defaultProbePid', () => {
  it('refuses pid 0, pid 1 and anything that is not a real pid', () => {
    expect(defaultProbePid(0)).toBe('gone')
    expect(defaultProbePid(1)).toBe('gone')
    expect(defaultProbePid(-5)).toBe('gone')
    expect(defaultProbePid(1.5)).toBe('gone')
  })

  it('says gone for a pid that does not exist', () => {
    expect(defaultProbePid(NO_SUCH_PID)).toBe('gone')
    expect(defaultProbePid(NO_SUCH_PID, 'win32')).toBe('gone')
  })

  it.skipIf(process.platform === 'win32')(
    'identifies an owned group leader and its live follower',
    async () => {
      const ledger = await posixFixtureLedger('holi-runtime-probe-')
      let child: ReturnType<typeof spawnOwnedProgram> | undefined
      let closed: Promise<void> | undefined
      const failures: unknown[] = []
      let group: number | undefined
      try {
        const control = join(ledger.root, randomUUID())
        child = spawnOwnedProgram('sh', ['-c', 'while :; do sleep 60; done & echo $!; wait'], {
          detached: true,
          posixGroupLease: true,
          ownershipRecordPath: control,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
        group = ledger.record(child)
        closed = new Promise<void>((resolve) => child!.once('close', () => resolve()))
        const ancestry = ledger.retain(
          group,
          () => child![ownedProcessDrain]!.drain(),
          closed,
          control,
        )
        child.once('spawn', ancestry)
        const followerPid = await new Promise<number>((resolve, reject) => {
          let output = ''
          child!.stdout!.on('data', (data: Buffer) => {
            output += data.toString()
            if (!output.includes('\n')) return
            const pid = Number(output.trim())
            if (Number.isInteger(pid) && pid > 1) resolve(pid)
          })
          child!.once('error', reject)
          child!.once('close', (code) =>
            reject(new Error(`fixture closed before readiness (${code})`)),
          )
        })
        const leaderPid = child.pid
        if (!leaderPid) throw new Error('fixture process did not start')
        const rows = execFileSync('ps', ['-axo', 'pid=', '-o', 'pgid='], { encoding: 'utf8' })
          .split('\n')
          .map((line) => line.trim().split(/\s+/).map(Number))
        const members = rows
          .filter((row) => row.length === 2 && row[1] === leaderPid)
          .map(([pid]) => pid!)
        expect(members).toContain(leaderPid)
        expect(members).toContain(followerPid)
        expect(defaultProbePid(leaderPid)).toBe('group-leader')
        expect(defaultProbePid(followerPid)).toBe('alive')
      } catch (error) {
        failures.push(error)
      } finally {
        try {
          await ledger.reap()
          if (closed) await closed
          if (group !== undefined) kernelGroupAbsent(group)
          await ledger.remove()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length) throw new AggregateError(failures, 'PID probe fixture failed')
    },
  )
})
