import { ChildProcess } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { ownedProcessDrain } from '../../../main/plugin-api'
import { openRepo } from '../../../main/git'
import { openActiveVault, type ActiveVault } from '../../../main/vault/active-vault'
import {
  cleanupFixtures,
  makeClone,
  makeRemote,
  plainGit,
  tmp,
} from '../../../../test/helpers/git-fixtures'
import { readJobEvent } from '../main/codex'
import { createJobs } from '../main/host/jobs'
import {
  createManagedTurnBrackets,
  createTurnCoordinator,
  type TurnVault,
} from '../main/host/turn-coordinator'
import { openTurnLog } from '../main/host/turn-log'
import type { JobsProvider } from '../main/provider'

const vaults: ActiveVault[] = []
afterEach(async () => {
  for (const vault of vaults.splice(0)) await vault.close()
  await cleanupFixtures()
})

const HOUR = 3_600_000

async function openVault(remote: string) {
  const dir = await makeClone(await makeRemote(), remote.replace('/', '-'))
  await writeFile(join(dir, '.git', 'info', 'exclude'), '\n.holi/state/\n', { flag: 'a' })
  const repo = openRepo(dir)
  await repo.prepareDefaultBranch()
  const vault = await openActiveVault({
    claims: async () => [],
    remote,
    repo,
    onSnapshot: () => {},
    onSyncState: () => {},
    timings: {
      commitQuietMs: HOUR,
      healIntervalMs: HOUR,
      pullIntervalMs: HOUR,
      pushQuietMs: HOUR,
    },
  })
  vaults.push(vault)
  return vault
}

const provider: JobsProvider = {
  id: 'codex',
  label: 'Codex',
  notInstalled: 'missing',
  installed: () => true,
  configure: async () => ({ dir: '/nowhere' }),
  terminal: () => null,
  capabilities: {
    jobs: { command: () => ({ bin: 'fixture', args: [], env: {} }), event: readJobEvent },
  },
}

it.each(['fails', 'lands after another vault opened'] as const)(
  "saves a completed run's files in its own vault when its record %s",
  async (mode) => {
    const vault = await openVault('fixture/vault')
    const other = await makeClone(await makeRemote(), 'other')
    const otherHead = await plainGit(other, ['rev-parse', 'HEAD'])
    const managed = createManagedTurnBrackets()
    let land!: (sha: string) => void
    const commitNow = vi.fn(() =>
      mode === 'fails'
        ? Promise.reject(new Error('fixture failure'))
        : new Promise<string>((resolve) => (land = resolve)),
    )
    const otherVault: TurnVault = {
      root: other,
      head: vi.fn(async () => otherHead.trim()),
      commitNow: vi.fn(async () => null),
      pauseSync: () => () => {},
    }
    let current: TurnVault = {
      root: vault.root,
      head: () => vault.repo.head(),
      commitNow,
      pauseSync: (reason) => {
        vault.pause(reason)
        return () => vault.resume()
      },
      claimManagedTurn: managed.claimManagedTurn,
    }
    const coordinator = createTurnCoordinator({
      vault: () => current,
      turnLogFor: openTurnLog,
      log: () => {},
    })
    const stdout = new PassThrough()
    const child = Object.assign(new ChildProcess(), {
      stdout,
      [ownedProcessDrain]: { drain: async () => {} },
    })
    const jobs = createJobs({
      vault: { remote: vault.remote, root: vault.root },
      scratchRoot: join(await tmp('holi-unrecorded-jobs-'), 'jobs'),
      spawn: () => child,
      beginManagedTurn: (id) => managed.begin(id, (id, edge) => coordinator[edge](id)),
      onChange: () => {},
      log: () => {},
    })
    const started = await jobs.start({
      provider,
      name: 'fixture',
      prompt: 'go',
      allow: ['Edit(tilbud/**)'],
    })
    if (!started.ok) throw new Error(started.message)
    await mkdir(join(vault.root, 'tilbud'), { recursive: true })
    await writeFile(join(vault.root, 'tilbud/Q4.md'), 'the offer\n')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const ended = new Promise<void>((resolve) => stdout.once('end', resolve))
      stdout.end('{"type":"turn.completed"}\n')
      await ended
      child.emit('close', 0, null)
      while (commitNow.mock.calls.length === 0) await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(mode === 'fails' ? 0 : 5_000)
    } finally {
      vi.useRealTimers()
    }
    expect(jobs.sessions()[0]).toMatchObject({ state: 'idle', outcome: 'completed' })
    await jobs.leave()
    await coordinator.drain()
    current = otherVault

    const saved = await vault.commitNow()
    if (mode !== 'fails') land(saved ?? 'landed')
    await new Promise((resolve) => setImmediate(resolve))
    expect(await plainGit(vault.root, ['show', 'HEAD:tilbud/Q4.md'])).toContain('the offer')
    expect(await openTurnLog(vault.root).list()).toEqual([])
    expect(otherVault.head).not.toHaveBeenCalled()
    expect(otherVault.commitNow).not.toHaveBeenCalled()
    expect(await plainGit(other, ['rev-parse', 'HEAD'])).toBe(otherHead)
    expect(await plainGit(other, ['status', '--porcelain', '--ignored'])).toBe('')
  },
)
