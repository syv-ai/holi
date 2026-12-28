import { SCRATCHPAD_GUIDANCE } from '../shared/scratchpad-guidance'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NO_TOOLS, type PiRpcOptions } from '../main/pi/rpc'
import { createPiBackground } from '../main/pi/background'
import { createManagedTurnBrackets, createTurnCoordinator } from '../main/host/turn-coordinator'
import { openTurnLog } from '../main/host/turn-log'
import { buildPiEnv } from '../main/pi/env'
import { activationOwnership } from '../main/host/ownership'
import { agentCapabilities } from '../main/host/capabilities'
import { admitAgentSessions, createOwnedOperationTracker } from '../main/host/session-admission'
import { createCommunityAgentDelegation } from '../../community/main/agent-delegation'
import type { PrivateRouteHandler } from '../../../main/plugin-api'
import type { CapabilityContext } from '../../../main/capabilities/registry'
import { inspectPosixOwnership, JOB_ENV, ownedProcessDrain } from '../../../main/plugin-api'
import { posixFixtureLedger } from '../../../../test/fixtures/posix-fixture-ledger'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'

type PiChild = ReturnType<NonNullable<PiRpcOptions['spawn']>>

function fake(autoClose = true, autoStats = true) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const commands: Record<string, unknown>[] = []
  stdin.on('data', (data: Buffer) => {
    for (const line of data.toString().trim().split('\n')) {
      if (!line) continue
      const command = JSON.parse(line) as { type: string; id: string }
      commands.push(command)
      if (command.type === 'get_session_stats' && autoStats) {
        queueMicrotask(() =>
          stdout.write(
            JSON.stringify({
              id: command.id,
              type: 'response',
              command: 'get_session_stats',
              success: true,
              data: {
                tokens: { input: 12, output: 8, total: 20 },
                cost: 0.04,
                contextUsage: { percent: 13 },
              },
            }) + '\n',
          ),
        )
      }
    }
  })
  let onExit: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined
  let onClose: ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined
  let killed = false
  let exited = false
  const exit = (code: number | null, signal: NodeJS.Signals | null) => {
    exited = true
    onExit?.(code, signal)
  }
  function closeWithOutput(code: number | null, signal: NodeJS.Signals | null) {
    if (stdout.readableEnded || stdout.destroyed) onClose?.(code, signal)
    else {
      stdout.once('end', () => onClose?.(code, signal))
      stdout.end()
    }
  }
  const child: PiChild = {
    [ownedProcessDrain]: {
      drain: async () => {
        if (!exited) child.kill()
      },
    },
    stdin,
    stdout,
    stderr,
    once(event, listener) {
      if (event === 'exit') onExit = listener as typeof onExit
      else if (event === 'close') onClose = listener as typeof onClose
      return this
    },
    kill() {
      killed = true
      exit(null, 'SIGTERM')
      if (autoClose) closeWithOutput(null, 'SIGTERM')
      return true
    },
  }
  return {
    child,
    stdout,
    commands,
    exit: () => {
      exit(0, null)
      closeWithOutput(0, null)
    },
    rootExit: () => exit(0, null),
    close: () => closeWithOutput(null, null),
    childCloseOnly: () => onClose?.(null, null),
    wasKilled: () => killed,
    dispose() {
      stdin.destroy()
      stdout.destroy()
      stderr.destroy()
    },
  }
}

vi.mock('node:fs', { spy: true })

afterEach(() => vi.useRealTimers())

describe('Pi report-token environment', () => {
  it('replaces an inherited token only for the run that receives one', () => {
    expect(
      buildPiEnv({ HOLI_REPORT_TOKEN: 'parent' }, { job: 'r1', reportToken: 'a'.repeat(64) }),
    ).toMatchObject({ HOLI_REPORT_TOKEN: 'a'.repeat(64) })
    expect(buildPiEnv({ HOLI_REPORT_TOKEN: 'parent' }, { job: 'r2' })).not.toHaveProperty(
      'HOLI_REPORT_TOKEN',
    )
  })
})

function piOwnership() {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'holi-pi-ownership-')))
  const vault = { root: data, remote: 'fixture/pi-ownership' }
  const controller = new AbortController()
  const registry = activationOwnership(data, vault, controller.signal)!
  registry.recover('pi')
  const key = createHash('sha256')
    .update(JSON.stringify([vault.remote, data]))
    .digest('hex')
  const parent = join(data, 'agent-ownership', key, 'pi')
  return {
    controller,
    registry,
    vault,
    entries: () => readdirSync(parent).map((entry) => join(parent, entry)),
    recover: () => activationOwnership(data, vault, new AbortController().signal)!.recover('pi'),
    remove() {
      rmSync(data, { recursive: true, force: true })
      expect(existsSync(data)).toBe(false)
    },
  }
}

describe.skipIf(process.platform === 'win32')('Pi durable ownership', () => {
  it.each(['success', 'settleCaller', 'retire'] as const)(
    'joins history and both durable operations before publishing an exiting result (%s)',
    async (mode) => {
      const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
      vi.useFakeTimers()
      const scope = piOwnership()
      const rpc = fake(false)
      const drain = vi.fn(async () => {})
      const original = new Error(`failed to ${mode}`)
      let finishHistory!: () => void
      const history = new Promise<void>((resolve) => {
        finishHistory = resolve
      })
      const bracket = vi.fn((_id, edge) => (edge === 'end' ? history : undefined))
      const observations: unknown[] = []
      const published: string[] = []
      let id = ''
      const manager = createPiBackground({
        bin: () => 'fixture-pi',
        bracket,
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        changed() {
          if (manager.sessions()[0]?.outcome === 'completed') published.push(manager.reply(id)!)
        },
        allocateOwnership(runId, proof) {
          const record = scope.registry.allocate('pi', runId, proof)
          return {
            ...record,
            settleCaller() {
              observations.push(['settleCaller', manager.sessions()[0]?.outcome, manager.reply(id)])
              if (mode === 'settleCaller') throw original
              record.settleCaller()
            },
            retire() {
              observations.push(['retire', manager.sessions()[0]?.outcome, manager.reply(id)])
              record.retire()
            },
          }
        },
      })
      manager.setVault(scope.vault.remote, scope.vault.root)
      try {
        const run = await manager.launch({ name: 'x', prompt: 'go' })
        if (!run.ok) throw new Error(run.message)
        id = run.sessionId
        const [entry] = scope.entries()
        const retired = `${entry}.retired`
        if (mode === 'retire') {
          vi.mocked(rmSync).mockImplementation((path, options) => {
            if (path === retired) throw original
            fs.rmSync(path, options)
          })
        }
        rpc.rootExit()
        rpc.stdout.write(
          '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"staged"}}\n',
        )
        rpc.stdout.end('{"type":"agent_settled"}')
        await tick()
        rpc.close()
        await vi.advanceTimersByTimeAsync(0)
        expect(bracket).toHaveBeenCalledWith(id, 'end')
        expect(observations).toEqual([])
        expect(manager.reply(id)).toBeNull()
        expect(manager.sessions()[0]?.outcome).toBeUndefined()
        finishHistory()
        await vi.advanceTimersByTimeAsync(0)
        expect(observations).toEqual([
          ['settleCaller', undefined, null],
          ...(mode === 'settleCaller' ? [] : [['retire', undefined, null]]),
        ])
        if (mode === 'success') {
          expect(manager.reply(id)).toBe('staged')
          expect(published).toEqual(['staged'])
          expect(scope.entries()).toEqual([])
          drain.mockClear()
          await vi.advanceTimersByTimeAsync(30_000)
          expect(drain).not.toHaveBeenCalled()
          expect(manager.sessions()).toEqual([])
          await manager.leave()
        } else {
          expect(published).toEqual([])
          expect(manager.reply(id)).toBeNull()
          expect(manager.sessions()[0]?.outcome).not.toBe('completed')
          const retained = mode === 'retire' ? retired : entry!
          expect(scope.entries()).toEqual([retained])
          expect(readFileSync(join(retained, 'failed'), 'utf8')).toContain(String(original))
          expect(existsSync(join(retained, 'caller-settled'))).toBe(mode === 'retire')
          await expect(manager.stop(id)).rejects.toBe(original)
          await expect(manager.stop(id)).rejects.toBe(original)
          await expect(manager.leave()).rejects.toBe(original)
          expect(scope.recover).toThrow(`Caller failure: ${String(original)}`)
        }
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        finishHistory()
        rpc.close()
        try {
          await manager.leave().catch(() => {})
        } finally {
          vi.mocked(rmSync).mockRestore()
          rpc.dispose()
          scope.remove()
        }
      }
    },
  )

  it.each(['exit', 'deadline', 'stop', 'leave'] as const)(
    'joins EOF during pending live history with %s',
    async (mode) => {
      vi.useFakeTimers()
      const scope = piOwnership()
      const rpc = fake(false)
      let finishPhysical!: () => void
      const physical = new Promise<void>((resolve) => {
        finishPhysical = resolve
      })
      const drain = vi.fn(() => physical)
      let finishHistory!: () => void
      const history = new Promise<void>((resolve) => {
        finishHistory = resolve
      })
      const bracket = vi.fn((_id, edge) => (edge === 'end' ? history : undefined))
      const manager = createPiBackground({
        bin: () => 'fixture-pi',
        allocateOwnership: (id, proof) => scope.registry.allocate('pi', id, proof),
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        bracket,
        changed() {},
      })
      manager.setVault(scope.vault.remote, scope.vault.root)
      try {
        const result = await manager.launch({ name: 'x', prompt: 'go', keep: true })
        if (!result.ok) throw new Error(result.message)
        const id = result.sessionId
        const [entry] = scope.entries()
        rpc.stdout.write('{"type":"agent_settled"}\n')
        await vi.advanceTimersByTimeAsync(0)
        expect(bracket).toHaveBeenCalledWith(id, 'end')
        expect(manager.reply(id)).toBeNull()
        rpc.stdout.end('\t  ')
        await tick()
        await vi.advanceTimersByTimeAsync(4999)
        expect(drain).not.toHaveBeenCalled()
        const removed =
          mode === 'stop' ? manager.stop(id) : mode === 'leave' ? manager.leave() : undefined
        if (mode === 'deadline') {
          await vi.advanceTimersByTimeAsync(1)
          expect(readFileSync(join(entry!, 'failed'), 'utf8')).toContain('waiting for root exit')
        } else if (mode === 'exit') rpc.rootExit()
        expect(drain).toHaveBeenCalledOnce()
        finishHistory()
        await vi.advanceTimersByTimeAsync(0)
        expect(manager.reply(id)).toBeNull()
        const outcome = vi.fn()
        if (removed) void removed.then(outcome, outcome)
        await vi.advanceTimersByTimeAsync(14_999)
        expect(outcome).not.toHaveBeenCalled()
        expect(manager.reply(id)).toBeNull()
        expect(scope.entries()).toEqual([entry])
        if (mode === 'deadline') {
          const stop = manager.stop(id)
          void stop.then(outcome, outcome)
          await vi.advanceTimersByTimeAsync(0)
          expect(outcome).not.toHaveBeenCalled()
          finishPhysical()
          const cause: unknown = await stop.catch((error: unknown) => error)
          expect(cause).toMatchObject({ message: expect.stringContaining('waiting for root exit') })
          await expect(manager.stop(id)).rejects.toBe(cause)
          await expect(manager.leave()).rejects.toBe(cause)
          expect(scope.recover).toThrow(`Caller failure: ${String(cause)}`)
        } else {
          rpc.close()
          finishPhysical()
          await removed
          await vi.advanceTimersByTimeAsync(0)
          expect(manager.reply(id)).toBe(mode === 'exit' ? '' : null)
          expect(scope.entries()).toEqual([])
        }
        expect(drain).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        finishHistory()
        finishPhysical()
        rpc.close()
        try {
          await manager.leave().catch(() => {})
        } finally {
          rpc.dispose()
          scope.remove()
        }
      }
    },
  )

  it.each(['expiry', 'leave'] as const)(
    'retires after full settlement, before %s can touch a reused PID',
    async (route) => {
      vi.useFakeTimers()
      const scope = piOwnership()
      const rpc = fake(false, route === 'leave')
      const osProbe = vi.fn()
      const osSignal = vi.fn()
      const drain = vi.fn(async () => {
        osProbe()
        osSignal()
      })
      let finish!: () => void
      const end = new Promise<void>((resolve) => {
        finish = resolve
      })
      const bracket = vi.fn((_id, edge) => (edge === 'end' ? end : undefined))
      const manager = createPiBackground({
        activationSignal: scope.controller.signal,
        bin: () => 'fixture-pi',
        allocateOwnership: (id, proof) => scope.registry.allocate('pi', id, proof),
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        bracket,
        changed: () => {},
      })
      manager.setVault(scope.vault.remote, scope.vault.root)
      try {
        const run = await manager.launch({ name: 'x', prompt: 'go' })
        if (!run.ok) throw new Error(run.message)
        const [entry] = scope.entries()
        expect(entry).toBeDefined()
        expect(readFileSync(join(entry!, 'link'), 'utf8')).toContain(`explicit ${run.sessionId}\n`)
        const outcome = '{"type":"agent_settled"}\n'
        if (route === 'leave') {
          rpc.stdout.write(outcome)
          await vi.advanceTimersByTimeAsync(0)
          expect(bracket).toHaveBeenCalledWith(run.sessionId, 'end')
          rpc.rootExit()
          finish()
        } else {
          rpc.rootExit()
          rpc.stdout.write(outcome)
        }
        await vi.advanceTimersByTimeAsync(0)
        expect(drain).toHaveBeenCalledOnce()
        expect(scope.entries()).toEqual([entry])
        expect(manager.reply(run.sessionId)).toBeNull()
        if (route === 'expiry') expect(bracket).not.toHaveBeenCalledWith(run.sessionId, 'end')

        rpc.stdout.end()
        await tick()
        expect(scope.entries()).toEqual([entry])
        if (route === 'expiry') expect(bracket).not.toHaveBeenCalledWith(run.sessionId, 'end')
        rpc.close()
        if (route === 'expiry') {
          await vi.advanceTimersByTimeAsync(0)
          expect(bracket).toHaveBeenCalledWith(run.sessionId, 'end')
          expect(scope.entries()).toEqual([entry])
          expect(manager.reply(run.sessionId)).toBeNull()
          finish()
        }
        await vi.advanceTimersByTimeAsync(0)
        expect(manager.reply(run.sessionId)).toBe('')
        expect(scope.entries()).toEqual([])
        expect(manager.sessions()).toMatchObject([{ id: run.sessionId, outcome: 'completed' }])

        osProbe.mockClear()
        osSignal.mockClear()
        if (route === 'expiry') await vi.advanceTimersByTimeAsync(30_000)
        scope.controller.abort()
        await manager.leave()
        scope.recover()
        expect(manager.sessions()).toEqual([])
        expect(drain).toHaveBeenCalledOnce()
        expect(osProbe).not.toHaveBeenCalled()
        expect(osSignal).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        finish()
        rpc.close()
        try {
          await manager.leave()
        } finally {
          rpc.dispose()
          scope.remove()
        }
      }
    },
  )

  it.each(['stdout-close', 'stdout-error', 'finalizer'] as const)(
    'retains the first %s failure and prevents cold activation',
    async (mode) => {
      vi.useFakeTimers()
      const scope = piOwnership()
      const rpc = fake(false, false)
      let finishPhysical!: () => void
      let failPhysical!: (error: Error) => void
      const physical = new Promise<void>((resolve, reject) => {
        finishPhysical = resolve
        failPhysical = reject
      })
      const drain = vi.fn(() => physical)
      let failFinalizer!: (error: Error) => void
      const finalizer = new Promise<void>((_resolve, reject) => {
        failFinalizer = reject
      })
      void finalizer.catch(() => {})
      const bracket = vi.fn((_id, edge) => (edge === 'end' ? finalizer : undefined))
      const manager = createPiBackground({
        activationSignal: scope.controller.signal,
        bin: () => 'fixture-pi',
        allocateOwnership: (id, proof) => scope.registry.allocate('pi', id, proof),
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        bracket,
        changed: () => {},
      })
      manager.setVault(scope.vault.remote, scope.vault.root)
      const original = new Error('stdout broke before EOF')
      try {
        const run = await manager.launch({ name: 'x', prompt: 'go' })
        if (!run.ok) throw new Error(run.message)
        const [entry] = scope.entries()
        expect(entry).toBeDefined()
        const failed = join(entry!, 'failed')
        rpc.rootExit()
        rpc.stdout.write('{"type":"agent_settled"}\n')
        if (mode !== 'finalizer') {
          rpc.stdout.destroy(mode === 'stdout-error' ? original : undefined)
          await tick()
          expect(readFileSync(failed, 'utf8')).toContain(
            mode === 'stdout-error' ? String(original) : 'Pi RPC stdout closed before end.',
          )
          if (mode === 'stdout-error') failPhysical(new Error('later physical rejection'))
          else finishPhysical()
        } else {
          finishPhysical()
          rpc.close()
          await tick()
          await vi.advanceTimersByTimeAsync(4999)
          expect(existsSync(failed)).toBe(false)
          expect(bracket).toHaveBeenCalledWith(run.sessionId, 'end')
          await vi.advanceTimersByTimeAsync(1)
        }
        expect(manager.reply(run.sessionId)).toBeNull()
        const stopping = manager.stop(run.sessionId)
        if (mode === 'stdout-error') await expect(stopping).rejects.toBe(original)
        else if (mode === 'stdout-close')
          await expect(stopping).rejects.toThrow(/stdout closed before end/)
        else await expect(stopping).rejects.toThrow('Pi turn finalization timed out.')
        const failure: unknown = await stopping.catch((error: unknown) => error)
        failFinalizer(new Error('later finalizer rejection'))
        await vi.advanceTimersByTimeAsync(0)
        expect(manager.reply(run.sessionId)).toBeNull()
        expect(scope.entries()).toEqual([entry])
        expect(readFileSync(failed, 'utf8')).toContain(String(failure))
        expect(readFileSync(failed, 'utf8')).not.toContain('later finalizer rejection')
        expect(manager.sessions()).toMatchObject([{ id: run.sessionId }])
        await expect(manager.stop(run.sessionId)).rejects.toBe(failure)
        scope.controller.abort()
        await expect(manager.leave()).rejects.toBe(failure)
        expect(scope.recover).toThrow(`Caller failure: ${String(failure)}`)
        expect(drain).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        finishPhysical()
        failFinalizer(new Error('fixture cleanup'))
        rpc.close()
        try {
          await manager.leave().catch(() => {})
        } finally {
          rpc.dispose()
          scope.remove()
        }
      }
    },
  )

  it('still closes native admission if it cannot record the caller phase', async () => {
    const scope = piOwnership()
    const rpc = fake()
    const nativeDrain = rpc.child[ownedProcessDrain]!.drain
    const drain = vi.fn(async () => {
      const [entry] = scope.entries()
      expect(existsSync(join(entry!, 'failed'))).toBe(true)
      await nativeDrain()
    })
    rpc.child[ownedProcessDrain] = { drain }
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => rpc.child,
      bracket: vi.fn(),
      changed() {},
      allocateOwnership: (id, proof) => scope.registry.allocate('pi', id, proof),
    })
    manager.setVault(scope.vault.remote, scope.vault.root)
    try {
      const result = await manager.launch({ name: 'failed journal', prompt: 'go' })
      if (!result.ok) throw new Error(result.message)
      const [entry] = scope.entries()
      writeFileSync(join(entry!, 'caller-finalizing.tmp'), 'partial write', { mode: 0o600 })
      const stop = manager.stop(result.sessionId)
      expect(drain).toHaveBeenCalledOnce()
      const cause: unknown = await stop.catch((error: unknown) => error)
      expect(cause).toMatchObject({ code: 'EEXIST' })
      expect(rpc.wasKilled()).toBe(true)
      await expect(manager.stop(result.sessionId)).rejects.toBe(cause)
      await expect(manager.leave()).rejects.toBe(cause)
      expect(existsSync(join(entry!, 'caller-settled'))).toBe(false)
      expect(scope.recover).toThrow(/retaining/i)
    } finally {
      await manager.leave().catch(() => {})
      rpc.dispose()
      scope.remove()
    }
  })

  it('retires verified pre-native refusal only after cleanup proves non-launch', async () => {
    const scope = piOwnership()
    const kill = vi.spyOn(process, 'kill')
    const nonLaunch = vi.fn()
    const manager = createPiBackground({
      activationSignal: scope.controller.signal,
      bin: () => '',
      allocateOwnership: (id, proof) => {
        const record = scope.registry.allocate('pi', id, proof)
        expect(existsSync(record.ownershipRecordPath!)).toBe(false)
        return {
          ...record,
          nonLaunch() {
            expect(inspectPosixOwnership(record.ownershipRecordPath!)).toEqual({
              state: 'confirmed',
              proof: 'settled',
            })
            record.nonLaunch()
            nonLaunch()
          },
        }
      },
      bracket: vi.fn(),
      changed: () => {},
    })
    manager.setVault(scope.vault.remote, scope.vault.root)
    try {
      await expect(manager.launch({ name: 'x', prompt: 'go' })).resolves.toMatchObject({
        ok: false,
        message: expect.stringMatching(/file.*empty/),
      })
      expect(nonLaunch).toHaveBeenCalledOnce()
      expect(scope.entries()).toEqual([])
      scope.controller.abort()
      await manager.leave()
      scope.recover()
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
      try {
        await manager.leave()
      } finally {
        scope.remove()
      }
    }
  })

  it('durably fails an ambiguous native throw before joining its cleanup', async () => {
    const scope = piOwnership()
    let finish!: () => void
    const cleanup = new Promise<void>((resolve) => {
      finish = resolve
    })
    const original = Object.assign(new Error('unknown after fork'), { code: 'ENOENT', cleanup })
    const manager = createPiBackground({
      activationSignal: scope.controller.signal,
      bin: () => 'fixture-pi',
      allocateOwnership: (id, proof) => scope.registry.allocate('pi', id, proof),
      spawn: () => {
        const [entry] = scope.entries()
        expect(readFileSync(join(entry!, 'link'), 'utf8')).toContain('explicit ')
        throw original
      },
      bracket: vi.fn(),
      changed: () => {},
    })
    manager.setVault(scope.vault.remote, scope.vault.root)
    try {
      const launch = manager.launch({ name: 'x', prompt: 'go' })
      void launch.catch(() => {})
      scope.controller.abort()
      const left = vi.fn()
      void manager.leave().then(left, left)
      await tick()
      const [entry] = scope.entries()
      expect(readFileSync(join(entry!, 'failed'), 'utf8')).toContain(String(original))
      expect(existsSync(join(entry!, 'nonlaunch'))).toBe(false)
      expect(left).not.toHaveBeenCalled()
      finish()
      await expect(launch).rejects.toBe(original)
      await expect(manager.leave()).rejects.toBe(original)
      expect(scope.recover).toThrow(`Caller failure: ${String(original)}`)
    } finally {
      finish()
      try {
        await manager.leave().catch(() => {})
      } finally {
        scope.remove()
      }
    }
  })
})

describe('Pi background runs', () => {
  it('keeps Claude as the default launch provider and dispatches explicit Pi launches', async () => {
    const calls: string[] = []
    const table = agentCapabilities({
      presentationLease: () => () => true,
      sessions: {
        launch: async () => {
          calls.push('claude')
          return { ok: true, sessionId: 'claude' }
        },
      } as never,
      own: {} as never,
      jobs: { has: () => false, sessions: () => [] } as never,
      fenced: {} as never,
      startedFor: { read: async () => null, write: async () => {} },
      defaultProvider: async () => 'claude',
      providers: [
        { id: 'claude', installed: () => true },
        { id: 'pi', installed: () => true },
      ] as never,
      terminals: {} as never,
      liveRemote: () => 'owner/vault',
      commitNow: async () => {},
      pi: {
        stopOwned: async (id) => (id === 'pi' ? { ok: true } : null),
        sessions: () => [],
        ran: () => false,
        launch: async () => {
          calls.push('pi')
          return { ok: true, sessionId: 'pi' }
        },
        message: async () => {},
        reply: () => null,
      },
    })
    const ctx = { remote: 'owner/vault' } as CapabilityContext
    const launch = table['agent.launch'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: unknown): Promise<unknown>
    }
    await launch.run(ctx, launch.params({ name: 'default', prompt: 'go' }))
    await launch.run(ctx, launch.params({ name: 'pi', prompt: 'go', provider: 'pi' }))
    await expect(
      launch.run(ctx, launch.params({ name: 'codex', prompt: 'go', provider: 'codex' })),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Codex cannot run unattended jobs in Holi yet.',
    })
    expect(calls).toEqual(['claude', 'pi'])
  })
  it('hands no Pi run to another agent, also once it has left the list', async () => {
    const opened: unknown[] = []
    const handed: string[] = []
    const table = agentCapabilities({
      startedFor: { read: async () => null, write: async () => {} },
      presentationLease: () => () => true,
      sessions: {
        open: async (args: unknown) => (opened.push(args), { ok: true, terminalId: 't1' }),
        respawn: async (id: string) => (handed.push(`respawn ${id}`), { ok: true }),
        duplicate: async (id: string) => (handed.push(`duplicate ${id}`), { ok: true }),
        message: async (id: string) => void handed.push(`message ${id}`),
      } as never,
      own: { has: () => false, hasPast: async () => false } as never,
      jobs: { has: () => false, sessions: () => [] } as never,
      fenced: {} as never,
      defaultProvider: async () => 'pi',
      providers: [] as never,
      terminals: {} as never,
      liveRemote: () => 'owner/vault',
      commitNow: async () => {},
      pi: {
        stopOwned: async () => null,
        sessions: () => [],
        ran: (id: string) => id === 'aaaa1111',
        launch: async () => ({ ok: false as const, message: '' }),
        message: async () => {
          throw new Error('no running Pi session')
        },
        reply: () => null,
      },
    })
    const open = table['agent.open'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: never): Promise<unknown>
    }
    const respawn = table['agent.respawn'] as typeof open
    const duplicate = table['agent.duplicate'] as typeof open
    const message = table['agent.message'] as typeof open
    const ctx = { remote: 'owner/vault' } as CapabilityContext
    expect(await open.run(ctx, open.params({ attach: 'aaaa1111' }) as never)).toMatchObject({
      ok: false,
    })
    expect(opened).toEqual([])
    expect(await open.run(ctx, open.params({ attach: 'bbbb2222' }) as never)).toMatchObject({
      ok: true,
    })
    expect(opened).toEqual([{ attach: 'bbbb2222' }])

    const hand = (id: string) => [
      respawn.run(ctx, respawn.params({ id }) as never),
      duplicate.run(ctx, duplicate.params({ id }) as never),
      message.run(ctx, message.params({ session: id, text: 'go on' }) as never),
    ]
    expect(await Promise.allSettled(hand('aaaa1111'))).toMatchObject([
      { value: { ok: false } },
      { value: { ok: false } },
      { status: 'rejected' },
    ])
    expect(handed).toEqual([])
    await Promise.all(hand('bbbb2222'))
    expect(handed.sort()).toEqual(['duplicate bbbb2222', 'message bbbb2222', 'respawn bbbb2222'])
  })

  it('refuses TUI attach, restart, and duplicate for managed Pi sessions', async () => {
    const pi = {
      stopOwned: async (id: string) => (id === 'pi123456' ? { ok: true as const } : null),
      sessions: () => [
        { id: 'pi123456', provider: 'pi' as const, name: 'run', state: 'working' as const },
      ],
      ran: (id: string) => id === 'pi123456',
      launch: async () => ({ ok: true as const, sessionId: 'pi123456' }),
      message: async () => {},
      reply: () => null,
    }
    const table = agentCapabilities({
      presentationLease: () => () => true,
      sessions: {
        open: async () => ({ ok: true }),
        respawn: async () => ({ ok: true }),
        duplicate: async () => ({ ok: true }),
      } as never,
      own: { has: () => false } as never,
      jobs: { has: () => false, sessions: () => [] } as never,
      fenced: {} as never,
      startedFor: { read: async () => null, write: async () => {} },
      defaultProvider: async () => 'claude',
      providers: [] as never,
      terminals: {} as never,
      liveRemote: () => 'owner/vault',
      commitNow: async () => {},
      pi,
    })
    const ctx = { remote: 'owner/vault' } as CapabilityContext
    const open = table['agent.open'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: never): Promise<unknown>
    }
    const respawn = table['agent.respawn'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: never): Promise<unknown>
    }
    const duplicate = table['agent.duplicate'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: never): Promise<unknown>
    }
    await expect(
      open.run(ctx, open.params({ attach: 'pi123456' }) as never),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Pi background sessions have no TUI to attach to.',
    })
    await expect(
      respawn.run(ctx, respawn.params({ id: 'pi123456' }) as never),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Pi background sessions cannot be restarted from a TUI.',
    })
    await expect(
      duplicate.run(ctx, duplicate.params({ id: 'pi123456' }) as never),
    ).resolves.toMatchObject({
      ok: false,
      message: 'Pi background sessions cannot be duplicated from a TUI.',
    })
  })

  it('launches one managed RPC job, brackets turns, delivers follow-ups and stops', async () => {
    const rpc = fake()
    const brackets: string[] = []
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: (_bin, args, options) => {
        expect(args).toEqual([
          '--mode',
          'rpc',
          '--append-system-prompt',
          'System direction',
          '--append-system-prompt',
          SCRATCHPAD_GUIDANCE,
        ])
        expect(options.cwd).toBe('/vault')
        return rpc.child
      },
      bracket: (_id, edge) => brackets.push(edge),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({
      name: 'Review',
      prompt: 'Review this',
      model: 'provider/test-model',
      system: 'System direction',
    })
    expect(launched.ok).toBe(true)
    if (!launched.ok) throw new Error(launched.message)
    const id = launched.sessionId
    expect(manager.sessions()).toMatchObject([
      { id, provider: 'pi', name: 'Review', state: 'working' },
    ])
    expect(rpc.commands.map((command) => command.type)).toEqual(['set_model'])
    expect(rpc.commands[0]).toMatchObject({ provider: 'provider', modelId: 'test-model' })
    rpc.stdout.write(
      `{"type":"response","id":"${rpc.commands[0]!.id}","command":"set_model","success":true}\n`,
    )
    expect(rpc.commands.at(-1)).toMatchObject({ type: 'prompt', message: 'Review this' })
    rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
    await new Promise((resolve) => setImmediate(resolve))
    expect(manager.sessions()).toMatchObject([
      {
        id,
        state: 'idle',
        usage: { input: 12, output: 8, total: 20, cost: 0.04 },
        contextPercent: 13,
      },
    ])
    rpc.exit()
    await expect(manager.message(id, 'Follow up')).rejects.toThrow(/process exited/)
    await expect(manager.stop(id)).resolves.toMatchObject({ ok: false })
    await manager.leave()
    expect(brackets).toEqual(['begin', 'end'])
    expect(manager.sessions()).toEqual([])
  })

  it("gives a run the vault's skills directory, and a tool-less run none", async () => {
    const root = mkdtempSync(join(tmpdir(), 'holi-pi-skills-'))
    try {
      const skills = join(root, '.claude', 'skills')
      mkdirSync(skills, { recursive: true })
      const argv: string[][] = []
      const manager = createPiBackground({
        bin: () => '/usr/bin/pi',
        spawn: (_bin, args) => {
          argv.push(args)
          return fake().child
        },
        bracket: () => {},
        changed: () => {},
      })
      manager.setVault('owner/vault', root)
      await manager.launch({ name: 'a', prompt: 'first' })
      await manager.launch({ name: 'b', prompt: 'second', noTools: true })
      expect(argv[0]).toEqual([
        '--mode',
        'rpc',
        '--skill',
        '.claude/skills',
        '--append-system-prompt',
        SCRATCHPAD_GUIDANCE,
      ])
      expect(argv[1]).not.toContain('--skill')
      await manager.leave()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('acknowledges a follow-up before its turn finishes and drains held close on leave', async () => {
    const rpc = fake(false)
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'first' })
    if (!launched.ok) throw new Error(launched.message)
    rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
    await new Promise((resolve) => setImmediate(resolve))

    await expect(manager.message(launched.sessionId, 'second')).resolves.toBeUndefined()
    expect(rpc.commands.filter((command) => command.type === 'prompt')).toHaveLength(2)
    let left = false
    const leaving = manager.leave().then(() => {
      left = true
    })
    await Promise.resolve()
    expect(left).toBe(false)
    rpc.close()
    await leaving
    expect(left).toBe(true)
  })

  it('uses native usage totals and nested cost when session stats are unavailable', async () => {
    const rpc = fake(true, false)
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'first' })
    if (!launched.ok) throw new Error(launched.message)
    rpc.stdout.write(
      '{"type":"message_end","message":{"role":"assistant","usage":{"input":12,"output":8,"totalTokens":20,"cost":{"total":0.04}}}}\n{"type":"agent_settled","aborted":false}\n',
    )
    await new Promise((resolve) => setImmediate(resolve))
    const stats = rpc.commands.find((command) => command.type === 'get_session_stats')
    if (!stats) throw new Error('expected session stats request')
    rpc.stdout.write(
      JSON.stringify({
        type: 'response',
        id: stats.id,
        command: 'get_session_stats',
        success: false,
      }) + '\n',
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(manager.sessions()[0]?.usage).toEqual({ input: 12, output: 8, total: 20, cost: 0.04 })
    await manager.leave()
  })

  it.each([
    { action: 'approve again', expired: true, quitting: false },
    { action: 'remove', expired: true, quitting: false },
    { action: 'quit with a running Pi session', expired: false, quitting: true },
    { action: 'quit after Pi expiry', expired: true, quitting: true },
  ])('can $action for a community plugin', async ({ action, expired, quitting }) => {
    vi.useFakeTimers()
    const directory = mkdtempSync(join(tmpdir(), 'community-pi-expiry-'))
    const rpc = fake()
    const activation = new AbortController()
    const manager = createPiBackground({
      activationSignal: activation.signal,
      bin: () => 'fixture-pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const claudeStop = vi.fn(async () => ({ ok: false as const, message: 'Unknown session' }))
    const stop = agentCapabilities({
      pi: manager,
      jobs: { has: () => false },
      own: { has: () => false },
      sessions: admitAgentSessions(
        { stop: claudeStop } as never,
        createOwnedOperationTracker(() => !activation.signal.aborted),
        () => activation.signal.aborted,
      ),
      liveRemote: () => 'owner/vault',
    } as never)['agent.stop']
    let request!: PrivateRouteHandler
    const delegation = createCommunityAgentDelegation({
      userData: directory,
      root: '/vault',
      remote: 'owner/vault',
      snapshot: async () => ({ source: {}, manifest: {}, pin: null, allow: [] }),
      consentReadable: async () => true,
      provider: async () => 'pi',
      launch: (_owner, args) => manager.launch(args),
      stop: async (_owner, id) => stop.run({ remote: 'owner/vault' } as CapabilityContext, { id }),
      privateRoute: (path, handler) => {
        request = handler
        return { url: `http://local${path}`, token: 'fixture-token', dispose() {} }
      },
    })
    try {
      await delegation.grant('news', (await delegation.approval('news')).token)
      await delegation.environment('news')
      const started = await request(
        JSON.stringify({ method: 'start', prompt: 'Read public news', name: 'News' }),
        new AbortController().signal,
      )
      expect(started.status).toBe(200)
      if (expired) {
        rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
        await vi.advanceTimersByTimeAsync(30_000)
        expect(manager.sessions()).toEqual([])
        expect(rpc.wasKilled()).toBe(true)
      }
      if (quitting) {
        activation.abort()
        await expect(delegation.close()).resolves.toBeUndefined()
      } else if (action === 'approve again') {
        await expect(
          delegation.grant('news', (await delegation.approval('news')).token),
        ).resolves.toMatchObject({ approved: true })
      } else {
        await expect(delegation.drainInstall('news')).resolves.toBeUndefined()
      }
      if (!quitting)
        expect((await delegation.approval('news')).approved).toBe(action === 'approve again')
      expect(rpc.wasKilled()).toBe(true)
      expect(claudeStop).not.toHaveBeenCalled()
    } finally {
      await delegation.close().catch(() => {})
      await manager.leave()
      rpc.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps a successful Pi process available for follow-ups, then expires it and its row', async () => {
    vi.useFakeTimers()
    const rpc = fake()
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const started = await manager.launch({ name: 'x', prompt: 'first' })
    if (!started.ok) throw new Error(started.message)
    rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.sessions()[0]?.outcome).toBe('completed')
    expect(manager.sessions()).toHaveLength(1)

    await manager.message(started.sessionId, 'second')
    await Promise.resolve()
    expect(rpc.commands.filter((command) => command.type === 'prompt')).toHaveLength(2)
    rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.sessions()[0]?.outcome).toBe('completed')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(rpc.wasKilled()).toBe(true)
    expect(manager.sessions()).toEqual([])
    await expect(manager.message(started.sessionId, 'too late')).rejects.toThrow(
      /no running Pi session/,
    )
    await manager.leave()
  })

  it('never probes or signals a reused PID when a successfully drained run expires', async () => {
    vi.useFakeTimers()
    const rpc = fake()
    const pid = 4242
    let currentOwner = 'Pi'
    const probe = vi.fn(() => currentOwner)
    const signal = vi.fn()
    const drain = vi.fn(async () => {
      if (probe() === 'Pi') signal(pid)
    })
    const child = Object.assign(rpc.child, { pid, [ownedProcessDrain]: { drain } })
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    try {
      await manager.launch({ name: 'retained', prompt: 'first' })
      rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(manager.sessions()[0]?.outcome).toBe('completed')
      rpc.exit()
      await vi.advanceTimersByTimeAsync(0)
      expect(drain).toHaveBeenCalledTimes(1)
      currentOwner = 'unrelated'
      probe.mockClear()
      signal.mockClear()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(manager.sessions()).toEqual([])
      expect(drain).toHaveBeenCalledTimes(1)
      expect(probe).not.toHaveBeenCalled()
      expect(signal).not.toHaveBeenCalled()
      expect(rpc.wasKilled()).toBe(false)
    } finally {
      await manager.leave()
    }
  })

  it('runs a tool-less run kept between turns, whose last answer can be read', async () => {
    vi.useFakeTimers()
    const rpc = fake()
    let argv: string[] = []
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: (_bin, args) => {
        argv = args
        return rpc.child
      },
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const started = await manager.launch({
      name: 'scribe',
      prompt: 'first',
      noTools: true,
      keep: true,
    })
    if (!started.ok) throw new Error(started.message)
    expect(argv).toEqual([
      '--mode',
      'rpc',
      ...NO_TOOLS,
      '--append-system-prompt',
      SCRATCHPAD_GUIDANCE,
    ])
    expect(manager.reply(started.sessionId)).toBeNull()
    const answer = (text: string) =>
      rpc.stdout.write(
        `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":${JSON.stringify(text)}}}\n{"type":"agent_settled","aborted":false}\n`,
      )
    answer('[]')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.reply(started.sessionId)).toBe('[]')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(rpc.wasKilled()).toBe(false)
    await manager.message(started.sessionId, 'second')
    expect(manager.reply(started.sessionId)).toBeNull()
    answer('[{"startIndex":0}]')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.reply(started.sessionId)).toBe('[{"startIndex":0}]')
    await manager.stop(started.sessionId)
    expect(manager.reply(started.sessionId)).toBeNull()
    await manager.leave()
  })

  it('takes no tools or keep for Claude Code, and reads an answer of a Pi run only', async () => {
    const launches: unknown[] = []
    const table = agentCapabilities({
      presentationLease: () => () => true,
      sessions: { launch: async () => ({ ok: true, sessionId: 'claude' }) } as never,
      own: { has: () => false } as never,
      jobs: { has: () => false, sessions: () => [] } as never,
      fenced: {} as never,
      startedFor: { read: async () => null, write: async () => {} },
      defaultProvider: async () => 'claude',
      providers: [] as never,
      terminals: {} as never,
      liveRemote: () => 'owner/vault',
      commitNow: async () => {},
      pi: {
        stopOwned: async (id) => (id === 'pi123456' ? { ok: true } : null),
        sessions: () => [
          { id: 'pi123456', provider: 'pi' as const, name: 'run', state: 'idle' as const },
        ],
        ran: () => false,
        launch: async (args) => {
          launches.push(args)
          return { ok: true, sessionId: 'pi123456' }
        },
        message: async () => {},
        reply: () => '[]',
      },
    })
    const ctx = { remote: 'owner/vault' } as CapabilityContext
    const launch = table['agent.launch'] as {
      params(raw: unknown): unknown
      run(ctx: CapabilityContext, args: never): Promise<unknown>
    }
    const reply = table['agent.reply'] as typeof launch
    expect(() => launch.params({ name: 'x', prompt: 'y', tools: 'none' })).toThrow(/Pi run/)
    expect(() => launch.params({ name: 'x', prompt: 'y', provider: 'pi', tools: 'all' })).toThrow()
    await launch.run(
      ctx,
      launch.params({ name: 'x', prompt: 'y', provider: 'pi', tools: 'none', keep: true }) as never,
    )
    expect(launches).toEqual([{ name: 'x', prompt: 'y', noTools: true, keep: true }])
    await expect(reply.run(ctx, reply.params({ session: 'pi123456' }) as never)).resolves.toEqual({
      output: '[]',
    })
    await expect(reply.run(ctx, reply.params({ session: 'other' }) as never)).rejects.toMatchObject(
      {
        code: 'NOT_FOUND',
      },
    )
  })

  it('uses the sanitized environment for managed RPC Pi', async () => {
    const previousManifest = process.env.PI_WORKTREE_SESSION_MANIFEST
    const previousModel = process.env.PI_MODEL
    process.env.PI_WORKTREE_SESSION_MANIFEST = '/tmp/parent-manifest.json'
    process.env.PI_MODEL = 'parent-model'
    const rpc = fake()
    let childEnv: NodeJS.ProcessEnv | undefined
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      binDir: () => '/holi/bin',
      spawn: (_bin, _args, options) => {
        childEnv = options.env
        return rpc.child
      },
      bracket: () => {},
      changed: () => {},
    })
    try {
      manager.setVault('owner/vault', '/vault')
      await manager.launch({ name: 'x', prompt: 'x' })
      expect(childEnv?.PI_WORKTREE_SESSION_MANIFEST).toBeUndefined()
      expect(childEnv?.PI_MODEL).toBeUndefined()
      expect(childEnv?.PI_CODING_AGENT_DIR).toBe(process.env.PI_CODING_AGENT_DIR)
      expect(childEnv?.PATH).toContain(join('/holi/bin', 'fallback'))
      await manager.leave()
    } finally {
      if (previousManifest === undefined) delete process.env.PI_WORKTREE_SESSION_MANIFEST
      else process.env.PI_WORKTREE_SESSION_MANIFEST = previousManifest
      if (previousModel === undefined) delete process.env.PI_MODEL
      else process.env.PI_MODEL = previousModel
    }
  })

  it('names each run its own job, whatever job Holi itself was started in', async () => {
    const rpc = fake()
    let childEnv: NodeJS.ProcessEnv | undefined
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      env: () => ({ PATH: '/usr/bin', [JOB_ENV]: 'ffff0000' }),
      spawn: (_bin, _args, options) => {
        childEnv = options.env
        return rpc.child
      },
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const reportToken = 'a'.repeat(64)
    const started = await manager.launch({ name: 'x', prompt: 'x', reportToken })
    expect(started).toMatchObject({ ok: true })
    const id = started.ok ? started.sessionId : ''
    expect(childEnv?.[JOB_ENV]).toBe(id)
    expect(childEnv?.HOLI_REPORT_TOKEN).toBe(reportToken)
    expect(manager.ran(id)).toBe(true)
    expect(manager.ran('ffff0000')).toBe(false)
    await manager.stopOwned(id)
    expect(manager.sessions()).toEqual([])
    expect(manager.ran(id)).toBe(true)
    await manager.leave()
  })

  it('reports process startup failures and aborts live jobs when the vault leaves', async () => {
    const failure = Object.assign(new Error('spawn failed'), { code: 'ENOENT' })
    const startupFailure = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => {
        throw failure
      },
      bracket: () => {},
      changed: () => {},
    })
    startupFailure.setVault('owner/vault', '/vault')
    await expect(startupFailure.launch({ name: 'x', prompt: 'x' })).rejects.toBe(failure)
    await expect(startupFailure.leave()).rejects.toBe(failure)

    const rpc = fake()
    const brackets: string[] = []
    const active = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: (_id, edge) => brackets.push(edge),
      changed: () => {},
    })
    active.setVault('owner/vault', '/vault')
    await active.launch({ name: 'x', prompt: 'x' })
    await active.leave()
    expect(brackets).toEqual(['begin', 'forget'])
    expect(active.sessions()).toEqual([])
  })

  it.each(['stop', 'follow-up', 'expiry'] as const)(
    'retains a Pi session after cleanup rejects during %s',
    async (route) => {
      vi.useFakeTimers()
      const rpc = fake(false)
      const failure = new Error('physical receipt rejected')
      const drain = vi.fn(async () => {
        throw failure
      })
      const manager = createPiBackground({
        bin: () => 'pi',
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        bracket: () => {},
        changed: () => {},
      })
      const claudeStop = vi.fn()
      const capability = agentCapabilities({
        pi: manager,
        jobs: { has: () => false },
        own: { has: () => false },
        sessions: { stop: claudeStop },
        liveRemote: () => 'owner/vault',
      } as never)['agent.stop'] as {
        run(ctx: CapabilityContext, args: { id: string }): Promise<unknown>
      }
      manager.setVault('owner/vault', '/vault')
      const launched = await manager.launch({ name: 'x', prompt: 'go' })
      if (!launched.ok) throw new Error(launched.message)
      const id = launched.sessionId
      const stop = () => capability.run({ remote: 'owner/vault' } as CapabilityContext, { id })
      if (route !== 'stop') {
        rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
        await vi.advanceTimersByTimeAsync(0)
        rpc.exit()
      }
      if (route === 'stop') await expect(stop()).rejects.toBe(failure)
      if (route === 'follow-up') await expect(manager.message(id, 'again')).rejects.toBe(failure)
      if (route === 'expiry') await vi.advanceTimersByTimeAsync(30_000)
      expect(manager.sessions()).toMatchObject([{ id, provider: 'pi' }])
      if (route !== 'stop') {
        expect(manager.sessions()[0]?.outcome).toBe('completed')
        expect(manager.reply(id)).toBe('')
      }
      manager.setVault('other/vault', '/other')
      expect(manager.reply(id)).toBeNull()
      await expect(manager.stop(id)).resolves.toMatchObject({ ok: false })
      manager.setVault('owner/vault', '/vault')
      await expect(stop()).rejects.toBe(failure)
      expect(claudeStop).not.toHaveBeenCalled()
      const left = manager.leave()
      await expect(left).rejects.toBe(failure)
      expect(manager.leave()).toBe(left)
      expect(drain).toHaveBeenCalledOnce()
    },
  )

  it.each(['held close', 'rejected drain'] as const)(
    'joins Pi spawned during activation invalidation: %s',
    async (mode) => {
      const activation = new AbortController()
      const rpc = fake(false)
      const failure = new Error('late drain rejected')
      const drain = vi.fn(async () => {
        if (mode === 'rejected drain') throw failure
      })
      const bracket = vi.fn()
      const changed = vi.fn()
      const manager = createPiBackground({
        bin: () => 'pi',
        spawn: () => {
          activation.abort()
          return Object.assign(rpc.child, { [ownedProcessDrain]: { drain } })
        },
        activationSignal: activation.signal,
        bracket,
        changed,
      })
      manager.setVault('owner/vault', '/vault')
      await expect(manager.launch({ name: 'x', prompt: 'go' })).resolves.toMatchObject({
        ok: false,
      })
      const leaving = manager.leave()
      if (mode === 'rejected drain') await expect(leaving).rejects.toBe(failure)
      else {
        const left = vi.fn()
        void leaving.then(left)
        await new Promise((resolve) => setImmediate(resolve))
        expect(left).not.toHaveBeenCalled()
        rpc.close()
        await leaving
      }
      expect(manager.leave()).toBe(leaving)
      expect(drain).toHaveBeenCalledOnce()
      expect(bracket).not.toHaveBeenCalled()
      expect(changed).not.toHaveBeenCalled()
    },
  )

  it('does not turn fake startup cleanup into non-admission proof', async () => {
    const failure = Object.assign(new Error('ambiguous launch'), {
      code: 'ABORT_ERR',
      cleanup: Promise.resolve(),
    })
    const allocateOwnership = vi.fn(() => ({
      ownershipRecordPath: undefined,
      nonLaunch: vi.fn(),
      beginCallerFinalization: vi.fn(),
      settleCaller: vi.fn(),
      fail: vi.fn(),
      retire: vi.fn(),
    }))
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => {
        throw failure
      },
      allocateOwnership,
      bracket: vi.fn(),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    await expect(manager.launch({ name: 'x', prompt: 'go' })).rejects.toBe(failure)
    await expect(manager.leave()).rejects.toBe(failure)
    expect(allocateOwnership).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'explicit')
    const record = allocateOwnership.mock.results[0]!.value!
    expect(record.fail).toHaveBeenCalledExactlyOnceWith(failure)
    expect(record.nonLaunch).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32').each(['settled', 'rejected'] as const)(
    'joins verified pre-native refusal cleanup with its ownership record: %s',
    async (mode) => {
      const ledger = await posixFixtureLedger('holi-pi-preflight-')
      const parent = mode === 'settled' ? ledger.root : join(ledger.root, 'missing-parent')
      const path = join(parent, randomUUID())
      const manager = createPiBackground({
        bin: () => '',
        allocateOwnership: () => ({
          ownershipRecordPath: path,
          nonLaunch: vi.fn(),
          beginCallerFinalization: vi.fn(),
          settleCaller: vi.fn(),
          fail: vi.fn(),
          retire: vi.fn(),
        }),
        bracket: vi.fn(),
        changed: () => {},
      })
      manager.setVault('owner/vault', ledger.root)
      try {
        const launch = manager.launch({ name: 'x', prompt: 'go' })
        const leaving = manager.leave()
        if (mode === 'settled') {
          await expect(launch).resolves.toMatchObject({
            ok: false,
            message: expect.stringMatching(/file.*empty/),
          })
          await leaving
          expect(inspectPosixOwnership(path)).toEqual({ state: 'confirmed', proof: 'settled' })
        } else {
          await expect(launch).rejects.toMatchObject({ code: 'ERR_INVALID_ARG_VALUE' })
          const startup: unknown = await launch.catch((error: unknown) => error)
          await expect(leaving).rejects.toBe(startup)
        }
      } finally {
        await ledger.remove()
      }
    },
  )

  it('keeps the missing-proof launch rejection on the original Pi owner', async () => {
    const rpc = fake(false)
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: undefined }),
      bracket: vi.fn(),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launch = manager.launch({ name: 'x', prompt: 'go' })
    await expect(launch).rejects.toThrow(/ownership proof/)
    const failure: unknown = await launch.catch((error) => error)
    const [job] = manager.sessions()
    expect(job?.provider).toBe('pi')
    await expect(manager.stop(job!.id)).rejects.toBe(failure)
    await expect(manager.leave()).rejects.toBe(failure)
    expect(rpc.commands).toEqual([])
    expect(rpc.wasKilled()).toBe(false)
  })

  it('joins a failed spawn receipt and retains the original cause on rejection', async () => {
    const activation = new AbortController()
    let rejectCleanup!: (error: Error) => void
    const cleanup = new Promise<void>((_resolve, reject) => {
      rejectCleanup = reject
    })
    const startup = Object.assign(new Error('startup failed'), { cleanup })
    const failure = new Error('failed startup cleanup rejected')
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => {
        activation.abort()
        throw startup
      },
      activationSignal: activation.signal,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launchError = manager.launch({ name: 'x', prompt: 'go' }).catch((error) => error)
    const leaving = manager.leave()
    const left = vi.fn()
    void leaving.then(left, left)
    await new Promise((resolve) => setImmediate(resolve))
    void cleanup.catch(() => {})
    rejectCleanup(failure)
    expect(left).not.toHaveBeenCalled()
    expect(await launchError).toBe(startup)
    await expect(leaving).rejects.toBe(startup)
    expect(manager.leave()).toBe(leaving)
  })

  it('waits for child close before Stop releases the turn bracket', async () => {
    const rpc = fake(false)
    const brackets: string[] = []
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: (_id, edge) => brackets.push(edge),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const started = await manager.launch({ name: 'x', prompt: 'x' })
    if (!started.ok) throw new Error(started.message)
    let stopped = false
    const stopping = manager.stop(started.sessionId).then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)
    expect(brackets).toEqual(['begin'])
    rpc.close()
    await stopping
    expect(stopped).toBe(true)
    expect(brackets).toEqual(['begin', 'forget'])
  })

  it('waits for child close before vault leave releases the turn bracket', async () => {
    const rpc = fake(false)
    const brackets: string[] = []
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: (_id, edge) => brackets.push(edge),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    await manager.launch({ name: 'x', prompt: 'x' })
    let left = false
    const leaving = manager.leave().then(() => {
      left = true
    })
    await Promise.resolve()
    expect(left).toBe(false)
    expect(brackets).toEqual(['begin'])
    expect(manager.sessions()).toEqual([])
    rpc.close()
    await leaving
    expect(left).toBe(true)
    expect(brackets).toEqual(['begin', 'forget'])
  })

  it('keeps failed runs visible as failures, not approval prompts', async () => {
    const rpc = fake()
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const started = await manager.launch({ name: 'Broken', prompt: 'do work' })
    expect(started.ok).toBe(true)
    rpc.stdout.write(
      '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"provider unavailable"}}\n{"type":"agent_settled","aborted":false}\n',
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(manager.sessions()).toMatchObject([
      { state: 'idle', outcome: 'failed', error: 'provider unavailable' },
    ])
    await manager.leave()
  })

  it('rejects a pre-aborted activation without spawning or allowing a later vault', async () => {
    const activation = new AbortController()
    activation.abort()
    let spawned = 0
    const manager = createPiBackground({
      activationSignal: activation.signal,
      bin: () => '/usr/bin/pi',
      spawn: () => {
        spawned++
        return fake().child
      },
      bracket: () => {},
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    await expect(manager.launch({ name: 'x', prompt: 'x' })).resolves.toMatchObject({ ok: false })
    expect(spawned).toBe(0)
    await manager.leave()
    manager.setVault('other/vault', '/other')
    expect(manager.sessions()).toEqual([])
  })

  it('invalidates synchronously and joins held physical close and bracket finalization', async () => {
    const activation = new AbortController()
    const rpc = fake(false)
    const edges: string[] = []
    let finishForget!: () => void
    let enteredForget!: () => void
    const forget = new Promise<void>((resolve) => {
      finishForget = resolve
    })
    const forgetting = new Promise<void>((resolve) => {
      enteredForget = resolve
    })
    const manager = createPiBackground({
      activationSignal: activation.signal,
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: async (_id, edge) => {
        edges.push(edge)
        if (edge === 'forget') {
          enteredForget()
          await forget
        }
      },
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'x' })
    if (!launched.ok) throw new Error(launched.message)
    activation.abort()
    expect(manager.reply(launched.sessionId)).toBeNull()
    manager.setVault('other/vault', '/other')
    await expect(manager.launch({ name: 'late', prompt: 'x' })).resolves.toMatchObject({
      ok: false,
    })
    let left = false
    const leaving = manager.leave().then(() => {
      left = true
    })
    await Promise.resolve()
    expect(left).toBe(false)
    expect(edges).toEqual(['begin'])
    rpc.close()
    await forgetting
    expect(left).toBe(false)
    finishForget()
    await leaving
    expect(left).toBe(true)
    expect(edges.filter((edge) => edge === 'forget')).toHaveLength(1)
    await expect(manager.leave()).resolves.toBeUndefined()
  })

  it.each(['settled', 'stats'] as const)(
    'defers exiting Pi publication and finalization until EOF after late %s',
    async (late) => {
      const rpc = fake(false, false)
      const drain = vi.fn(async () => {})
      const bracket = vi.fn()
      const changed = vi.fn()
      const manager = createPiBackground({
        bin: () => 'pi',
        spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
        bracket,
        changed,
      })
      manager.setVault('owner/vault', '/vault')
      const launched = await manager.launch({ name: 'x', prompt: 'go' })
      if (!launched.ok) throw new Error(launched.message)
      const id = launched.sessionId
      try {
        if (late === 'stats') rpc.stdout.write('{"type":"agent_settled"}\n')
        const updates = changed.mock.calls.length
        rpc.rootExit()
        expect(drain).toHaveBeenCalledOnce()
        if (late === 'settled') rpc.stdout.write('{"type":"agent_settled"}\n')
        else {
          const request = rpc.commands.at(-1)
          expect(request?.type).toBe('get_session_stats')
          rpc.stdout.write(
            JSON.stringify({
              type: 'response',
              id: request?.id,
              success: true,
              data: { tokens: { total: 9 } },
            }) + '\n',
          )
        }
        await tick()
        expect(manager.reply(id)).toBeNull()
        expect(manager.sessions()[0]).toMatchObject({ state: 'working' })
        expect(bracket.mock.calls).toEqual([[id, 'begin']])
        expect(changed).toHaveBeenCalledTimes(updates)
        rpc.stdout.end(
          '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"final reply"}}',
        )
        await tick()
        expect(manager.reply(id)).toBeNull()
        rpc.close()
        await vi.waitFor(() => expect(manager.reply(id)).toBe('final reply'))
        expect(bracket.mock.calls).toEqual([
          [id, 'begin'],
          [id, 'end'],
        ])
        expect(manager.sessions()[0]).toMatchObject({ state: 'idle', outcome: 'completed' })
        if (late === 'stats') expect(manager.sessions()[0]?.usage).toEqual({ total: 9 })
      } finally {
        rpc.close()
        await manager.leave()
      }
    },
  )

  it('retains the output deadline rejection through expiry, Stop and leave', async () => {
    vi.useFakeTimers()
    const rpc = fake(false)
    const drain = vi.fn(async () => {})
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
      bracket: vi.fn(),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'go' })
    if (!launched.ok) throw new Error(launched.message)
    const id = launched.sessionId
    rpc.stdout.write('{"type":"agent_settled"}\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(manager.reply(id)).toBe('')
    rpc.childCloseOnly()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(manager.sessions()).toMatchObject([{ id }])
    const stopping = manager.stop(id)
    await expect(stopping).rejects.toThrow(/output drain timed out waiting for stdout end/)
    const failure: unknown = await stopping.catch((error: unknown) => error)
    await expect(manager.stop(id)).rejects.toBe(failure)
    await expect(manager.leave()).rejects.toBe(failure)
    expect(drain).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    rpc.stdout.destroy()
  })

  it('starts a separate turn finalization deadline after proof and output', async () => {
    vi.useFakeTimers()
    const rpc = fake(false, false)
    const drain = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 9000)))
    let rejectFinalizer!: (error: Error) => void
    const finalizer = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFinalizer = reject
        }),
    )
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
      bracket: (_id, edge) => (edge === 'forget' ? finalizer() : undefined),
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'go' })
    if (!launched.ok) throw new Error(launched.message)
    const id = launched.sessionId
    const stopped = vi.fn()
    void manager.stop(id).then(stopped, stopped)
    await vi.advanceTimersByTimeAsync(9000)
    expect(stopped).not.toHaveBeenCalled()
    expect(finalizer).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4000)
    rpc.stdout.end()
    await tick()
    rpc.close()
    await vi.advanceTimersByTimeAsync(4999)
    expect(finalizer).toHaveBeenCalledOnce()
    expect(stopped).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(stopped).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringMatching(/Pi.*turn.*timed out/i) }),
    )
    const failure: unknown = stopped.mock.calls[0]?.[0]
    expect(manager.sessions()).toMatchObject([{ id }])
    expect(manager.reply(id)).toBeNull()
    await expect(manager.stop(id)).rejects.toBe(failure)
    await expect(manager.leave()).rejects.toBe(failure)
    rejectFinalizer(new Error('late finalizer rejection'))
    await vi.advanceTimersByTimeAsync(0)
    await expect(manager.leave()).rejects.toBe(failure)
    expect(drain).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['destroy', 'error'] as const)(
    'does not publish an exiting reply after stdout %s',
    async (mode) => {
      const rpc = fake(false, false)
      const bracket = vi.fn()
      const manager = createPiBackground({
        bin: () => 'pi',
        spawn: () => rpc.child,
        bracket,
        changed: () => {},
      })
      manager.setVault('owner/vault', '/vault')
      const launched = await manager.launch({ name: 'x', prompt: 'go' })
      if (!launched.ok) throw new Error(launched.message)
      const id = launched.sessionId
      rpc.stdout.write('{"type":"agent_settled"}\n')
      rpc.rootExit()
      rpc.stdout.write(
        '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"truncated"}}',
      )
      const cause = mode === 'error' ? new Error('pipe broke') : undefined
      rpc.stdout.destroy(cause)
      await tick()
      expect(manager.reply(id)).toBeNull()
      rpc.close()
      await tick()
      expect(manager.reply(id)).toBeNull()
      expect(bracket.mock.calls).toEqual([
        [id, 'begin'],
        [id, 'forget'],
      ])
      expect(manager.sessions()[0]?.outcome).toBe('failed')
      const failure: unknown = await manager.stop(id).catch((error: unknown) => error)
      if (cause) expect(failure).toBe(cause)
      else
        expect(failure).toEqual(
          expect.objectContaining({ message: expect.stringMatching(/stdout.*before.*end/i) }),
        )
      await expect(manager.stop(id)).rejects.toBe(failure)
      await expect(manager.leave()).rejects.toBe(failure)
    },
  )

  it('does not publish or retire an exiting Pi run with a malformed EOF tail', async () => {
    const rpc = fake(false, false)
    const bracket = vi.fn()
    const record = {
      ownershipRecordPath: undefined,
      nonLaunch: vi.fn(),
      beginCallerFinalization: vi.fn(),
      settleCaller: vi.fn(),
      fail: vi.fn(),
      retire: vi.fn(),
    }
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => rpc.child,
      allocateOwnership: () => record,
      bracket,
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'go' })
    if (!launched.ok) throw new Error(launched.message)
    const id = launched.sessionId
    try {
      rpc.rootExit()
      rpc.stdout.write(
        '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"not a reply"}}\n{"type":"agent_settled"}\n',
      )
      rpc.stdout.end('{"type":"message_update"')
      await tick()
      rpc.close()
      await tick()
      expect(manager.reply(id)).toBeNull()
      expect(manager.sessions()[0]).toMatchObject({ id, outcome: 'failed' })
      expect(record.fail).toHaveBeenCalledExactlyOnceWith(expect.any(SyntaxError))
      const cause: unknown = record.fail.mock.calls[0]?.[0]
      expect(record.retire).not.toHaveBeenCalled()
      expect(bracket.mock.calls).toEqual([
        [id, 'begin'],
        [id, 'forget'],
      ])
      await expect(manager.stop(id)).rejects.toBe(cause)
      await expect(manager.stop(id)).rejects.toBe(cause)
      await expect(manager.leave()).rejects.toBe(cause)
    } finally {
      await manager.leave().catch(() => {})
      rpc.dispose()
    }
  })

  it('retains the original physical rejection without EOF or child close', async () => {
    const rpc = fake(false, false)
    const failure = new Error('could not prove drainage')
    const drain = vi.fn(async () => {
      throw failure
    })
    const bracket = vi.fn((_id: string, edge: string) =>
      edge === 'forget' ? new Promise<void>(() => {}) : undefined,
    )
    const manager = createPiBackground({
      bin: () => 'pi',
      spawn: () => Object.assign(rpc.child, { [ownedProcessDrain]: { drain } }),
      bracket,
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'go' })
    if (!launched.ok) throw new Error(launched.message)
    const id = launched.sessionId
    rpc.rootExit()
    await tick()
    rpc.stdout.write('{"type":"agent_settled"}\n')
    expect(manager.reply(id)).toBeNull()
    for (let i = 0; i < 2; i++) await expect(manager.stop(id)).rejects.toBe(failure)
    await expect(manager.leave()).rejects.toBe(failure)
    expect(bracket.mock.calls).toEqual(
      process.platform === 'win32'
        ? [
            [id, 'begin'],
            [id, 'forget'],
          ]
        : [[id, 'begin']],
    )
    expect(drain).toHaveBeenCalledOnce()
    rpc.dispose()
  })

  it('suppresses late stats and completion after activation abort', async () => {
    const activation = new AbortController()
    const rpc = fake(true, false)
    let publications = 0
    const manager = createPiBackground({
      activationSignal: activation.signal,
      bin: () => '/usr/bin/pi',
      spawn: () => rpc.child,
      bracket: () => {},
      changed: () => {
        publications++
      },
    })
    manager.setVault('owner/vault', '/vault')
    const launched = await manager.launch({ name: 'x', prompt: 'x' })
    if (!launched.ok) throw new Error(launched.message)
    rpc.stdout.write('{"type":"agent_settled","aborted":false}\n')
    await Promise.resolve()
    await Promise.resolve()
    const stats = rpc.commands.find((command) => command.type === 'get_session_stats')
    expect(stats).toBeDefined()
    const beforeAbort = publications
    activation.abort()
    await manager.leave()
    rpc.stdout.write(
      JSON.stringify({
        type: 'response',
        id: stats?.id,
        command: 'get_session_stats',
        success: true,
        data: { tokens: { input: 100, output: 100, total: 200 }, contextUsage: { percent: 90 } },
      }) + '\n',
    )
    await Promise.resolve()
    expect(publications).toBe(beforeAbort)
    expect(manager.reply(launched.sessionId)).toBeNull()
    expect(manager.sessions()).toEqual([])
  })

  it.each(['live', 'exit', 'stop', 'leave', 'failure'] as const)(
    'keeps Pi completion separate from a missing turn record (%s)',
    async (mode) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const rpc = fake()
      const managed = createManagedTurnBrackets()
      const ended = vi.fn()
      const vault = {
        root: '/vault',
        head: async () => 'base',
        pauseSync: () => () => {},
        claimManagedTurn: managed.claimManagedTurn,
        commitNow: async () => {
          if (mode === 'failure') throw new Error('history unavailable')
          return new Promise<string>(() => {})
        },
      }
      const coordinator = createTurnCoordinator({
        vault: () => vault,
        turnLogFor: openTurnLog,
        onTurnEnd: ended,
      })
      const manager = createPiBackground({
        platform: 'darwin',
        bin: () => '/usr/bin/pi',
        spawn: () => rpc.child,
        bracket: vi.fn(),
        beginManagedTurn: (id) => managed.begin(id, (job, edge) => coordinator[edge](job)),
        changed: () => {},
      })
      try {
        manager.setVault('owner/vault', vault.root)
        const run = await manager.launch({
          name: 'Release notes',
          prompt: 'Summarize changes',
          keep: true,
        })
        if (!run.ok) throw new Error(run.message)
        const id = run.sessionId
        rpc.stdout.write(
          '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"Notes ready"}}\n{"type":"agent_settled","aborted":false}\n',
        )
        await tick()
        if (mode === 'exit') rpc.exit()
        const removal =
          mode === 'stop' ? manager.stop(id) : mode === 'leave' ? manager.leave() : undefined
        if (mode !== 'failure') {
          await vi.advanceTimersByTimeAsync(4999)
          expect(ended).not.toHaveBeenCalled()
          await vi.advanceTimersByTimeAsync(1)
        }
        if (removal) {
          await removal
          expect(manager.sessions()).toEqual([])
        } else {
          expect(manager.sessions()[0]).toMatchObject({ state: 'idle', outcome: 'completed' })
          expect(manager.reply(id)).toBe('Notes ready')
        }
        expect(ended).toHaveBeenCalledExactlyOnceWith(id)
      } finally {
        await manager.leave()
        await coordinator.drain()
        rpc.dispose()
      }
    },
  )

  it.each(['success', 'failure', 'exit'] as const)(
    'queues follow-ups behind the managed history commit (%s)',
    async (mode) => {
      const rpc = fake(true, false)
      const failure = new Error('first managed history commit failed')
      let enterHistory!: () => void
      const entered = new Promise<void>((resolve) => {
        enterHistory = resolve
      })
      let releaseHistory!: () => void
      let rejectHistory!: (error: Error) => void
      const history = new Promise<void>((resolve, reject) => {
        releaseHistory = resolve
        rejectHistory = reject
      })
      const committed: number[] = []
      const published: unknown[] = []
      let begun = 0
      let id = ''
      const manager = createPiBackground({
        bin: () => '/usr/bin/pi',
        spawn: () => rpc.child,
        bracket: vi.fn(),
        beginManagedTurn: () => {
          const turn = ++begun
          const end = async () => {
            if (turn === 1) {
              enterHistory()
              await history
            }
            committed.push(turn)
            return {
              base: `commit-${turn - 1}`,
              end: `commit-${turn}`,
              at: new Date().toISOString(),
            }
          }
          return {
            end,
            settle: async (until) =>
              Promise.race([
                end().then(
                  () => 'recorded' as const,
                  () => 'failed' as const,
                ),
                until.then(() => 'late' as const),
              ]),
            forget: vi.fn(),
          }
        },
        changed: () => {
          const row = manager.sessions()[0]
          if (row?.outcome === 'completed') published.push([manager.reply(id), row.usage])
        },
      })
      const commands = () => rpc.commands.filter((command) => command.type === 'prompt')
      const answer = (text: string, total: number) => {
        rpc.stdout.write(
          `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":${JSON.stringify(text)}}}\n{"type":"agent_settled","aborted":false}\n`,
        )
        const stats = rpc.commands.at(-1)
        expect(stats?.type).toBe('get_session_stats')
        rpc.stdout.write(
          JSON.stringify({
            type: 'response',
            id: stats!.id,
            success: true,
            data: { tokens: { total } },
          }) + '\n',
        )
      }
      try {
        manager.setVault('owner/vault', '/vault')
        const launched = await manager.launch({ name: 'x', prompt: 'first', keep: true })
        if (!launched.ok) throw new Error(launched.message)
        id = launched.sessionId
        answer('first reply', 10)
        if (mode !== 'success') await entered
        const ack = vi.fn()
        const followUp = manager.message(id, 'second')
        void followUp.then(
          () => ack(),
          () => {},
        )
        await entered
        const later = mode === 'success' ? manager.message(id, 'third') : undefined
        void later?.catch(() => {})
        await tick()
        expect(ack).not.toHaveBeenCalled()
        expect(begun).toBe(1)
        expect(commands().map(({ message }) => message)).toEqual(['first'])
        expect(manager.sessions()[0]?.state).toBe('working')
        expect(manager.reply(id)).toBeNull()

        if (mode === 'failure') {
          rejectHistory(failure)
          await expect(followUp).resolves.toBeUndefined()
          expect(manager.sessions()[0]?.state).toBe('working')
          expect(manager.reply(id)).toBeNull()
          expect(begun).toBe(2)
          expect(published).toEqual([['first reply', { total: 10 }]])
          answer('second reply', 20)
          await vi.waitFor(() => expect(manager.reply(id)).toBe('second reply'))
          await expect(manager.stop(id)).resolves.toEqual({ ok: true })
        } else {
          if (mode === 'exit') rpc.exit()
          releaseHistory()
          if (mode === 'exit') {
            await expect(followUp).rejects.toThrow(/process exited/)
            expect(begun).toBe(1)
            expect(committed).toEqual([1])
            expect(published).toEqual([['first reply', { total: 10 }]])
          } else {
            await expect(followUp).resolves.toBeUndefined()
            expect(ack).toHaveBeenCalledOnce()
            expect(begun).toBe(2)
            expect(commands().map(({ message }) => message)).toEqual(['first', 'second'])
            expect(manager.reply(id)).toBeNull()
            expect(committed).toEqual([1])
            expect(published).toEqual([['first reply', { total: 10 }]])
            answer('second reply', 20)
            await expect(later).resolves.toBeUndefined()
            expect(commands().map(({ message }) => message)).toEqual(['first', 'second', 'third'])
            expect(manager.reply(id)).toBeNull()
            answer('third reply', 30)
            await tick()
            expect(committed).toEqual([1, 2, 3])
            expect(published).toEqual([
              ['first reply', { total: 10 }],
              ['second reply', { total: 20 }],
              ['third reply', { total: 30 }],
            ])
          }
        }
      } finally {
        releaseHistory()
        try {
          await manager.leave().catch((error: unknown) => expect(error).toBe(failure))
        } finally {
          rpc.dispose()
        }
      }
    },
  )

  it('retains a failed finalizer without contaminating another job', async () => {
    const children = [fake(), fake()]
    const begun: string[] = []
    const failure = new Error('first finalizer failed')
    let childIndex = 0
    const manager = createPiBackground({
      bin: () => '/usr/bin/pi',
      spawn: () => children[childIndex++]!.child,
      bracket: async (id, edge) => {
        if (edge === 'begin') begun.push(id)
        if (edge === 'end' && id === begun[0]) throw failure
      },
      changed: () => {},
    })
    manager.setVault('owner/vault', '/vault')
    const first = await manager.launch({ name: 'first', prompt: 'first' })
    const second = await manager.launch({ name: 'second', prompt: 'second' })
    if (!first.ok || !second.ok) throw new Error('expected both Pi jobs to launch')
    const answer = (rpc: ReturnType<typeof fake>, text: string) =>
      rpc.stdout.write(
        `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":${JSON.stringify(text)}}}\n{"type":"agent_settled","aborted":false}\n`,
      )
    answer(children[0]!, 'first reply')
    answer(children[1]!, 'second reply')
    await vi.waitFor(() => {
      expect(manager.sessions().find(({ id }) => id === first.sessionId)?.outcome).toBe('failed')
      expect(manager.reply(first.sessionId)).toBeNull()
      expect(manager.reply(second.sessionId)).toBe('second reply')
    })
    await expect(manager.stop(first.sessionId)).rejects.toBe(failure)
    expect(manager.sessions().map(({ id }) => id)).toContain(first.sessionId)
    await expect(manager.stop(second.sessionId)).resolves.toEqual({ ok: true })
    await expect(manager.leave()).rejects.toBe(failure)
  })

  it('rejects launches without a vault or installed Pi and isolates jobs on leave', async () => {
    const manager = createPiBackground({
      bin: () => null,
      bracket: () => {},
      changed: () => {},
    })
    expect(await manager.launch({ name: 'x', prompt: 'x' })).toMatchObject({ ok: false })
    manager.setVault('owner/vault', '/vault')
    expect(await manager.launch({ name: 'x', prompt: 'x' })).toMatchObject({ ok: false })
    await manager.leave()
    expect(manager.sessions()).toEqual([])
  })
})
