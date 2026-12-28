import { LOCAL_ONLY_IGNORE_LINES, SETTINGS_FILE, syncLabel, type VaultSnapshot } from '@holi/shared'
import { taskClaim } from '@holi/shared'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCoreServices, createUiReports } from '../src/main/capabilities/services'
import { GitError, openRepo } from '../src/main/git'
import * as vaultWatcher from '../src/main/vault/watcher'
import * as vaultStore from '../src/main/vault/vault-store'
import { HELD_BACK_FILE, type HeldBackFile } from '../src/main/vault/large-files'
import {
  createVaultHost,
  openActiveVault,
  SYNC_ALERT_FAILURES,
  type ActiveVault,
  type SyncTimings,
  type VaultHost,
} from '../src/main/vault/active-vault'
import { installLocalExcludes } from '../src/main/vault/ignore-rules'
import { VaultRegistry } from '../src/main/vault/registry'
import { prepareManagedClone } from '../src/main/vault/prepare-clone'
import { seedVault } from './helpers/seed'
import {
  cleanupFixtures,
  commitFile,
  makeClone,
  makeEmptyRemote,
  makeRemote,
  plainGit,
  tmp,
} from './helpers/git-fixtures'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const SETTLE = 400

async function waitFor(
  what: string,
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`)
    await sleep(25)
  }
}
const QUIESCE = 150

const open: ActiveVault[] = []
afterEach(async () => {
  for (const v of open.splice(0)) await v.close().catch(() => {})
  await cleanupFixtures()
})

function snapshots() {
  const all: VaultSnapshotLike[] = []
  let wake: (() => void) | null = null
  return {
    push: (s: VaultSnapshotLike) => {
      all.push(s)
      wake?.()
      wake = null
    },
    get count() {
      return all.length
    },
    get last() {
      return all.at(-1)!
    },
    next(ms = SETTLE): Promise<void> {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no snapshot was pushed')), ms)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    },
  }
}
type VaultSnapshotLike = {
  docs: { path: string }[]
  claimed: Record<string, { items: { path: string }[] }>
}

const CLAIMS = async () => [{ ...taskClaim, plugin: 'tasks' }]

const paths = (s: VaultSnapshotLike) => s.docs.map((d) => d.path).sort()

async function preparedRepo(dir: string) {
  await writeFile(join(dir, '.git', 'info', 'exclude'), `\n${HELD_BACK_FILE}\n`, { flag: 'a' })
  const repo = openRepo(dir)
  expect(await repo.prepareDefaultBranch()).toMatchObject({ kind: 'ready' })
  return repo
}

async function vault(
  timings?: Parameters<typeof openActiveVault>[0]['timings'],
  prepare?: (dir: string) => Promise<void>,
  activity?: Parameters<typeof openActiveVault>[0]['activity'],
) {
  const origin = await makeRemote()
  const dir = await makeClone(origin)
  await prepare?.(dir)
  await sleep(QUIESCE)
  const snaps = snapshots()
  const committed: (string[] | null)[] = []
  const onHeldBack = vi.fn()
  const active = await openActiveVault({
    claims: CLAIMS,
    remote: 'syv-ai/notes',
    repo: await preparedRepo(dir),
    onHeldBack,
    onSnapshot: snaps.push,
    onSyncState: () => {},
    onCommitted: (paths) => committed.push(paths),
    timings,
    ...(activity === undefined ? {} : { activity }),
  })
  open.push(active)
  return { active, snaps, dir, origin, committed, onHeldBack }
}

describe('ActiveVault — snapshot', () => {
  it.each(['Draft.local.md', 'private.local.notes/Draft.md'])(
    'rescans after %s changes without watching private runtime state',
    async (path) => {
      const { active, snaps, dir } = await vault(
        {
          rescanDebounceMs: 40,
          commitQuietMs: 60_000,
          healIntervalMs: 60_000,
          pullIntervalMs: 60_000,
          pushQuietMs: 60_000,
        },
        async (dir) => {
          await mkdir(join(dir, '.holi', 'state'), { recursive: true })
          await mkdir(join(dir, path, '..'), { recursive: true })
        },
      )
      await waitFor('initial snapshot', () => snaps.count > 0)
      const initialCount = snaps.count
      await writeFile(join(dir, path), '# Draft\n')
      await waitFor(
        'local Markdown snapshot',
        () =>
          snaps.count > initialCount && active.snapshot().files.some((file) => file.path === path),
        5_000,
      )

      const afterLocalNote = snaps.count
      await writeFile(join(dir, '.holi', 'state', 'private.local.json'), '{}')
      await writeFile(join(dir, '.holi', 'state', 'private.local.md'), '# Runtime\n')
      await writeFile(join(dir, '.env.local.md'), '# Secret\n')
      await sleep(250)
      expect(snaps.count).toBe(afterLocalNote)
    },
  )
  it('drains a failed held-back override before commitNow returns', async () => {
    const { active, dir } = await vault({
      rescanDebounceMs: 60_000,
      commitQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    await writeFile(join(dir, 'large.bin'), Buffer.alloc(10 * 1024 * 1024 + 1))
    await active.commitNow()
    await waitFor('the file to be held back', () =>
      active.heldBack().some((file) => file.path === 'large.bin'),
    )

    let release!: () => void
    let entered!: () => void
    const insideCommit = new Promise<void>((resolve) => (entered = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const commit = vi.spyOn(active.repo, 'commitFileNoVerify').mockImplementation(async () => {
      entered()
      await blocked
      throw new Error('override failed')
    })
    const override = active.commitHeldBack('large.bin')
    await insideCommit

    let drained = false
    const drain = active.commitNow().then((sha) => {
      drained = true
      return sha
    })
    await sleep(100)
    expect(drained).toBe(false)

    release()
    await expect(override).rejects.toThrow('override failed')
    expect(await drain).not.toBe('busy')
    commit.mockRestore()
  })

  it('commits an override through history events and the scheduled remote push', async () => {
    const { active, dir, origin, committed } = await vault({
      rescanDebounceMs: 60_000,
      commitQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
      pushQuietMs: 100,
    })
    await writeFile(join(dir, 'large.bin'), Buffer.alloc(10 * 1024 * 1024 + 1))
    await active.commitNow()
    await waitFor('the file to be held back', () =>
      active.heldBack().some((file) => file.path === 'large.bin'),
    )

    await active.commitHeldBack('large.bin')

    expect(committed).toContainEqual(['large.bin'])
    await waitFor('the scheduled push', async () => {
      const remote = await plainGit(origin, ['rev-parse', 'refs/heads/main']).catch(() => '')
      return remote !== '' && remote === (await active.repo.head())
    })
    expect(await plainGit(origin, ['cat-file', '-s', 'HEAD:large.bin'])).toBe(
      String(10 * 1024 * 1024 + 1),
    )
  })

  it('scans on open, before any event fires', async () => {
    const { active } = await vault()
    expect(paths(active.snapshot())).toEqual(['README.md'])
  })

  it('rescans and autosaves a note created between the opening scan and watcher readiness', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const snaps = snapshots()
    const before = Number(await plainGit(dir, ['rev-list', '--count', 'HEAD']))
    const actualWatchVault = vaultWatcher.watchVault
    const watchSpy = vi.spyOn(vaultWatcher, 'watchVault').mockImplementation(async (args) => {
      await writeFile(join(dir, 'between-scan-and-watch.md'), '# Between\n', 'utf8')
      return actualWatchVault(args)
    })
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: await preparedRepo(dir),
      onSnapshot: snaps.push,
      onSyncState: () => {},
      timings: {
        rescanDebounceMs: 60_000,
        commitQuietMs: 100,
        healIntervalMs: 60_000,
        pullIntervalMs: 60_000,
      },
    })
    open.push(active)
    watchSpy.mockRestore()

    await waitFor('the post-readiness opening snapshot', () =>
      paths(active.snapshot()).includes('between-scan-and-watch.md'),
    )
    await waitFor(
      'the opening autosave commit',
      async () => Number(await plainGit(dir, ['rev-list', '--count', 'HEAD'])) === before + 1,
    )

    expect(paths(snaps.last)).toContain('between-scan-and-watch.md')
    expect((await active.repo.status()).dirty).toBe(false)
  })

  it('rescans after a watcher event arrives during the opening rescan', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const snaps = snapshots()
    const actualWatchVault = vaultWatcher.watchVault
    let onChange: (() => void) | undefined
    const watchSpy = vi.spyOn(vaultWatcher, 'watchVault').mockImplementation(async (args) => {
      onChange = args.onChange
      return actualWatchVault(args)
    })
    const actualScan = vaultStore.scanVault
    let releaseScan!: () => void
    let scanStarted!: () => void
    const started = new Promise<void>((resolve) => (scanStarted = resolve))
    const blocked = new Promise<void>((resolve) => (releaseScan = resolve))
    let scanCount = 0
    const scanSpy = vi.spyOn(vaultStore, 'scanVault').mockImplementation(async (...args) => {
      const snapshot = await actualScan(...args)
      if (++scanCount === 2) {
        scanStarted()
        await blocked
      }
      return snapshot
    })

    const activePromise = openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: await preparedRepo(dir),
      onSnapshot: snaps.push,
      onSyncState: () => {},
      timings: {
        rescanDebounceMs: 20,
        commitQuietMs: 60_000,
        healIntervalMs: 60_000,
        pullIntervalMs: 60_000,
      },
    })
    await started
    await writeFile(join(dir, 'during-rescan.md'), '# During rescan\n', 'utf8')
    onChange!()
    const staleSnapshot = snaps.next()
    releaseScan()
    await staleSnapshot
    expect(paths(snaps.last)).not.toContain('during-rescan.md')
    const active = await activePromise
    open.push(active)
    watchSpy.mockRestore()
    scanSpy.mockRestore()

    await waitFor('the queued snapshot rescan', () =>
      paths(active.snapshot()).includes('during-rescan.md'),
    )
    expect(paths(active.snapshot())).toContain('during-rescan.md')
  })

  it('pushes a snapshot when a note appears', async () => {
    const { active, snaps, dir } = await vault({ rescanDebounceMs: 30 })

    await writeFile(join(dir, 'hello.md'), '# Hello\n', 'utf8')
    await snaps.next()

    expect(paths(snaps.last)).toEqual(['README.md', 'hello.md'])
    expect(paths(active.snapshot())).toEqual(['README.md', 'hello.md'])
  })

  it('parses a task file into the snapshot, not just its path', async () => {
    const { snaps, dir } = await vault({ rescanDebounceMs: 30 })

    await writeFile(
      join(dir, 'task.ship-it.md'),
      '---\ntitle: Ship it\nstatus: todo\n---\n\nbody\n',
      'utf8',
    )
    await waitFor(
      'the parsed task snapshot',
      () =>
        snaps.last.claimed.tasks?.items.some((task) => task.path === 'task.ship-it.md') ?? false,
      SETTLE,
    )

    expect(snaps.last.claimed.tasks!.items.map((t) => t.path)).toEqual(['task.ship-it.md'])
  })

  it('pushes a snapshot when a file is deleted', async () => {
    const { snaps, dir } = await vault({ rescanDebounceMs: 30 })

    await rm(join(dir, 'README.md'))
    await snaps.next()

    expect(paths(snaps.last)).toEqual([])
  })

  it('stops pushing after close()', async () => {
    const { active, snaps, dir } = await vault({ rescanDebounceMs: 30, healIntervalMs: 80 })
    await active.close()
    const before = snaps.count

    await writeFile(join(dir, 'after.md'), 'too late\n', 'utf8')
    await sleep(SETTLE)

    expect(snaps.count).toBe(before)
  })

  it('leaves no timer running after close()', async () => {
    const { active, snaps } = await vault({ healIntervalMs: 50 })
    await active.close()
    const before = snaps.count

    await sleep(SETTLE)
    expect(snaps.count).toBe(before)
  })

  it('survives the vault directory disappearing under it', async () => {
    const { active, dir } = await vault({ healIntervalMs: 50 })
    await rm(dir, { recursive: true, force: true })
    await sleep(300)

    expect(active.snapshot().docs).toEqual([])
  })
})

describe('ActiveVault — commit', () => {
  const count = async (dir: string) => Number(await plainGit(dir, ['rev-list', '--count', 'HEAD']))
  const subject = async (dir: string) => plainGit(dir, ['log', '-1', '--format=%s'])

  const quick = { rescanDebounceMs: 30, commitQuietMs: 60, healIntervalMs: 60_000 }

  it('commits a dirty tree once the edits stop', async () => {
    const { active, dir } = await vault(quick)
    const before = await count(dir)

    await writeFile(join(dir, 'note.md'), 'a thought\n', 'utf8')
    await waitFor('the autosave commit', async () => (await count(dir)) === before + 1)

    expect((await active.repo.status()).dirty).toBe(false)
  })

  it('commits a tree that was ALREADY dirty when the vault opened', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const repo = await preparedRepo(dir)
    await writeFile(join(dir, 'left-behind.md'), 'from before we were watching\n', 'utf8')
    await sleep(QUIESCE)
    const before = await count(dir)

    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    open.push(active)

    expect(await count(dir)).toBe(before + 1)
    expect((await active.repo.status()).dirty).toBe(false)
  })

  it('holds an oversized file out of the commit, keeping the tree clean', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const repo = await preparedRepo(dir)
    await mkdir(join(dir, '.holi/settings'), { recursive: true })
    await writeFile(join(dir, SETTINGS_FILE), '{"maxCommittedFileBytes": 1024}', 'utf8')
    await writeFile(join(dir, '.gitignore'), '*.local.*\n', 'utf8')
    await writeFile(join(dir, 'note.md'), 'a thought\n', 'utf8')
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(2000), 'utf8')
    await sleep(QUIESCE)

    const held: HeldBackFile[][] = []
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      onHeldBack: (f) => held.push(f),
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    open.push(active)

    expect((await active.repo.status()).dirtyPaths).toEqual(['big.bin'])
    expect(active.syncState()).toEqual({ kind: 'unsynced', ahead: 1, behind: 0 })
    expect(active.heldBack()).toEqual([{ path: 'big.bin', bytes: 2000, limit: 1024 }])
    expect(held.at(-1)).toEqual([{ path: 'big.bin', bytes: 2000, limit: 1024 }])
    await expect(readFile(join(dir, 'big.bin'), 'utf8')).resolves.toHaveLength(2000)
    expect(JSON.parse(await readFile(join(dir, HELD_BACK_FILE), 'utf8'))).toEqual({
      paths: ['big.bin'],
    })
    await rm(join(dir, 'big.bin'))
    await active.commitNow()
    await expect(readFile(join(dir, HELD_BACK_FILE), 'utf8')).rejects.toThrow()
  })

  it('applies a changed size cap to the next commit, not the next open', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: await preparedRepo(dir),
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    open.push(active)

    await mkdir(join(dir, '.holi/settings'), { recursive: true })
    await writeFile(join(dir, SETTINGS_FILE), 'maxCommittedFileBytes: 1024\n', 'utf8')
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(2000), 'utf8')
    await active.commitNow()

    expect(active.heldBack()).toEqual([{ path: 'big.bin', bytes: 2000, limit: 1024 }])
    await expect(readFile(join(dir, '.git/hooks/pre-commit'), 'utf8')).resolves.toContain(
      'limit=1024',
    )
  })

  it('does not spin an empty commit when only held-back files remain', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const repo = await preparedRepo(dir)
    await mkdir(join(dir, '.holi/settings'), { recursive: true })
    await writeFile(join(dir, SETTINGS_FILE), '{"maxCommittedFileBytes": 1024}', 'utf8')
    await writeFile(join(dir, '.gitignore'), '*.local.*\n', 'utf8')
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(2000), 'utf8')
    await sleep(QUIESCE)

    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    open.push(active)
    const after = await count(dir)

    expect(await active.commitNow()).toBeNull()
    expect(await count(dir)).toBe(after)
  })

  it('commits nothing, and complains about nothing, when the tree is clean', async () => {
    const { dir } = await vault({ ...quick, healIntervalMs: 60 })
    const before = await count(dir)

    await sleep(SETTLE)
    expect(await count(dir)).toBe(before)
  })

  it('coalesces a burst into ONE commit', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const before = await count(dir)
    const committed: (string[] | null)[] = []
    const commitWaiters: (() => void)[] = []
    let onChange!: () => void
    const watchSpy = vi.spyOn(vaultWatcher, 'watchVault').mockImplementation(async (args) => {
      onChange = args.onChange
      return { close: async () => {} }
    })
    vi.useFakeTimers()
    let active: ActiveVault | undefined
    try {
      active = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/notes',
        repo: await preparedRepo(dir),
        onSnapshot: () => {},
        onSyncState: () => {},
        onCommitted: (paths) => {
          committed.push(paths)
          commitWaiters.shift()?.()
        },
        timings: {
          rescanDebounceMs: 30,
          commitQuietMs: 120,
          healIntervalMs: 60_000,
          pullIntervalMs: 60_000,
        },
      })
      open.push(active)
      watchSpy.mockRestore()

      for (let i = 0; i < 10; i++) {
        await writeFile(join(dir, `n${i}.md`), `${i}\n`, 'utf8')
        onChange()
        if (i < 9) await vi.advanceTimersByTimeAsync(50)
        await vi.advanceTimersByTimeAsync(0)
        expect(committed).toEqual([])
        expect(await count(dir)).toBe(before)
      }

      await vi.advanceTimersByTimeAsync(119)
      await vi.advanceTimersByTimeAsync(0)
      expect(committed).toEqual([])
      expect(await count(dir)).toBe(before)

      const firstCommit = new Promise<void>((resolve) => commitWaiters.push(resolve))
      await vi.advanceTimersByTimeAsync(1)
      await firstCommit
      expect(committed).toHaveLength(1)
      expect(await count(dir)).toBe(before + 1)
      expect(await plainGit(dir, ['show', '--pretty=format:', '--name-only', 'HEAD'])).toEqual(
        Array.from({ length: 10 }, (_, i) => `n${i}.md`).join('\n'),
      )

      await writeFile(join(dir, 'next.md'), 'next\n', 'utf8')
      onChange()
      await vi.advanceTimersByTimeAsync(119)
      await vi.advanceTimersByTimeAsync(0)
      expect(committed).toHaveLength(1)
      expect(await count(dir)).toBe(before + 1)
      const secondCommit = new Promise<void>((resolve) => commitWaiters.push(resolve))
      await vi.advanceTimersByTimeAsync(1)
      await secondCommit
      expect(committed).toEqual([expect.any(Array), ['next.md']])
      expect(await count(dir)).toBe(before + 2)
      expect(await plainGit(dir, ['show', '--pretty=format:', '--name-only', 'HEAD'])).toBe(
        'next.md',
      )
    } finally {
      watchSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('commits a file the watcher never reported', async () => {
    const { dir } = await vault({ rescanDebounceMs: 60_000, healIntervalMs: 80 })
    const before = await count(dir)

    await writeFile(join(dir, 'unseen.md'), 'nobody told us\n', 'utf8')
    await waitFor('the heal tick to commit it', async () => (await count(dir)) === before + 1)
  })

  it('names the file in the message when one file changed', async () => {
    const { dir } = await vault(quick)
    await writeFile(join(dir, 'roadmap.md'), 'plans\n', 'utf8')
    await waitFor('the commit', async () => (await subject(dir)) !== 'seed')

    expect(await subject(dir)).toBe('Update roadmap.md')
  })

  it('names a count in the message when several changed', async () => {
    const { active, dir } = await vault({ commitQuietMs: 60_000, healIntervalMs: 60_000 })
    for (const n of ['a', 'b', 'c']) await writeFile(join(dir, `${n}.md`), `${n}\n`, 'utf8')
    await active.commitNow()

    expect(await subject(dir)).toBe('Update 3 files')
  })

  it('commitNow() commits without waiting for the timer', async () => {
    const { active, dir } = await vault({ commitQuietMs: 60_000, healIntervalMs: 60_000 })
    const before = await count(dir)

    await writeFile(join(dir, 'saved.md'), 'now\n', 'utf8')
    const sha = await active.commitNow()

    expect(sha).not.toBeNull()
    expect(await count(dir)).toBe(before + 1)
  })

  it('waits for a resume merge to finish before close returns', async () => {
    const { active } = await vault({ commitQuietMs: 60_000, healIntervalMs: 60_000 })
    let pulling!: () => void
    let releasePull!: () => void
    const startedPull = new Promise<void>((resolve) => (pulling = resolve))
    const pullGate = new Promise<void>((resolve) => (releasePull = resolve))
    const events: string[] = []
    active.repo.pull = async () => {
      pulling()
      await pullGate
      events.push('merge finished')
      return { kind: 'up-to-date' }
    }
    active.pause('the assistant is working')
    active.resume()
    await startedPull
    const closing = active.close().then(() => events.push('closed'))
    await sleep(20)
    releasePull()
    await closing
    expect(events).toEqual(['merge finished', 'closed'])
  })

  it('settles the turn with one autosave on resume and still pulls', async () => {
    const { active, dir, onHeldBack } = await vault({
      commitQuietMs: 60_000,
      healIntervalMs: 60_000,
    })
    const repo = active.repo
    const commit = repo.commitAll.bind(repo)
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    repo.commitAll = async (...args) => {
      started()
      await gate
      return commit(...args)
    }
    const pull = repo.pull.bind(repo)
    let finished!: (result: Awaited<ReturnType<typeof pull>>) => void
    const pulled = new Promise<Awaited<ReturnType<typeof pull>>>((resolve) => (finished = resolve))
    let pulling!: () => void
    let releasePull!: () => void
    const startedPull = new Promise<void>((resolve) => (pulling = resolve))
    const pullGate = new Promise<void>((resolve) => (releasePull = resolve))
    repo.pull = async (...args) => {
      pulling()
      await pullGate
      const result = await pull(...args)
      finished(result)
      return result
    }
    active.pause('the assistant is working')
    await writeFile(join(dir, 'turn.md'), 'the work\n', 'utf8')
    onHeldBack.mockClear()

    active.resume()
    await entered
    const settling = active.commitNow('turn')
    release()
    try {
      expect(await settling).toBe(await repo.head())
      await startedPull
      expect(onHeldBack).toHaveBeenCalledOnce()
      active.pause('the assistant is working')
      active.resume()
      expect(await active.commitNow('turn')).toBe('busy')
    } finally {
      releasePull()
    }
    expect(await pulled).toMatchObject({ kind: 'up-to-date' })
    await active.drainSync()
  })

  it('settles the turn with a fresh attempt if the resume commit failed', async () => {
    const { active, dir } = await vault({ commitQuietMs: 60_000, healIntervalMs: 60_000 })
    const repo = active.repo
    const before = await repo.head()
    active.pause('the assistant is working')
    await writeFile(join(dir, 'turn.md'), 'the work\n', 'utf8')
    vi.spyOn(repo, 'commitAll').mockRejectedValueOnce(new Error('index.lock'))
    active.resume()
    const settled = await active.commitNow('turn')
    expect(settled).not.toBeNull()
    expect(settled).not.toBe(before)
    expect(settled).toBe(await repo.head())
    await active.drainSync()
  })

  it('commitNow() during a commit already running answers with that commit', async () => {
    const { active, dir } = await vault({ commitQuietMs: 60_000, healIntervalMs: 60_000 })
    const repo = active.repo
    const commit = repo.commitAll.bind(repo)
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    repo.commitAll = async (...args) => {
      started()
      await gate
      return commit(...args)
    }
    await writeFile(join(dir, 'turn.md'), 'the work\n', 'utf8')
    const first = active.commitNow()
    await entered
    const second = active.commitNow()
    release()
    const sha = await first
    expect(sha).not.toBeNull()
    expect(await second).toBe(sha)

    const entered2 = new Promise<void>((resolve) => (started = resolve))
    const gate2 = new Promise<void>((resolve) => (release = resolve))
    repo.commitAll = async (...args) => {
      started()
      await gate2
      return commit(...args)
    }
    await writeFile(join(dir, 'turn.md'), 'more work\n', 'utf8')
    active.pause('the assistant is working')
    active.resume()
    await entered2
    const third = active.commitNow('turn')
    await writeFile(join(dir, 'saved.md'), 'flushed\n', 'utf8')
    const fourth = active.commitNow()
    release()
    const running = await third
    const after = await fourth
    expect(after).not.toBeNull()
    expect(after).not.toBe(running)
    expect((await repo.status()).dirty).toBe(false)
  })

  it('reports the paths a commit took, so open files can refresh their history', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const committed: (string[] | null)[] = []
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: await preparedRepo(dir),
      onSnapshot: () => {},
      onSyncState: () => {},
      onCommitted: (paths) => committed.push(paths),
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    open.push(active)

    await writeFile(join(dir, 'task.buy-milk.md'), '# buy milk\n', 'utf8')
    await active.commitNow()
    expect(committed).toEqual([['task.buy-milk.md']])

    await active.commitNow()
    expect(committed).toHaveLength(1)
  })

  it('deliverNow joins a commit already in flight before verifying and pushing', async () => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    const repo = active.repo
    const commit = repo.commitAll.bind(repo)
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    repo.commitAll = async (...args) => {
      started()
      await gate
      return commit(...args)
    }
    await writeFile(join(dir, 'settled.md'), 'current\n')
    const committing = active.commitNow()
    await entered
    let verified = false
    const delivery = active.deliverNow('settled.md', async () => {
      verified = true
      return (await plainGit(dir, ['show', 'HEAD:settled.md'])) === 'current'
    })
    await sleep(20)
    expect(verified).toBe(false)
    release()
    await committing
    expect(await delivery).toBe(true)
    expect(verified).toBe(true)
    expect(await plainGit(origin, ['show', 'main:settled.md'])).toBe('current')
  })

  it('releases a failed CLI reservation when the commit hook leaves HEAD unchanged', async () => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    const core = createCoreServices({
      get: () => active,
      members: { get: () => [] } as never,
      reports: createUiReports(),
    })('syv-ai/notes', dir)
    const hook = join(dir, '.git', 'hooks', 'commit-msg')
    await active.drainSync()
    await writeFile(join(dir, 'prior.md'), 'already committed\n')
    await active.commitNow()
    expect(await plainGit(origin, ['ls-tree', '--name-only', 'main', '--', 'prior.md'])).toBe('')
    await writeFile(hook, '#!/bin/sh\necho "no ticket number" >&2\nexit 1\n', { mode: 0o755 })
    await writeFile(join(dir, 'note.md'), 'note remains local\n')

    const noteRevision = createHash('sha256').update('note remains local\n').digest('hex')
    const result = await core.settle('note.md', noteRevision)
    expect(result).toMatchObject({ pushed: false, phase: 'commit', reason: 'no-commit' })
    await active.pushNow()
    await waitFor(
      'the prior commit to reach origin without settling it',
      async () =>
        (await plainGit(origin, ['show', 'main:prior.md']).catch(() => '')) === 'already committed',
    )
    expect(await plainGit(origin, ['ls-tree', '--name-only', 'main', '--', 'note.md'])).toBe('')
    expect(await readFile(join(dir, 'note.md'), 'utf8')).toBe('note remains local\n')

    await writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    expect(await core.settle('note.md', noteRevision)).toMatchObject({
      pushed: true,
      phase: 'complete',
    })
  })

  it.each(['worktree', 'index'])('keeps a refused %s rewrite from a later push', async (target) => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      healIntervalMs: 60_000,
      pushQuietMs: 60_000,
    })
    await active.drainSync()
    const core = createCoreServices({
      get: () => active,
      members: { get: async () => [] } as never,
      reports: createUiReports(),
    })(active.remote, dir)
    if (target === 'index') {
      await plainGit(dir, ['config', 'filter.strip.clean', "sed '/wanted/d'"])
      await writeFile(join(dir, '.git', 'info', 'attributes'), 'note.md filter=strip\n')
    }
    const hook = join(dir, '.git', 'hooks', 'commit-msg')
    const rewrite = target === 'worktree' ? 'echo rewritten > note.md' : ''
    await writeFile(hook, '#!/bin/sh\n' + rewrite + '\nexit 1\n', { mode: 0o755 })
    await writeFile(join(dir, 'note.md'), 'wanted\n')
    const revision = createHash('sha256').update('wanted\n').digest('hex')
    expect(await core.settle('note.md', revision)).toMatchObject({ pushed: false })
    await rm(hook)
    await active.commitNow()
    await active.pushNow()
    expect(await plainGit(dir, ['ls-tree', '--name-only', 'HEAD', '--', 'note.md'])).toBe('note.md')
    expect(await plainGit(origin, ['ls-tree', '--name-only', 'main', '--', 'note.md'])).toBe('')
  })

  it('keeps a hook-rejected CLI commit from auto-pushing until a verified retry', async () => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      pushQuietMs: 80,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    await plainGit(dir, ['config', 'filter.strip.clean', "sed '/REJECTED/d'"])
    await writeFile(join(dir, '.git', 'info', 'attributes'), 'note.md filter=strip\n')
    const rejected = 'wanted\nREJECTED\n'
    await writeFile(join(dir, 'note.md'), rejected)
    const rejectedDelivery = await active.deliverNow(
      'note.md',
      async () => (await plainGit(dir, ['show', 'HEAD:note.md'])) === rejected.trimEnd(),
    )
    expect(rejectedDelivery).toBe(false)
    await sleep(250)
    expect(await plainGit(origin, ['rev-parse', 'refs/heads/main'])).not.toBe(
      await plainGit(dir, ['rev-parse', 'HEAD']),
    )
    expect(await plainGit(origin, ['cat-file', '-e', 'main:note.md']).catch(() => '')).toBe('')

    await active.close()
    const reopened = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: openRepo(dir),
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: {
        commitQuietMs: 60_000,
        pushQuietMs: 60_000,
        healIntervalMs: 60_000,
        pullIntervalMs: 60_000,
      },
    })
    open.push(reopened)
    await sleep(100)
    expect(await plainGit(origin, ['cat-file', '-e', 'main:note.md']).catch(() => '')).toBe('')

    await writeFile(join(dir, 'other.md'), 'unrelated\n')
    expect(
      await reopened.deliverNow(
        'other.md',
        async () => (await plainGit(dir, ['show', 'HEAD:other.md'])) === 'unrelated',
      ),
    ).toBe(false)
    await sleep(250)
    expect(await plainGit(origin, ['cat-file', '-e', 'main:other.md']).catch(() => '')).toBe('')
    expect(await plainGit(origin, ['cat-file', '-e', 'main:note.md']).catch(() => '')).toBe('')

    const corrected = 'wanted\ncorrected\n'
    await writeFile(join(dir, 'note.md'), corrected)
    expect(
      await reopened.deliverNow(
        'note.md',
        async () => (await plainGit(dir, ['show', 'HEAD:note.md'])) === corrected.trimEnd(),
      ),
    ).toBe(true)
    await waitFor(
      'the corrected note to reach origin',
      async () =>
        (await plainGit(origin, ['show', 'main:note.md']).catch(() => '')) === corrected.trimEnd(),
    )
  })

  it.skipIf(process.platform === 'win32')(
    'opens and syncs with a linked state folder, writes nothing in it and says when pushes wait',
    async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      const elsewhere = await tmp('holi-elsewhere-')
      const said: string[] = []
      const { active, dir, origin } = await vault(
        { commitQuietMs: 60_000, pushQuietMs: 60_000, healIntervalMs: 60_000 },
        async (root) => {
          await mkdir(join(root, '.holi'), { recursive: true })
          await symlink(elsewhere, join(root, '.holi', 'state'))
          await plainGit(root, ['add', '-A'])
          await plainGit(root, ['commit', '-m', 'a linked folder'])
          await plainGit(root, ['push'])
        },
        ({ level }) => said.push(level),
      )
      await writeFile(join(dir, 'first.md'), 'first\n')
      await active.syncNow()
      expect(await plainGit(origin, ['show', 'main:first.md'])).toBe('first')
      expect(said).not.toContain('error')

      await writeFile(join(dir, 'note.md'), 'a note\n')
      expect(await active.deliverNow('note.md', async () => true)).toBe(false)

      expect(said).toContain('error')
      expect(await readdir(elsewhere)).toEqual([])
      errors.mockRestore()
    },
  )

  it('keeps a rejected follow-up commit quarantined after the first push', async () => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    const repo = active.repo
    const push = repo.push.bind(repo)
    let injected = false
    repo.push = async () => {
      const result = await push()
      if (!injected) {
        injected = true
        await writeFile(join(dir, 'delivery.md'), 'rejected follow-up\n')
      }
      return result
    }
    await writeFile(join(dir, 'delivery.md'), 'verified first commit\n')
    let verifications = 0
    expect(await active.deliverNow('delivery.md', async () => ++verifications === 1)).toBe(false)
    expect(verifications).toBe(2)
    await sleep(250)
    expect(await plainGit(origin, ['show', 'main:delivery.md'])).toBe('verified first commit')

    await active.close()
    const reopened = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: openRepo(dir),
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: {
        commitQuietMs: 60_000,
        pushQuietMs: 60_000,
        healIntervalMs: 60_000,
        pullIntervalMs: 60_000,
      },
    })
    open.push(reopened)
    await sleep(150)
    expect(await plainGit(origin, ['show', 'main:delivery.md'])).toBe('verified first commit')
  })

  it('deliverNow joins an in-flight push before finishing', async () => {
    const { active, dir, origin } = await vault({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
      healIntervalMs: 60_000,
      pullIntervalMs: 60_000,
    })
    const repo = active.repo
    const push = repo.push.bind(repo)
    let started!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => (started = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    repo.push = async () => {
      started()
      await gate
      return push()
    }
    await writeFile(join(dir, 'pushed.md'), 'current\n')
    await active.commitNow()
    const pushing = active.pushNow()
    await entered
    let verified = false
    const delivery = active.deliverNow('pushed.md', async () => {
      verified = true
      return true
    })
    await sleep(20)
    expect(verified).toBe(false)
    release()
    await pushing
    expect(await delivery).toBe(true)
    expect(verified).toBe(true)
    expect(await plainGit(origin, ['show', 'main:pushed.md'])).toBe('current')
  })

  it('commitNow() returns null and commits nothing on a clean tree', async () => {
    const { active, dir } = await vault(quick)
    const before = await count(dir)
    expect(await active.commitNow()).toBeNull()
    expect(await count(dir)).toBe(before)
  })

  it('stops committing while paused, and resumes', async () => {
    const { active, dir } = await vault(quick)
    await sleep(SETTLE)
    const before = await count(dir)

    active.pause('reconciling')
    await writeFile(join(dir, 'during.md'), 'x\n', 'utf8')
    await sleep(SETTLE)
    expect(await count(dir)).toBe(before)
    expect(active.syncState()).toEqual({ kind: 'paused', reason: 'reconciling', manual: true })

    await writeFile(join(dir, 'after.md'), 'y\n', 'utf8')
    active.resume()
    await waitFor('the work to be committed after resuming', async () => {
      const tracked = await plainGit(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])
      return tracked.includes('during.md') && tracked.includes('after.md')
    })
    await sleep(SETTLE)
    expect(await count(dir)).toBe(before + 1)
    const tracked = await plainGit(dir, ['ls-tree', '-r', '--name-only', 'HEAD'])
    expect(tracked).toContain('during.md')
    expect(tracked).toContain('after.md')
    expect((await active.repo.status()).dirty).toBe(false)
  })

  it('refuses to commit mid-merge', async () => {
    const origin = await makeRemote()
    const ours = await makeClone(origin)
    const theirs = await makeClone(origin, 'teammate')
    const repo = await preparedRepo(ours)
    await writeFile(join(theirs, 'README.md'), '# Theirs\n', 'utf8')
    await plainGit(theirs, ['add', '-A'])
    await plainGit(theirs, ['commit', '-m', 'theirs'])
    await plainGit(theirs, ['push', 'origin', 'main'])
    await writeFile(join(ours, 'README.md'), '# Ours\n', 'utf8')
    await plainGit(ours, ['add', '-A'])
    await plainGit(ours, ['commit', '-m', 'ours'])
    await plainGit(ours, ['fetch', 'origin'])
    await plainGit(ours, ['merge', 'origin/main']).catch(() => {})
    await sleep(QUIESCE)

    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: quick,
    })
    open.push(active)
    const before = await count(ours)

    await writeFile(join(ours, 'during-merge.md'), 'x\n', 'utf8')
    await waitFor('sync to report itself paused', () => active.syncState().kind === 'paused')
    expect(await count(ours)).toBe(before)
  })

  it('commits in an unborn repo — the first autosave of a new vault', async () => {
    const base = await tmp('holi-unborn-')
    const dir = join(base, 'fresh')
    await plainGit(base, ['init', '-b', 'main', dir])
    await plainGit(dir, ['config', 'user.name', 'Holi Test'])
    await plainGit(dir, ['config', 'user.email', 'test@holi.invalid'])
    const origin = await makeEmptyRemote()
    await plainGit(dir, ['remote', 'add', 'origin', origin])
    const repo = openRepo(dir, { resolveDefaultBranch: async () => 'main' })
    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    await sleep(QUIESCE)

    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/fresh',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: quick,
    })
    open.push(active)
    expect((await active.repo.status()).unborn).toBe(true)

    await writeFile(join(dir, 'first.md'), 'hello\n', 'utf8')
    await waitFor('the first commit of a brand-new vault', async () => {
      return (await plainGit(dir, ['log', '--oneline']).catch(() => '')) !== ''
    })

    expect(await count(dir)).toBe(1)
  })
})

describe('ActiveVault — sync', () => {
  const count = async (dir: string) => Number(await plainGit(dir, ['rev-list', '--count', 'HEAD']))

  async function withTeammate(
    timings?: Parameters<typeof openActiveVault>[0]['timings'],
    onCommitted?: (paths: string[] | null) => void,
  ) {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const teammate = await makeClone(origin, 'teammate')
    await sleep(QUIESCE)
    const snaps = snapshots()
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: await preparedRepo(dir),
      onSnapshot: snaps.push,
      onSyncState: () => {},
      onCommitted,
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, ...timings },
    })
    open.push(active)
    return { active, snaps, dir, teammate }
  }

  async function userGit(dir: string, args: string[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await plainGit(dir, args)
        return
      } catch (err) {
        if (attempt >= 20 || !/index\.lock/.test(String(err))) throw err
        await sleep(50)
      }
    }
  }

  async function theyPublish(teammate: string, rel: string, text: string) {
    await writeFile(join(teammate, rel), text, 'utf8')
    await plainGit(teammate, ['add', '-A'])
    await plainGit(teammate, ['commit', '-m', `write ${rel}`])
    await plainGit(teammate, ['push', 'origin', 'main'])
  }

  async function topicBehind(upstream: 'none' | 'main') {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await plainGit(dir, ['branch', '-m', 'topic'])
    await plainGit(dir, ['push', '-u', 'origin', 'topic'])
    await plainGit(origin, ['symbolic-ref', 'HEAD', 'refs/heads/topic'])
    const teammate = await makeClone(origin, 'teammate')
    await writeFile(join(teammate, 'remote.md'), 'remote change\n', 'utf8')
    await plainGit(teammate, ['add', '-A'])
    await plainGit(teammate, ['commit', '-m', 'remote topic change'])
    await plainGit(teammate, ['push', 'origin', 'topic'])
    await plainGit(dir, ['fetch', 'origin'])
    if (upstream === 'none') {
      await plainGit(dir, ['branch', '--unset-upstream'])
    } else {
      await plainGit(dir, ['branch', '--set-upstream-to=origin/main'])
    }
    await sleep(QUIESCE)
    const repo = openRepo(dir)
    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'topic' })
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)
    return active
  }

  it('counts commits behind the verified nonstandard default without an upstream', async () => {
    const active = await topicBehind('none')

    expect(active.syncState()).toEqual({ kind: 'unsynced', ahead: 0, behind: 1 })
  })

  it('counts commits behind the verified nonstandard default when upstream differs', async () => {
    const active = await topicBehind('main')

    expect(active.syncState()).toEqual({ kind: 'unsynced', ahead: 0, behind: 1 })
  })

  it('pulls on the interval, and the tree updates itself', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'theirs.md', 'their note\n')

    await waitFor(
      'their note to arrive',
      async () => (await readFile(join(dir, 'theirs.md'), 'utf8').catch(() => null)) !== null,
    )
    await waitFor('the tree to show it', () =>
      active.snapshot().docs.some((d) => d.path === 'theirs.md'),
    )
  })

  const going = new AbortController().signal

  it('syncs once under a hold, and says what the pull brought', async () => {
    const { active, dir, teammate } = await withTeammate()
    active.pause('the assistant is working')
    await writeFile(join(dir, 'mine.md'), 'my note\n', 'utf8')
    await theyPublish(teammate, 'theirs.md', 'their note\n')

    const came = await active.syncUnderHold(() => true, going)

    const brought = await active.repo.rangeFiles(came!.from, came!.to)
    expect(brought.map((file) => file.path)).toEqual(['theirs.md'])
    expect(came!.to).toBe(await active.repo.head())
    await active.drainSync()
    await plainGit(teammate, ['pull', '--no-rebase', 'origin', 'main'])
    expect(await readFile(join(teammate, 'mine.md'), 'utf8')).toBe('my note\n')
    expect(active.syncState().kind).toBe('paused')
    await writeFile(join(dir, 'later.md'), 'later\n', 'utf8')
    expect(await active.commitNow()).toBeNull()
    expect(await active.syncUnderHold(() => false, going)).toBeNull()
    expect((await active.repo.status()).dirtyPaths).toEqual(['later.md'])
  })

  it('leaves a file written while it fetches out of every commit of the round', async () => {
    const { active, dir, teammate } = await withTeammate()
    active.pause('the assistant is working')
    await theyPublish(teammate, 'theirs.md', 'their note\n')
    const pull = active.repo.pull.bind(active.repo)
    active.repo.pull = async (options) => {
      await writeFile(join(dir, 'answered.md'), 'after the yes\n', 'utf8')
      return pull(options)
    }
    const came = await active.syncUnderHold(() => true, going)
    expect(came!.to).toBe(await active.repo.head())
    expect((await active.repo.status()).dirtyPaths).toEqual(['answered.md'])
  })

  it('closes without merging when a resume pull is waiting for remote verification', async () => {
    const { active, dir, teammate } = await withTeammate()
    active.pause('the assistant is working')
    await theyPublish(teammate, 'theirs.md', 'their note\n')
    const before = await active.repo.head()
    let verifying!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (verifying = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    active.repo.pull = openRepo(dir, {
      resolveDefaultBranch: async () => {
        verifying()
        await gate
        return 'main'
      },
    }).pull
    active.resume()
    await started
    let closed = false
    const closing = active.close().then(() => (closed = true))
    try {
      await waitFor('vault close', () => closed, 1500)
    } finally {
      release()
      await closing
    }
    expect(await active.repo.head()).toBe(before)
    await expect(readFile(join(dir, 'theirs.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('merges nothing and reports no failure when a round is called off', async () => {
    const { active, teammate } = await withTeammate()
    active.pause('the assistant is working')
    await theyPublish(teammate, 'theirs.md', 'their note\n')
    const before = await active.repo.head()
    const stop = new AbortController()
    const pull = active.repo.pull.bind(active.repo)
    active.repo.pull = (options) => {
      const pulling = pull(options)
      stop.abort()
      return pulling
    }
    expect(await active.syncUnderHold(() => true, stop.signal)).toBeNull()
    expect(await active.repo.head()).toBe(before)
    expect(active.syncInfo().lastError).toBeNull()
  })

  it('does not push once the hold of a round is gone and another pause is on', async () => {
    const { active, dir } = await withTeammate()
    active.pause('the assistant is working')
    await writeFile(join(dir, 'mine.md'), 'my note\n', 'utf8')
    let held = true
    const pull = active.repo.pull.bind(active.repo)
    active.repo.pull = (options) => pull(options).finally(() => (held = false))
    const push = vi.spyOn(active.repo, 'push')
    await active.syncUnderHold(() => held, going)
    await active.drainSync()
    expect((await active.repo.status()).dirtyPaths).toEqual([])
    expect(push).not.toHaveBeenCalled()
  })

  it('backs out of a conflict met in a round, and shows it when the hold ends', async () => {
    const { active, dir, teammate } = await withTeammate()
    active.pause('the assistant is working')
    await writeFile(join(dir, 'same.md'), 'mine\n', 'utf8')
    await theyPublish(teammate, 'same.md', 'theirs\n')
    expect(await active.syncUnderHold(() => true, going)).toBeNull()
    expect((await active.repo.status()).merging).toBe(false)
    expect(await readFile(join(dir, 'same.md'), 'utf8')).toBe('mine\n')
    expect(active.syncState().kind).toBe('paused')
    active.resume()
    await active.drainSync()
    expect(active.syncState().kind).toBe('conflict')
  })

  it('reports a merged pull as history moving for any file', async () => {
    const committed: (string[] | null)[] = []
    const { teammate } = await withTeammate({ pullIntervalMs: 80 }, (paths) =>
      committed.push(paths),
    )
    await theyPublish(teammate, 'theirs.md', 'their note\n')
    await waitFor('the pull to report', () => committed.includes(null))
  })

  it('reports up-to-date when nothing has changed', async () => {
    const { active } = await withTeammate({ pullIntervalMs: 80 })
    await waitFor('a settled state', () => active.syncState().kind === 'up-to-date')
  })

  it('pushes a landed commit to the remote on the coalesce timer', async () => {
    const { active, dir, teammate } = await withTeammate({
      rescanDebounceMs: 30,
      commitQuietMs: 60,
      pushQuietMs: 120,
    })
    await writeFile(join(dir, 'mine.md'), 'auto-pushed\n', 'utf8')

    await waitFor('the commit to reach origin', async () => {
      await plainGit(teammate, ['fetch', 'origin'])
      const log = await plainGit(teammate, ['log', 'origin/main', '--oneline']).catch(() => '')
      return log.includes('mine.md')
    })
    await waitFor('the vault to settle up-to-date', () => active.syncState().kind === 'up-to-date')
  })

  it('an explicit push requested while another push is in flight follows it', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    let pushes = 0
    let running = 0
    let overlapped = false
    let started!: () => void
    const firstStarted = new Promise<void>((r) => (started = r))
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        push: async () => {
          const n = ++pushes
          running++
          if (running > 1) overlapped = true
          try {
            const result = await real.push()
            if (n === 1) {
              started()
              await gate
            }
            return result
          } finally {
            running--
          }
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: {
        commitQuietMs: 60_000,
        pushQuietMs: 60_000,
        pullIntervalMs: 60_000,
        healIntervalMs: 60_000,
      },
    })
    open.push(active)
    await firstStarted

    await writeFile(join(dir, 'late.md'), 'late\n', 'utf8')
    await plainGit(dir, ['add', 'late.md'])
    await plainGit(dir, ['commit', '-m', 'late'])

    const explicit = active.pushNow()
    const second = active.pushNow()
    release()
    await Promise.all([explicit, second])

    expect(await plainGit(origin, ['log', 'main', '--format=%s'])).toContain('late')
    expect(pushes).toBe(2)
    expect(overlapped).toBe(false)
  })

  it('shows offline with the waiting count when a push cannot reach the remote', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        status: async () => ({ ...(await real.status()), ahead: 2 }),
        push: async () => {
          throw new GitError('could not resolve host: github.com', 128, 'could not resolve host')
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await active.pushNow()
    await waitFor(
      'offline with the waiting count',
      () => JSON.stringify(active.syncState()) === JSON.stringify({ kind: 'offline', count: 2 }),
    )
  })

  it('says ahead and behind, not up to date, while a pull keeps declining', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const teammate = await makeClone(origin, 'teammate')
    await writeFile(join(teammate, 'theirs.md'), 'theirs\n', 'utf8')
    await plainGit(teammate, ['add', '-A'])
    await plainGit(teammate, ['commit', '-m', 'theirs'])
    await plainGit(teammate, ['push', 'origin', 'main'])
    await writeFile(join(dir, 'mine.md'), 'mine\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'mine'])
    await plainGit(dir, ['fetch', 'origin'])
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: { ...real, pull: async () => ({ kind: 'conflict' as const, paths: [] }) },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await active.pushNow()
    await waitFor('the unsynced state', () => active.syncState().kind === 'unsynced')
    expect(active.syncState()).toEqual({ kind: 'unsynced', ahead: 1, behind: 1 })
    expect(syncLabel(active.syncState()).text).toBe('1 ahead, 1 behind')
  })

  it('alerts once when sync keeps failing, and again only after it got through', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    let allowed = false
    let pushes = 0
    const alerts: string[] = []
    const lines: string[] = []
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        push: async () => {
          pushes++
          return allowed
            ? { kind: 'nothing-to-push' as const }
            : { kind: 'rejected' as const, reason: 'permission' as const }
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      onSyncFailing: (text) => alerts.push(text),
      activity: (entry) => lines.push(entry.message),
      timings: {
        commitQuietMs: 60_000,
        pushQuietMs: 60_000,
        pullIntervalMs: 60_000,
        healIntervalMs: 60_000,
      },
    })
    open.push(active)

    for (let i = 0; i < SYNC_ALERT_FAILURES && alerts.length === 0; i++) await active.pushNow()
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toContain(`failed ${SYNC_ALERT_FAILURES} times`)
    expect(alerts[0]).toContain('no write access')
    await active.pushNow()
    expect(alerts).toHaveLength(1)

    allowed = true
    await active.pushNow()
    expect(lines).toContain('Sync is getting through again')
    allowed = false
    const recoveredPushes = pushes
    for (let i = 1; i < SYNC_ALERT_FAILURES; i++) await active.pushNow()
    expect(alerts).toHaveLength(1)
    await active.pushNow()
    expect(pushes - recoveredPushes).toBe(SYNC_ALERT_FAILURES)
    expect(alerts).toHaveLength(2)
  })

  async function withFlakyPush(
    failing: () => boolean,
    failingAlertMs?: number,
    onPullCompleted?: () => void,
  ) {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const alerts: string[] = []
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        pull: async () => {
          const result = await real.pull()
          onPullCompleted?.()
          return result
        },
        push: async () => {
          if (!failing()) return { kind: 'nothing-to-push' as const }
          throw new GitError('could not resolve host: github.com', 128, 'could not resolve host')
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      onSyncFailing: (text) => alerts.push(text),
      timings: {
        pullIntervalMs: 60_000,
        healIntervalMs: 60_000,
        ...(failingAlertMs === undefined ? {} : { failingAlertMs }),
      },
    })
    open.push(active)
    return { active, alerts }
  }

  it('times an outage rather than counting each push it fails', async () => {
    const { active, alerts } = await withFlakyPush(() => true)
    for (let i = 0; i <= SYNC_ALERT_FAILURES; i++) await active.pushNow()
    expect(alerts).toEqual([])
  })

  it('does not alert, when the time is up, about a blip a later pull got past', async ({
    onTestFinished,
  }) => {
    let failing = false
    let pullCompleted = false
    const failingAlertMs = 800
    let alertTimeout: (() => void) | undefined
    const realSetTimeout = globalThis.setTimeout.bind(globalThis)
    const setTimeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, timeout, ...args) => {
        if (timeout === failingAlertMs && typeof handler === 'function') {
          alertTimeout = handler
          return realSetTimeout(handler, 60_000, ...args)
        }
        return realSetTimeout(handler, timeout, ...args)
      })
    onTestFinished(() => {
      setTimeoutSpy.mockRestore()
    })

    const { active, alerts } = await withFlakyPush(
      () => failing,
      failingAlertMs,
      () => {
        pullCompleted = true
      },
    )
    await active.pushNow()
    failing = true
    await active.pushNow()
    failing = false
    pullCompleted = false
    await active.retry()
    expect(pullCompleted).toBe(true)
    expect(alertTimeout).toBeDefined()
    expect(alerts).toEqual([])

    alertTimeout!()
    expect(alerts).toEqual([])
  })

  it('keeps a permission rejection failing after a successful pull', async ({ onTestFinished }) => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const failingAlertMs = 12_345
    let alertTimeout: (() => void) | undefined
    const realSetTimeout = globalThis.setTimeout.bind(globalThis)
    const setTimeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation((handler, timeout, ...args) => {
        if (timeout === failingAlertMs && typeof handler === 'function') {
          alertTimeout = handler
          return realSetTimeout(handler, 60_000, ...args)
        }
        return realSetTimeout(handler, timeout, ...args)
      })
    onTestFinished(() => {
      setTimeoutSpy.mockRestore()
    })
    const alerts: { text: string; afterPull: boolean }[] = []
    let pulled = false
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        pull: async () => {
          const result = await real.pull()
          pulled = true
          return result
        },
        push: async () => ({ kind: 'rejected' as const, reason: 'permission' as const }),
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      onSyncFailing: (text) => alerts.push({ text, afterPull: pulled }),
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, failingAlertMs },
    })
    open.push(active)

    await active.pushNow()
    await active.retry()
    expect(pulled).toBe(true)
    expect(alertTimeout).toBeDefined()
    alertTimeout!()
    expect(alerts).toHaveLength(1)
    expect(alerts[0].afterPull).toBe(true)
    expect(alerts[0].text).toContain('Sync has failed')
  })

  it('alerts on a conflict left waiting, naming its files, once the time is up', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const alerts: string[] = []
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: { ...real, pull: async () => ({ kind: 'conflict' as const, paths: ['a.md'] }) },
      onSnapshot: () => {},
      onSyncState: () => {},
      onSyncFailing: (text) => alerts.push(text),
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, failingAlertMs: 100 },
    })
    open.push(active)

    await active.retry()
    await waitFor('the conflict', () => active.syncState().kind === 'conflict')
    await waitFor('the alert', () => alerts.length > 0)
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toContain('1 file conflict: a.md')
  })

  it('reports a permission rejection as no-access, not offline', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        push: async () => ({ kind: 'rejected' as const, reason: 'permission' as const }),
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await active.pushNow()
    await waitFor('the no-access state', () => active.syncState().kind === 'no-access')
  })

  it('reports a conflict, leaves the tree clean, and stops retrying', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict to be reported', () => active.syncState().kind === 'conflict')
    expect(active.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })

    const status = await active.repo.status()
    expect(status.merging).toBe(false)
    expect(status.dirty).toBe(false)
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Ours\n')

    await sleep(500)
    expect(active.syncState().kind).toBe('conflict')
  })

  it('keeps a conflict visible and waits only for a turn using the same file', async () => {
    const { active, dir, teammate } = await withTeammate()
    await theyPublish(teammate, 'README.md', '# Theirs')
    await writeFile(join(dir, 'README.md'), '# Ours')
    await active.syncNow()
    const busy = { path: 'README.md', session: 'other', name: 'Draft release', turn: 'first' }
    let shared = true
    const moves: { from: string; to: string }[] = []
    active.pause('the assistant is working', {
      blocker: async (paths) => (shared && paths.includes(busy.path) ? busy : null),
      wait: async () => {},
      move: async (work) => {
        const range = await work()
        if (range) moves.push(range)
      },
    })
    expect(active.syncState()).toMatchObject({ kind: 'conflict' })
    await active.retry()
    expect(active.syncState().kind).toBe('conflict')
    expect(await active.reconcile()).toEqual({ kind: 'waiting', ...busy })
    expect((await active.repo.status()).merging).toBe(false)
    shared = false
    expect(await active.reconcile()).toMatchObject({ kind: 'open' })
    expect(await plainGit(dir, ['show', moves[0]!.to + ':README.md'])).toContain('<<<<<<<')
    shared = true
    expect(await active.reconcile()).toEqual({ kind: 'waiting', ...busy })
    expect(await active.abandon([])).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining(busy.name),
    })
    shared = false
    expect(await active.abandon([])).toMatchObject({ kind: 'abandoned' })
    expect(moves[1]).toEqual({ from: moves[0]!.to, to: moves[0]!.from })
  })

  it('reconcile() re-materialises the conflict in the tree for the agent', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')

    expect(await active.reconcile()).toMatchObject({ kind: 'open', paths: ['README.md'] })
    expect((await active.repo.status()).merging).toBe(true)
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toContain('<<<<<<<')
  })

  it('reports a live reconcile as `reconciling`, naming the files being resolved', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')

    await active.reconcile()
    expect(active.syncState()).toEqual({ kind: 'reconciling', paths: ['README.md'] })
  })

  it('calls a merge nobody asked Holi for `paused`, not `reconciling`', async () => {
    const { active, dir, teammate } = await withTeammate({
      pullIntervalMs: 80,
      healIntervalMs: 120,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')

    await userGit(dir, ['fetch', 'origin']).catch(() => {})
    await userGit(dir, ['merge', 'origin/main']).catch(() => {})
    await waitFor('the merge to be in the tree', async () => (await active.repo.status()).merging)

    await waitFor('the pause', () => active.syncState().kind === 'paused')
    expect(active.syncState().kind).toBe('paused')
  })

  it('abandon() takes the merge back out of the tree and restores the banner', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')
    await active.reconcile()
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toContain('<<<<<<<')

    await active.abandon([])

    expect((await active.repo.status()).merging).toBe(false)
    expect(await readFile(join(dir, 'README.md'), 'utf8')).not.toContain('<<<<<<<')
    expect(active.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })
  })

  it('commits what is on disk before it opens the merge, and opens it once', async () => {
    const { active, dir, teammate } = await withTeammate({
      pullIntervalMs: 60_000,
      healIntervalMs: 60_000,
      commitQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await active.syncNow()
    expect(active.syncState().kind).toBe('conflict')
    await writeFile(join(dir, 'other.md'), 'just written\n', 'utf8')

    const opened = { kind: 'open', paths: ['README.md'] }
    const both = await Promise.all([active.reconcile(), active.reconcile()])
    expect(both).toMatchObject([opened, opened])
    expect(both[0]).toEqual(both[1])

    expect(await plainGit(dir, ['show', 'HEAD:other.md'])).toContain('just written')
    expect(await active.abandon([])).toEqual({ kind: 'abandoned' })
    expect(await readFile(join(dir, 'other.md'), 'utf8')).toBe('just written\n')
  })

  it.each([false, true])(
    'knows its merge when the vault is opened again, dropped: %s',
    async (dropped) => {
      const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 60_000 })
      await theyPublish(teammate, 'README.md', '# Theirs\n')
      await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
      await active.syncNow()
      await active.reconcile()
      await active.close()
      if (dropped) await plainGit(dir, ['reset', '-q'])

      const again = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/notes',
        repo: openRepo(dir),
        onSnapshot: () => {},
        onSyncState: () => {},
        timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
      })
      open.push(again)

      if (!dropped) {
        expect(again.syncState()).toEqual({ kind: 'reconciling', paths: ['README.md'] })
        expect(await again.abandon([])).toEqual({ kind: 'abandoned' })
      }
      expect(again.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })
      expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Ours\n')
    },
  )

  it('holds a marked merge and never extends approval to a newer tip', async () => {
    const { active, dir, teammate } = await withTeammate({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', 'Theirs')
    await commitFile(dir, 'README.md', 'Ours')
    await active.reconcile()
    await plainGit(dir, ['commit', '-am', 'unfinished'])
    const oid = await plainGit(dir, ['rev-parse', 'HEAD'])
    const remote = await plainGit(dir, ['rev-parse', 'origin/main'])
    await active.syncNow()
    expect(active.syncState()).toEqual({ kind: 'markers', oid, paths: ['README.md'] })
    await commitFile(dir, 'other.md', 'next')
    await expect(active.pushAnyway(oid)).rejects.toThrow()
    expect(await plainGit(dir, ['ls-remote', 'origin', 'refs/heads/main'])).toContain(remote)
    const next = await plainGit(dir, ['rev-parse', 'HEAD'])
    expect(active.syncState()).toEqual({ kind: 'markers', oid: next, paths: ['README.md'] })
    await active.pushAnyway(next)
    expect(await plainGit(dir, ['ls-remote', 'origin', 'refs/heads/main'])).toContain(next)
    expect(active.syncState().kind).toBe('up-to-date')
  })

  it('keeps conflict markers out of autosave after git reset origin/main', async () => {
    const { active, dir, teammate } = await withTeammate({ commitQuietMs: 60_000 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await commitFile(dir, 'README.md', '# Ours\n')
    await active.reconcile()
    await plainGit(dir, ['reset', 'origin/main'])
    const remote = await plainGit(dir, ['rev-parse', 'origin/main'])
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toContain('<<<<<<<')

    expect(await active.commitNow()).toBeNull()
    await active.syncNow()

    expect(active.syncState()).toMatchObject({ kind: 'reconciling', halfway: true })
    expect(await plainGit(dir, ['rev-parse', 'HEAD'])).toBe(remote)
    expect(await plainGit(dir, ['ls-remote', 'origin', 'refs/heads/main'])).toContain(remote)
    const marked = await readFile(join(dir, 'README.md'), 'utf8')
    expect(marked).toContain('<<<<<<<')
    await active.close()

    const again = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: openRepo(dir),
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(again)
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe(marked)
    expect(await again.abandon([])).toEqual({ kind: 'loses', paths: ['README.md'] })
    expect(await again.abandon(['README.md'])).toEqual({ kind: 'abandoned' })
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Theirs\n')
  })

  it.each(['reset', 'merge --abort'])(
    'commits no half of a merge that git %s dropped',
    async (how) => {
      const { active, dir, teammate } = await withTeammate({ commitQuietMs: 60_000 })
      await theyPublish(teammate, 'README.md', '# Theirs\n')
      await commitFile(dir, 'README.md', '# Ours\n')
      await active.reconcile()

      await plainGit(dir, how.split(' '))
      await writeFile(join(dir, 'other.md'), 'mine\n', 'utf8')
      const sha = await active.commitNow()

      expect(await plainGit(dir, ['show', 'HEAD:README.md'])).toBe('# Ours')
      expect(sha === null).toBe(how === 'reset')
      expect(active.syncState().kind === 'reconciling').toBe(how === 'reset')
      if (how !== 'reset') return
      expect(await active.reconcile()).toMatchObject({ kind: 'open', paths: ['README.md'] })
      expect((await active.repo.status()).ownMerge?.inPlace).toBe(true)
    },
    60_000,
  )

  it.each(['migration', 'close'])('drains admitted abandon work before %s', async (action) => {
    const { active, dir, teammate } = await withTeammate({
      pullIntervalMs: 60_000,
      healIntervalMs: 60_000,
      commitQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await active.commitNow()
    await active.pushNow()
    await active.reconcile()
    let entered!: () => void
    let finish!: () => void
    const admitted = new Promise<void>((resolve) => (entered = resolve))
    const gate = new Promise<void>((resolve) => (finish = resolve))
    const abort = active.repo.abortMerge.bind(active.repo)
    let calls = 0
    active.repo.abortMerge = async (agreed) => {
      calls++
      entered()
      await gate
      return abort(agreed)
    }
    const abandoning = active.abandon([])
    await admitted
    if (action === 'migration') active.pause('PDF migration')
    let drained = false
    const draining = (action === 'migration' ? active.drainSync() : active.close()).then(
      () => (drained = true),
    )
    await sleep(20)
    expect(drained).toBe(false)
    await active.abandon([])
    expect(calls).toBe(1)
    finish()
    await abandoning
    await draining
    expect(drained).toBe(true)
    expect((await active.repo.status()).merging).toBe(false)
  })

  it('survives the agent turn ending — a turn is not the reconcile', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')
    await active.reconcile()

    active.pause('the assistant is working')
    active.resume()
    await sleep(SETTLE)

    expect(active.syncState()).toEqual({ kind: 'reconciling', paths: ['README.md'] })
  })

  it('abandons nothing while an agent works, and still names the open merge', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 60_000 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await commitFile(dir, 'README.md', '# Ours\n')
    const opened = await active.reconcile()

    active.pause('the assistant is working')
    expect(await active.abandon([])).toMatchObject({ kind: 'refused' })
    expect((await active.repo.status()).merging).toBe(true)
    expect(await active.reconcile()).toEqual(opened)

    active.resume()
    expect(await active.abandon([])).toEqual({ kind: 'abandoned' })
  })

  it.skipIf(process.platform === 'win32')(
    'says when a merge is only halfway in the vault, and commits nothing until it is out',
    async () => {
      const { active, dir, teammate } = await withTeammate({
        pullIntervalMs: 60_000,
        commitQuietMs: 60_000,
      })
      await commitFile(teammate, '.gitattributes', 'plan.md filter=big\n')
      await theyPublish(teammate, 'plan.md', 'base\n')
      await active.syncNow()
      await commitFile(teammate, 'plan.md', 'theirs\n')
      await theyPublish(teammate, 'README.md', '# Theirs\n')
      await commitFile(dir, 'README.md', '# Ours\n')
      const filter = (key: string, value: string) =>
        plainGit(dir, ['config', `filter.big.${key}`, value])
      await filter('required', 'true')
      await filter('clean', 'cat')
      await filter('smudge', 'false')

      const refused = await active.reconcile()
      expect(refused).toMatchObject({ kind: 'refused' })
      expect(JSON.stringify(refused)).toContain('plan.md')
      const halfway = { kind: 'reconciling', paths: ['README.md'], halfway: true }
      expect(active.syncState()).toEqual(halfway)
      await writeFile(join(dir, 'other.md'), 'mine\n', 'utf8')
      expect(await active.commitNow()).toBeNull()
      expect(await active.abandon([])).toMatchObject({ kind: 'refused' })
      expect(active.syncState()).toEqual(halfway)

      await filter('smudge', 'cat')
      expect(await active.abandon([])).toEqual({ kind: 'abandoned', restored: ['plan.md'] })
      expect(active.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })
      expect(await readFile(join(dir, 'plan.md'), 'utf8')).toBe('base\n')
      expect(await readFile(join(dir, 'other.md'), 'utf8')).toBe('mine\n')
    },
    60_000,
  )

  it('gives a turn joining during fetch the incoming tree rather than its own edits', async () => {
    const { active, dir, teammate } = await withTeammate()
    await theyPublish(teammate, 'README.md', '# Theirs')
    await commitFile(dir, 'README.md', '# Ours')
    const remerge = active.repo.remerge
    const incoming: string[] = []
    active.repo.remerge = async (options) => {
      active.pause('the assistant is working', {
        blocker: async () => null,
        wait: async () => {},
        move: async (work) => {
          const range = await work()
          if (range) incoming.push(range.to)
        },
      })
      return remerge(options)
    }
    expect(await active.reconcile()).toMatchObject({ kind: 'open' })
    expect(await plainGit(dir, ['show', incoming[0]! + ':README.md'])).toContain('<<<<<<<')
  })

  it('holds sync drain until an admitted reconcile settles and blocks new reconciliation', async () => {
    const { active, dir, teammate } = await withTeammate({
      pullIntervalMs: 60_000,
      healIntervalMs: 60_000,
      commitQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\\n')
    await writeFile(join(dir, 'README.md'), '# Ours\\n', 'utf8')
    await active.commitNow()
    await active.pushNow()
    expect(active.syncState().kind).toBe('conflict')

    let finishMerge: () => void = () => {}
    let mergeEntered: () => void = () => {}
    const mergeGate = new Promise<void>((resolve) => (finishMerge = resolve))
    const entered = new Promise<void>((resolve) => (mergeEntered = resolve))
    const realMerge = active.repo.remerge.bind(active.repo)
    active.repo.remerge = async () => {
      mergeEntered()
      await mergeGate
      return realMerge()
    }
    const reconciling = active.reconcile()
    await entered
    active.pause('PDF migration')
    let drained = false
    const drain = active.drainSync().then(() => (drained = true))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(drained).toBe(false)
    expect(await active.reconcile()).toMatchObject({ kind: 'refused' })
    finishMerge()
    await reconciling
    await drain
    expect(drained).toBe(true)
  })

  it('cancels remote verification when the vault closes during reconciliation', async () => {
    const { active } = await withTeammate({ pullIntervalMs: 60000 })
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let seen: AbortSignal | undefined
    active.repo.remerge = async (options) => {
      entered()
      const signal = options?.signal
      seen = signal
      if (!signal) throw new Error('missing cancellation')
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      throw signal.reason
    }
    const result = active.reconcile()
    await started
    await active.close()
    expect(seen?.aborted).toBe(true)
    expect(await result).toMatchObject({ kind: 'refused' })
  })

  it('reconcile() clears the banner when the merge now applies cleanly', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 80 })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await waitFor('the conflict banner', () => active.syncState().kind === 'conflict')

    await writeFile(join(dir, 'README.md'), '# Theirs\n', 'utf8')
    await userGit(dir, ['add', '-A'])
    await userGit(dir, ['commit', '-m', 'match theirs'])

    expect(await active.reconcile()).toEqual({ kind: 'settled' })
    expect(active.syncState().kind).not.toBe('conflict')
    expect((await active.repo.status()).merging).toBe(false)
  })

  it('keeps the conflict banner when someone checks out another branch by hand', async () => {
    const { active, dir, teammate } = await withTeammate({
      pullIntervalMs: 60_000,
      healIntervalMs: 60_000,
      commitQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await active.commitNow()
    await active.pushNow()
    expect(active.syncState().kind).toBe('conflict')

    await plainGit(dir, ['checkout', '-b', 'spike/idea'])
    await active.commitNow()
    expect(active.syncState().kind).toBe('paused')

    await plainGit(dir, ['checkout', 'main'])
    await active.commitNow()
    expect(active.syncState().kind).toBe('conflict')
  })

  it('does not call a lost index.lock "offline"', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    let pulls = 0
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        pull: async () => {
          pulls += 1
          throw new GitError(
            'git merge failed (128): fatal: Unable to create index.lock: File exists.',
            128,
            "fatal: Unable to create '/x/.git/index.lock': File exists.\n",
          )
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    active.onFocus()
    await waitFor('the pull to fail', () => pulls === 1)
    await waitFor('the state to settle after it', () => active.syncState().kind !== 'pulling')

    expect(active.syncState().kind).not.toBe('offline')
  })

  it('a focus arriving during a pull does not spend the throttle window', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    let pulls = 0
    let release = () => {}
    const firstPullHangs = new Promise<void>((r) => (release = r))
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        pull: async () => {
          pulls += 1
          if (pulls === 1) await firstPullHangs
          return { kind: 'up-to-date' as const }
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, focusThrottleMs: 60_000 },
    })
    open.push(active)

    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    try {
      active.onFocus()
      await waitFor('the first pull to start', () => pulls === 1)
      vi.setSystemTime(Date.now() + 61_000)
      active.onFocus()

      release()
      await waitFor('the first pull to finish', () => active.syncState().kind !== 'pulling')
      active.onFocus()

      await waitFor('a pull on the focus after the fetch', () => pulls === 2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not strand the vault when a push-recovery pull conflicts but names no paths', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const teammate = await makeClone(origin, 'teammate')
    await sleep(QUIESCE)
    const real = await preparedRepo(dir)
    let pulls = 0
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        push: async () => ({ kind: 'rejected' as const, reason: 'non-fast-forward' as const }),
        pull: async () => {
          pulls += 1
          if (pulls === 1) return { kind: 'conflict' as const, paths: [] }
          return real.pull()
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, focusThrottleMs: 0 },
    })
    open.push(active)

    await active.pushNow()
    expect(active.syncState().kind).not.toBe('conflict')

    await theyPublish(teammate, 'after-the-race.md', 'arrived\n')
    await waitFor('a pull after the empty conflict', async () => {
      active.onFocus()
      return (await readFile(join(dir, 'after-the-race.md'), 'utf8').catch(() => null)) !== null
    })
  })

  it('pulls past a held-back file, so a rejected push still recovers', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const teammate = await makeClone(origin, 'teammate')
    const repo = await preparedRepo(dir)
    await mkdir(join(dir, '.holi/settings'), { recursive: true })
    await writeFile(join(dir, SETTINGS_FILE), 'maxCommittedFileBytes: 1024\n', 'utf8')
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(2000), 'utf8')
    await theyPublish(teammate, 'theirs.md', 'theirs\n')
    await sleep(QUIESCE)
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await active.commitNow()
    await active.pushNow()
    const status = await active.repo.status()
    expect(status.dirtyPaths).toEqual(['big.bin'])
    expect([status.ahead, status.behind]).toEqual([0, 0])
  })

  const arrived = (dir: string, rel: string) =>
    readFile(join(dir, rel), 'utf8').then(
      () => true,
      () => false,
    )

  const syncUntil = (what: string, active: ActiveVault, done: () => Promise<boolean>) =>
    waitFor(what, async () => {
      await active.syncNow()
      return done()
    })
  const committed = async (dir: string, rel: string) =>
    (await plainGit(dir, ['ls-files'])).split('\n').includes(rel)

  it('pulls when the .gitignore is not UTF-8 and has none of Holi’s lines', async () => {
    const latin1 = Buffer.from('blåbær/\n', 'latin1')
    const origin = await makeRemote()
    const teammate = await makeClone(origin, 'teammate')
    await writeFile(join(teammate, '.gitignore'), latin1)
    await theyPublish(teammate, 'first.md', 'first\n')
    const dir = await makeClone(origin)
    const exclude = join(dir, '.git', 'info', 'exclude')
    await writeFile(exclude, latin1)
    const repo = await preparedRepo(dir)
    await writeFile(join(dir, 'scratchpad.local.md'), 'mine\n')
    await theyPublish(teammate, 'theirs.md', 'theirs\n')
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await syncUntil('their note', active, () => arrived(dir, 'theirs.md'))

    expect((await repo.status()).dirtyPaths).toEqual([])
    expect(await readFile(join(dir, '.gitignore'))).toEqual(latin1)
    const lines = await readFile(exclude)
    expect(lines.subarray(0, latin1.length)).toEqual(latin1)
    await installLocalExcludes(dir)
    expect(await readFile(exclude)).toEqual(lines)
  })

  describe.skipIf(process.platform === 'win32')('while git cannot use the .gitignore', () => {
    it('receives a correction with commits on both sides', async () => {
      const { active, dir, teammate } = await withTeammate({ healIntervalMs: 200 })
      await theyPublish(teammate, 'shared.md', 'base\n')
      await syncUntil('the shared note', active, () => arrived(dir, 'shared.md'))
      await symlink('nowhere', join(dir, '.gitignore'))
      await userGit(dir, ['add', '.gitignore'])
      await userGit(dir, ['commit', '-m', 'bad'])
      await userGit(dir, ['push', 'origin', 'HEAD:main'])
      await waitFor('the pause', () => active.syncState().kind === 'paused')

      await plainGit(teammate, ['pull', '--no-rebase', 'origin', 'main'])
      await rm(join(teammate, '.gitignore'))
      await theyPublish(teammate, '.gitignore', 'private/\n')
      await writeFile(join(dir, 'committed.md'), 'committed\n')
      await userGit(dir, ['add', 'committed.md'])
      await userGit(dir, ['commit', '-m', 'mine'])
      await writeFile(join(dir, 'shared.md'), 'mine\n')

      await syncUntil('the correction', active, () => arrived(dir, '.gitignore'))
      await waitFor('the edit to be committed', async () =>
        (await plainGit(dir, ['show', 'HEAD:shared.md'])).includes('mine'),
      )
      await waitFor('the pause to end', () => active.syncState().kind !== 'paused')
      expect(await readFile(join(dir, 'shared.md'), 'utf8')).toBe('mine\n')
    })

    it('leaves a held-back edit alone and pushes nothing when both sides have commits', async () => {
      const origin = await makeRemote()
      const dir = await makeClone(origin)
      const teammate = await makeClone(origin, 'teammate')
      const repo = await preparedRepo(dir)
      await commitFile(dir, SETTINGS_FILE, 'maxCommittedFileBytes: 1024\n')
      await mkdir(join(dir, '.gitignore'))
      await writeFile(join(dir, '.gitignore', 'notes.md'), 'in the folder\n')
      const heldBack = 'mine\n'.repeat(400)
      await writeFile(join(dir, 'README.md'), heldBack)
      await theyPublish(teammate, 'README.md', 'theirs\n')
      await plainGit(dir, ['fetch', 'origin'])
      const head = await repo.head()
      const merges = vi.spyOn(repo, 'pull')
      const pushes = vi.spyOn(repo, 'push')
      const active = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/notes',
        repo,
        onSnapshot: () => {},
        onSyncState: () => {},
        timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, commitQuietMs: 60_000 },
      })
      open.push(active)
      await active.drainSync()
      expect(pushes).not.toHaveBeenCalled()

      await active.syncNow()

      expect(merges.mock.settledResults).toMatchObject([
        { type: 'fulfilled', value: { kind: 'conflict', paths: [] } },
      ])
      expect(pushes).not.toHaveBeenCalled()
      expect(active.syncInfo().lastError).toContain('README.md')
      const reason = (await repo.status()).commitBlockedReason
      expect(reason).toBeDefined()
      expect(active.syncState()).toEqual({ kind: 'paused', reason })
      expect(await repo.head()).toBe(head)
      expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe(heldBack)
      expect(await readFile(join(dir, '.gitignore', 'notes.md'), 'utf8')).toBe('in the folder\n')
    })

    it('keeps a deletion a teammate’s edit meets, and says why nothing is pulled', async () => {
      const { active, dir, teammate } = await withTeammate({ healIntervalMs: 200 })
      const file = join(dir, '.gitignore')
      await mkdir(file)
      await rm(join(dir, 'README.md'))
      await waitFor('the pause', () => active.syncState().kind === 'paused')
      await theyPublish(teammate, 'README.md', 'theirs\n')

      await syncUntil('the refusal', active, async () =>
        (active.syncInfo().lastError ?? '').includes('README.md'),
      )
      expect(await arrived(dir, 'README.md')).toBe(false)

      await rm(file, { recursive: true })
      await waitFor(
        'the deletion to be committed',
        async () => !(await committed(dir, 'README.md')),
      )
    })

    it('shows a conflict before the pause', async () => {
      const { active, dir, teammate } = await withTeammate()
      await theyPublish(teammate, 'README.md', 'theirs\n')
      await writeFile(join(dir, 'README.md'), 'mine\n')
      await syncUntil('the conflict', active, async () => active.syncState().kind === 'conflict')

      await mkdir(join(dir, '.gitignore'))
      await writeFile(join(dir, 'other.md'), 'other\n')
      await active.commitNow()

      expect((await active.repo.status()).commitBlockedReason).toBeDefined()
      expect(active.syncState().kind).toBe('conflict')
    })

    it.each<[string, (exclude: string) => Promise<string>]>([
      [
        'is a link',
        async (exclude) => {
          const outside = join(await tmp('outside-'), 'exclude')
          await writeFile(outside, 'elsewhere\n')
          await rm(exclude)
          await symlink(outside, exclude)
          return outside
        },
      ],
      [
        'cannot be written',
        async (exclude) => {
          await writeFile(exclude, 'own line\n')
          await chmod(join(exclude, '..'), 0o555)
          return exclude
        },
      ],
    ])('opens and leaves .git/info/exclude alone when it %s', async (_, make) => {
      const dir = await makeClone(await makeRemote())
      const repo = await preparedRepo(dir)
      const info = join(dir, '.git', 'info')
      const file = await make(join(info, 'exclude'))
      const before = await readFile(file, 'utf8')
      try {
        const active = await openActiveVault({
          claims: CLAIMS,
          remote: 'syv-ai/notes',
          repo,
          onSnapshot: () => {},
          onSyncState: () => {},
        })
        open.push(active)
        expect(await readFile(file, 'utf8')).toBe(before)
        expect(await readFile(join(info, 'exclude'), 'utf8')).toBe(before)
      } finally {
        await chmod(info, 0o755)
      }
    })

    it('does not hold back a CLI note it refused once the file is corrected', async () => {
      const { active, dir } = await withTeammate({ healIntervalMs: 200, pushQuietMs: 20 })
      await mkdir(join(dir, '.gitignore'))
      await writeFile(join(dir, 'cli.md'), 'note\n')

      expect(await active.deliverNow('cli.md', async () => true)).toBe(false)

      await rm(join(dir, '.gitignore'), { recursive: true })
      await waitFor('the note to be pushed', async () =>
        (await plainGit(dir, ['ls-tree', '--name-only', 'origin/main'])).includes('cli.md'),
      )
    })
  })

  it('keeps Holi’s local files out of git in a worktree', async () => {
    const dir = await makeClone(await makeRemote())
    const worktree = join(await tmp('worktree-'), 'vault')
    await plainGit(dir, ['worktree', 'add', worktree, '-b', 'other'])

    await installLocalExcludes(worktree)

    await writeFile(join(worktree, 'scratchpad.local.md'), 'mine\n')
    expect(await plainGit(worktree, ['status', '--porcelain'])).toBe('')
  })

  it('logs a commit that keeps failing the same way once', async () => {
    const lines: string[] = []
    const dir = await makeClone(await makeRemote())
    const real = await preparedRepo(dir)
    let tries = 0
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo: {
        ...real,
        commitAll: async () => {
          tries++
          throw new Error('disk full')
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      activity: (entry) => void lines.push(entry.message),
    })
    open.push(active)
    await writeFile(join(dir, 'mine.md'), 'mine\n')

    await active.commitNow()
    await active.commitNow()

    expect(tries).toBeGreaterThan(1)
    expect(lines.filter((line) => line === 'Commit failed')).toHaveLength(1)
  })

  describe('while commits keep failing', () => {
    const quiet: Partial<SyncTimings> = {
      commitQuietMs: 60_000,
      healIntervalMs: 60_000,
      commitFailingMs: 1,
    }

    async function refuseByHook(dir: string) {
      const hook = join(dir, '.git', 'hooks', 'commit-msg')
      await writeFile(hook, '#!/bin/sh\necho "no ticket number" >&2\nexit 1\n', { mode: 0o755 })
      const note = join(dir, 'mine.md')
      await writeFile(note, 'mine\n')
      return { dir, hook, note }
    }

    async function failing(timings?: Partial<SyncTimings>) {
      const { active, dir } = await vault({ ...quiet, commitFailingMs: 0, ...timings })
      await active.drainSync()
      vi.spyOn(active.repo, 'commitAll').mockRejectedValue(new Error('disk full'))
      await writeFile(join(dir, 'mine.md'), 'mine\n')
      return { active, dir }
    }

    async function commitByHand(dir: string, rel: string) {
      await userGit(dir, ['add', rel])
      await userGit(dir, ['commit', '--no-verify', '-m', rel, '--', rel])
    }

    async function failTwice(active: ActiveVault) {
      await active.commitNow()
      expect(active.syncState().kind).not.toBe('paused')
      await active.commitNow()
      expect(active.syncState()).toMatchObject({ kind: 'paused', commitFailing: true })
    }

    it('pauses with the reason and still pulls', async () => {
      const { active, dir, teammate } = await withTeammate({ ...quiet, commitFailingMs: 0 })
      await theyPublish(teammate, 'theirs.md', 'theirs\n')
      await refuseByHook(dir)

      await syncUntil('their note', active, () => arrived(dir, 'theirs.md'))

      expect(active.syncState()).toMatchObject({ kind: 'paused', commitFailing: true })
      expect(syncLabel(active.syncState()).text).toContain('no ticket number')
    })

    it.each<[string, (vault: { dir: string; hook: string; note: string }) => Promise<void>]>([
      ['the hook is gone', ({ hook }) => rm(hook)],
      ['the note is gone', ({ note }) => rm(note)],
      ['the note is committed by hand', ({ dir }) => commitByHand(dir, 'mine.md')],
    ])('ends the pause at the next try once %s', async (_, mend) => {
      const { active, dir } = await vault(quiet)
      const files = await refuseByHook(dir)
      await failTwice(active)

      await mend(files)
      await active.commitNow()

      expect(active.syncState().kind).not.toBe('paused')
      expect((await active.repo.status()).dirty).toBe(false)
    })

    it('says nothing yet about a failure that may end by itself', async () => {
      const { active } = await failing({ commitFailingMs: 60_000 })

      await active.commitNow()
      await active.commitNow()

      expect((await active.repo.status()).dirty).toBe(true)
      expect(active.syncState().kind).toBe('up-to-date')
    })

    it('says so when git cannot read the vault at all, until it can', async () => {
      const { active, dir } = await vault(quiet)
      const index = join(dir, '.git', 'index')
      const good = await readFile(index)
      await writeFile(join(dir, 'mine.md'), 'mine\n')
      await writeFile(index, 'not an index')
      await expect(active.repo.status()).rejects.toThrow()

      await failTwice(active)

      await writeFile(index, good)
      await active.commitNow()
      expect(active.syncState().kind).not.toBe('paused')
      expect((await active.repo.status()).dirty).toBe(false)
    })

    it('shows a conflict first', async () => {
      const { active } = await failing()
      await active.commitNow()
      expect(active.syncState()).toMatchObject({ kind: 'paused', commitFailing: true })
      vi.spyOn(active.repo, 'pull').mockResolvedValue({ kind: 'conflict', paths: ['README.md'] })

      await syncUntil('the conflict', active, async () => active.syncState().kind === 'conflict')
      await active.commitNow()

      expect((await active.repo.status()).dirty).toBe(true)
      expect(active.syncState().kind).toBe('conflict')
    })

    it('still settles a note that is committed', async () => {
      const { active, dir } = await failing()
      await writeFile(join(dir, 'ok.md'), 'ok\n')
      await commitByHand(dir, 'ok.md')
      await active.commitNow()
      expect(active.syncState()).toMatchObject({ kind: 'paused', commitFailing: true })
      const core = createCoreServices({
        get: () => active,
        reports: createUiReports(),
        members: { get: async () => [] } as never,
      })(active.remote, active.root)

      const revision = createHash('sha256').update('ok\n').digest('hex')
      expect(await core.settle('ok.md', revision)).toMatchObject({ pushed: true })
      expect(await plainGit(dir, ['ls-tree', '--name-only', 'origin/main'])).toContain('ok.md')
      expect(active.syncState()).toMatchObject({ kind: 'paused', commitFailing: true })
    })
  })

  it('keeps an earlier reservation of a CLI note it refuses over .gitignore', async () => {
    const reservations = '.holi/state/delivery-reservations.local.json'
    const { active, dir } = await vault(
      { healIntervalMs: 60_000, commitQuietMs: 60_000 },
      async (dir) => {
        await plainGit(dir, ['config', 'core.excludesFile', join(dir, '.git', 'excludes')])
        await writeFile(join(dir, '.git', 'excludes'), '*.local.*\n')
        await mkdir(join(dir, '.holi', 'state'), { recursive: true })
        await writeFile(join(dir, reservations), '{"paths":["cli.md"]}')
      },
    )
    await mkdir(join(dir, '.gitignore'))
    await writeFile(join(dir, 'cli.md'), 'note\n')

    expect(await active.deliverNow('cli.md', async () => true)).toBe(false)
    expect(await active.deliverNow('new.md', async () => true)).toBe(false)

    expect(JSON.parse(await readFile(join(dir, reservations), 'utf8'))).toEqual({
      paths: ['cli.md'],
    })
  })

  it.skipIf(process.platform === 'win32')(
    'pauses instead of reading as offline when git is too old to merge',
    async () => {
      const origin = await makeRemote()
      const dir = await makeClone(origin)
      const teammate = await makeClone(origin, 'teammate')
      await (await preparedRepo(dir)).status()
      const oldGit = join(await tmp('old-git-'), 'git')
      await writeFile(
        oldGit,
        '#!/bin/sh\n[ "$1" = merge-tree ] && { echo "usage: git merge-tree" >&2; exit 129; }\nexec git "$@"\n',
        { mode: 0o755 },
      )
      const active = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/notes',
        repo: openRepo(dir, { gitPath: oldGit }),
        onSnapshot: () => {},
        onSyncState: () => {},
        timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, pushQuietMs: 60_000 },
      })
      open.push(active)
      await theyPublish(teammate, 'first.md', 'first\n')
      await syncUntil('a fast-forward', active, () => arrived(dir, 'first.md'))

      await theyPublish(teammate, 'second.md', 'second\n')
      await writeFile(join(dir, 'mine.md'), 'mine\n')
      await active.syncNow()

      expect(active.syncState().kind).toBe('paused')
      expect(await committed(dir, 'mine.md')).toBe(true)
    },
  )

  describe('with a local file', () => {
    async function withLocal(rel: string) {
      const origin = await makeRemote()
      const teammate = await makeClone(origin, 'teammate')
      const publishLocal = async () => {
        await writeFile(join(teammate, rel), 'theirs\n')
        await plainGit(teammate, ['add', '-f', rel])
        await theyPublish(teammate, 'arrives.md', 'theirs\n')
      }
      await mkdir(dirname(join(teammate, rel)), { recursive: true })
      await writeFile(join(teammate, rel), 'base\n')
      await plainGit(teammate, ['add', '-f', rel])
      await theyPublish(teammate, 'first.md', 'first\n')
      const dir = await makeClone(origin)
      const repo = await preparedRepo(dir)
      await writeFile(join(dir, rel), 'mine\n')
      const log: string[] = []
      const active = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/notes',
        repo,
        onSnapshot: () => {},
        onSyncState: () => {},
        activity: (entry) => void log.push(entry.detail ?? ''),
        timings: {
          pullIntervalMs: 60_000,
          healIntervalMs: 60_000,
          commitQuietMs: 60_000,
          pushQuietMs: 60_000,
        },
      })
      open.push(active)
      await active.drainSync()
      return { active, dir, teammate, publishLocal, log }
    }

    it.each([
      ['x.local.md', false],
      ['.claude/settings.local.json', true],
    ])('pulls around an edit to %s that git tracks', async (rel, diverged) => {
      const { active, dir, teammate } = await withLocal(rel)
      if (diverged) {
        await writeFile(join(dir, 'own.md'), 'own\n')
        await plainGit(dir, ['add', 'own.md'])
        await plainGit(dir, ['commit', '-m', 'own'])
      }
      await theyPublish(teammate, 'arrives.md', 'theirs\n')

      await active.syncNow()

      expect(await arrived(dir, 'arrives.md')).toBe(true)
      expect(await readFile(join(dir, rel), 'utf8')).toBe('mine\n')
      expect(active.syncState().kind).not.toBe('paused')
    })

    it('brings a deleted one back when a teammate changed it, and says so', async () => {
      const { active, dir, publishLocal, log } = await withLocal('x.local.md')
      await rm(join(dir, 'x.local.md'))
      await publishLocal()
      await active.syncNow()

      expect(await readFile(join(dir, 'x.local.md'), 'utf8')).toBe('theirs\n')
      expect(log).toContain('x.local.md')
    })
  })

  it('names a local file in the way of a pull until it is out of the way', async () => {
    const { active } = await withTeammate({ commitQuietMs: 60_000 })
    await active.drainSync()
    active.repo.pull = async () => ({ kind: 'conflict', paths: [], overwrites: ['x.local.md'] })
    await active.syncNow()
    const state = active.syncState()
    expect(state.kind === 'paused' && state.reason).toContain('x.local.md')

    active.repo.pull = async () => ({ kind: 'up-to-date' })
    await active.syncNow()
    expect(active.syncState().kind).not.toBe('paused')
  })

  it('says that a pull was refused when git names nothing', async () => {
    const { active } = await withTeammate({ commitQuietMs: 60_000 })
    await active.drainSync()
    active.repo.pull = async () => ({ kind: 'conflict', paths: [], overwrites: [] })

    await active.syncNow()

    expect(active.syncState().kind).toBe('paused')
  })

  it('waits with a conflict while a held-back file keeps a reconcile from starting', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const teammate = await makeClone(origin, 'teammate')
    const repo = await preparedRepo(dir)
    await commitFile(dir, SETTINGS_FILE, 'maxCommittedFileBytes: 1024\n')
    await commitFile(dir, 'README.md', '# Ours\n')
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(2000))
    await theyPublish(teammate, 'big.bin', 'theirs\n')
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)

    await syncUntil('the pause', active, () => active.syncState().kind === 'paused')
    expect(active.syncInfo().lastError).toContain('big.bin')
    expect(active.syncInfo().lastError).toContain('README.md')

    await rm(join(dir, 'big.bin'))
    await syncUntil('the conflict', active, () => active.syncState().kind === 'conflict')
    expect(active.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })
  })

  it('reports a real conflict during a push recovery and pushes nothing', async () => {
    const { active, dir, teammate } = await withTeammate({
      commitQuietMs: 60_000,
      pushQuietMs: 60_000,
    })
    await theyPublish(teammate, 'README.md', '# Theirs\n')
    await writeFile(join(dir, 'README.md'), '# Ours\n', 'utf8')
    await active.commitNow()

    await active.pushNow()
    expect(active.syncState()).toEqual({ kind: 'conflict', paths: ['README.md'] })
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Ours\n')
    expect((await active.repo.status()).merging).toBe(false)
  })

  it('pulls on window focus', async () => {
    const { active, dir, teammate } = await withTeammate()
    await theyPublish(teammate, 'focus.md', 'arrived\n')

    active.onFocus()
    await waitFor(
      'the focus pull',
      async () => (await readFile(join(dir, 'focus.md'), 'utf8').catch(() => null)) !== null,
    )
  })

  it('throttles focus so alt-tabbing does not fetch in a loop', async () => {
    const { active, dir, teammate } = await withTeammate({ focusThrottleMs: 60_000 })

    await theyPublish(teammate, 'early.md', 'arrives\n')
    active.onFocus()
    await waitFor(
      'the first focus pull to complete',
      async () => (await readFile(join(dir, 'early.md'), 'utf8').catch(() => null)) !== null,
    )

    await theyPublish(teammate, 'late.md', 'should not arrive yet\n')
    active.onFocus()
    await sleep(SETTLE)

    expect(await readFile(join(dir, 'late.md'), 'utf8').catch(() => null)).toBeNull()
  })

  it('does not pull or publish a feature branch and preserves its ref and work', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    const repo = await preparedRepo(dir)
    await plainGit(dir, ['switch', '-c', 'spike/idea'])
    await writeFile(join(dir, 'feature.md'), 'feature history\n')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'feature history'])
    const featureHead = await plainGit(dir, ['rev-parse', 'HEAD'])
    const active = await openActiveVault({
      claims: CLAIMS,
      remote: 'syv-ai/notes',
      repo,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    open.push(active)
    await writeFile(join(dir, 'local-feature.md'), 'kept locally\n', 'utf8')

    await active.commitNow()
    await active.syncNow()
    await active.pushNow()

    expect(await plainGit(dir, ['rev-parse', 'HEAD'])).toBe(featureHead)
    expect(await plainGit(dir, ['show-ref', '--verify', 'refs/heads/spike/idea'])).toContain(
      featureHead,
    )
    expect(await readFile(join(dir, 'local-feature.md'), 'utf8')).toBe('kept locally\n')
    expect(
      await plainGit(origin, ['show-ref', '--verify', 'refs/heads/spike/idea']).catch(() => ''),
    ).toBe('')
    expect(active.syncState().kind).toBe('paused')
  })

  it('detaches the bridge and closes a watcher when startup callback throws, then retries', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    let attached = 0
    let detached = 0
    let watcherClosed = 0
    const bridgeEnv = {
      attach: async () => {
        attached++
      },
      detach: async () => {
        detached++
      },
    }
    const actualWatch = vaultWatcher.watchVault
    const watchSpy = vi.spyOn(vaultWatcher, 'watchVault').mockImplementation(async (options) => {
      const watcher = await actualWatch(options)
      return {
        close: async () => {
          watcherClosed++
          await watcher.close()
        },
      }
    })
    try {
      await expect(
        openActiveVault({
          claims: CLAIMS,
          remote: 'syv-ai/retry',
          repo: await preparedRepo(dir),
          onSnapshot: () => {},
          onSyncState: () => {
            throw new Error('startup callback')
          },
          bridgeEnv,
          timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
        }),
      ).rejects.toThrow('startup callback')
      expect(attached).toBe(1)
      expect(detached).toBe(1)
      expect(watcherClosed).toBe(1)

      const active = await openActiveVault({
        claims: CLAIMS,
        remote: 'syv-ai/retry',
        repo: await preparedRepo(dir),
        onSnapshot: () => {},
        onSyncState: () => {},
        bridgeEnv,
        timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
      })
      open.push(active)
      expect(attached).toBe(2)
    } finally {
      watchSpy.mockRestore()
    }
  })

  it('detaches an attached bridge when watcher startup fails', async () => {
    const origin = await makeRemote()
    const dir = await makeClone(origin)
    let detached = 0
    const watchSpy = vi
      .spyOn(vaultWatcher, 'watchVault')
      .mockRejectedValue(new Error('watch failed'))
    try {
      await expect(
        openActiveVault({
          claims: CLAIMS,
          remote: 'syv-ai/watch-failure',
          repo: await preparedRepo(dir),
          onSnapshot: () => {},
          onSyncState: () => {},
          bridgeEnv: {
            attach: async () => {},
            detach: async () => {
              detached++
            },
          },
        }),
      ).rejects.toThrow('watch failed')
      expect(detached).toBe(1)
    } finally {
      watchSpy.mockRestore()
    }
  })

  it('pauses managed sync when the branch changes under an open vault', async () => {
    const { active, dir } = await withTeammate({ pullIntervalMs: 60_000, healIntervalMs: 80 })

    await userGit(dir, ['checkout', '-b', 'spike/idea'])
    await waitFor(
      'managed sync to observe the new branch',
      () => active.syncState().kind === 'paused',
    )
  })

  it('survives overlapping pull ticks', async () => {
    const { active, dir, teammate } = await withTeammate({ pullIntervalMs: 10 })
    await theyPublish(teammate, 'theirs.md', 'theirs\n')

    await waitFor(
      'their note, exactly once',
      async () => (await readFile(join(dir, 'theirs.md'), 'utf8').catch(() => null)) !== null,
    )
    await waitFor('a settled state', () => active.syncState().kind === 'up-to-date')
    expect((await active.repo.status()).merging).toBe(false)
  })
})

describe('VaultHost', () => {
  async function twoVaults() {
    const registry = new VaultRegistry(join(await tmp('holi-reg-'), 'vaults.json'))
    const a = await makeClone(await makeRemote(), 'vault-a')
    const b = await makeClone(await makeRemote(), 'vault-b')
    const at = '2026-07-22T10:00:00Z'
    await registry.add({ remote: 'syv-ai/a', path: a, name: 'a', lastOpenedAt: at })
    await registry.add({ remote: 'syv-ai/b', path: b, name: 'b', lastOpenedAt: at })
    await sleep(QUIESCE)
    return { registry, a, b }
  }

  it('keeps a failed close from reopening or unregistering the vault', async () => {
    const { registry } = await twoVaults()
    let failDetach = true
    const host = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      bridgeEnv: {
        attach: async () => {},
        detach: async () => {
          if (failDetach) throw new Error('bridge detach failed')
        },
      },
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(host)
    await host.open('syv-ai/a')

    await expect(host.close('syv-ai/a')).rejects.toThrow()
    expect(host.get('syv-ai/a')).toBeNull()
    await expect(host.getOrOpen('syv-ai/a')).rejects.toThrow()
    await expect(host.remove('syv-ai/a')).rejects.toThrow()
    expect((await registry.list()).some((entry) => entry.remote === 'syv-ai/a')).toBe(true)

    failDetach = false
    await expect(host.closeAll()).rejects.toThrow()
    await expect(host.open('syv-ai/a')).rejects.toThrow()
    await expect(host.prepare('syv-ai/a')).rejects.toThrow()
    await expect(
      host.withRuntime(
        'syv-ai/a',
        async () => {},
        async () => undefined,
      ),
    ).rejects.toThrow()
    expect(host.get('syv-ai/a')).toBeNull()
    expect(host.active()).toBeNull()

    await host.open('syv-ai/b')
    expect(host.active()?.remote).toBe('syv-ai/b')
    await host.close('syv-ai/b')
    expect(host.get('syv-ai/b')).toBeNull()
  })

  it('shares cold preparation and retries it after a failure', async () => {
    const { registry } = await twoVaults()
    let attempts = 0
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const preparing = new Promise<void>((resolve) => (entered = resolve))
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      prepareClone: async () => {
        attempts++
        entered()
        await gate
        if (attempts === 1) throw new Error('prepare failed')
      },
    })
    hosts.push(h)

    const first = h.prepare('syv-ai/a')
    await preparing
    const second = h.prepare('syv-ai/a')
    release()
    await expect(first).rejects.toThrow('prepare failed')
    await expect(second).rejects.toThrow('prepare failed')
    await h.prepare('syv-ai/a')

    expect(attempts).toBe(2)
  })

  it.skipIf(process.platform === 'win32').each(['in the vault', 'outside it'])(
    'opens with a .gitignore that links to a file %s still a link, and autosave paused',
    async (where) => {
      const { registry, a } = await twoVaults()
      const target =
        where === 'in the vault' ? join(a, 'rules.txt') : join(await tmp('outside-'), 'rules.txt')
      await writeFile(target, 'mine/\n')
      await rm(join(a, '.gitignore'), { force: true })
      await symlink(where === 'in the vault' ? 'rules.txt' : target, join(a, '.gitignore'))
      await plainGit(a, ['add', '-A'])
      await plainGit(a, ['commit', '-m', 'linked'])
      const h = createVaultHost({
        registry,
        claims: CLAIMS,
        onSnapshot: () => {},
        onSyncState: () => {},
        prepareClone: async () => {
          await prepareManagedClone(a)
          await seedVault(a)
        },
        timings: { commitQuietMs: 20, healIntervalMs: 200 },
      })
      hosts.push(h)

      const active = await h.open('syv-ai/a')
      const head = await active.repo.head()
      await writeFile(join(a, 'note.md'), 'note\n')
      await sleep(SETTLE * 2)

      expect((await lstat(join(a, '.gitignore'))).isSymbolicLink()).toBe(true)
      expect(await readFile(target, 'utf8')).toBe('mine/\n')
      expect(active.syncState().kind).toBe('paused')
      expect(await active.repo.head()).toBe(head)
      const exclude = await readFile(join(a, '.git', 'info', 'exclude'), 'utf8')
      expect(exclude.split('\n')).toEqual(expect.arrayContaining([...LOCAL_ONLY_IGNORE_LINES]))
    },
  )

  it('invalidates prepared cold work when closing before startup', async () => {
    const { registry } = await twoVaults()
    let preparations = 0
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      prepareClone: async () => {
        preparations++
      },
    })
    hosts.push(h)

    await h.prepare('syv-ai/a')
    await h.close('syv-ai/a')
    await h.open('syv-ai/a')

    expect(preparations).toBe(2)
  })

  it('finishes a held-back override in the background after switching vaults', async () => {
    const { registry, a } = await twoVaults()
    const heldBackUpdates: string[][] = []
    const host = createVaultHost({
      registry,
      claims: async () => CLAIMS(),
      onSnapshot: () => {},
      onSyncState: () => {},
      onHeldBack: (_remote, files) => heldBackUpdates.push(files.map((file) => file.path)),
      timings: {
        rescanDebounceMs: 60_000,
        commitQuietMs: 60_000,
        healIntervalMs: 60_000,
        pullIntervalMs: 60_000,
        pushBudgetMs: 100,
      },
    })
    hosts.push(host)
    const active = await host.open('syv-ai/a')
    await active.pushNow()
    await writeFile(join(a, 'large.bin'), Buffer.alloc(10 * 1024 * 1024 + 1))
    await active.commitNow()
    await waitFor('the file to be held back', () =>
      active.heldBack().some((file) => file.path === 'large.bin'),
    )

    const updatesBeforeOverride = heldBackUpdates.length
    let release!: () => void
    let entered!: () => void
    const insideCommit = new Promise<void>((resolve) => (entered = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const commit = vi.spyOn(active.repo, 'commitFileNoVerify').mockImplementation(async (path) => {
      entered()
      await blocked
      return openRepo(a).commitFileNoVerify(path)
    })
    const override = active.commitHeldBack('large.bin')
    await insideCommit

    let switched = false
    const switching = host.open('syv-ai/b').then(() => {
      switched = true
    })
    try {
      await switching
      expect(switched).toBe(true)
      expect(host.get('syv-ai/a')).toBe(active)
    } finally {
      release()
      await override
      commit.mockRestore()
    }
    expect(host.active()?.remote).toBe('syv-ai/b')
    expect(heldBackUpdates.at(-1)).toEqual([])
    expect(
      heldBackUpdates
        .slice(updatesBeforeOverride)
        .flat()
        .some((path) => path === 'large.bin'),
    ).toBe(false)
  })

  const hosts: VaultHost[] = []
  afterEach(async () => {
    for (const h of hosts.splice(0)) await h.closeAll().catch(() => {})
  })

  function host(registry: VaultRegistry, timings: Partial<SyncTimings> = {}) {
    const snaps = snapshots()
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      onSnapshot: (_remote, snapshot) => snaps.push(snapshot),
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000, ...timings },
    })
    hosts.push(h)
    return { h, snaps }
  }

  it('announces the opening sync state, even when nothing changed', async () => {
    const { registry } = await twoVaults()
    const seen: string[] = []
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      onSnapshot: () => {},
      onSyncState: (_remote, s) => seen.push(s.kind),
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)

    await h.open('syv-ai/a')
    expect(seen).toContain('up-to-date')
  })

  it('forwards the held-back set from the opened vault to onHeldBack', async () => {
    const { registry, a } = await twoVaults()
    await mkdir(join(a, '.holi/settings'), { recursive: true })
    await writeFile(join(a, SETTINGS_FILE), '{"maxCommittedFileBytes": 1024}', 'utf8')
    await writeFile(join(a, 'big.bin'), 'x'.repeat(2000), 'utf8')
    await sleep(QUIESCE)

    const held: HeldBackFile[][] = []
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      onSnapshot: () => {},
      onSyncState: () => {},
      onHeldBack: (_remote, f) => held.push(f),
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)

    await h.open('syv-ai/a')
    expect(held.at(-1)).toEqual([{ path: 'big.bin', bytes: 2000, limit: 1024 }])
  })

  it('waits for startup prerequisites before opening a vault', async () => {
    const { registry } = await twoVaults()
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      beforeOpen: async () => {
        order.push('prepare')
        await ready
      },
      onSnapshot: () => order.push('snapshot'),
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)

    let opened = false
    const opening = h.open('syv-ai/a').then((vault) => {
      opened = true
      return vault
    })
    await sleep(0)
    expect(opened).toBe(false)
    expect(h.active()).toBeNull()

    release()
    const vault = await opening
    expect(h.active()).toBe(vault)
    expect(order.indexOf('prepare')).toBeLessThan(order.indexOf('snapshot'))
  })

  it('opens a vault and makes it active', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)

    const vault = await h.open('syv-ai/a')
    expect(h.active()).toBe(vault)
    expect(vault.remote).toBe('syv-ai/a')
    expect(vault.snapshot().docs.map((d) => d.path)).toEqual(['README.md'])
  })

  it('keeps background vault watchers alive when selecting another vault', async () => {
    const { registry, a } = await twoVaults()
    const { h, snaps } = host(registry, { rescanDebounceMs: 30 })

    await h.open('syv-ai/a')
    await h.open('syv-ai/b')
    const before = snaps.count

    await writeFile(join(a, 'orphan.md'), 'background watcher remains\n', 'utf8')
    await waitFor('background vault watcher update', () => snaps.count > before)

    expect(h.active()?.remote).toBe('syv-ai/b')
  })

  it('lets go of what was running against a vault BEFORE it closes', async () => {
    const { registry } = await twoVaults()
    const leftFrom: Array<string | null> = []
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      onSnapshot: () => {},
      onSyncState: () => {},
      onLeave: async () => {
        leftFrom.push(h.active()?.remote ?? null)
      },
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)

    await h.open('syv-ai/a')
    expect(leftFrom).toEqual([])
    await h.open('syv-ai/b')
    expect(leftFrom).toEqual([])

    await h.open('syv-ai/b')
    expect(leftFrom).toEqual([])

    await h.close()
    expect(leftFrom).toEqual(['syv-ai/b'])
  })

  it('keeps the active vault and runtime when leave cleanup fails, then allows retry', async () => {
    const { registry } = await twoVaults()
    let fail = true
    const h = createVaultHost({
      claims: CLAIMS,
      registry,
      onSnapshot: () => {},
      onSyncState: () => {},
      onLeave: async () => {
        if (fail) throw new Error('the PTY would not die')
      },
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)

    const a = await h.open('syv-ai/a')
    await expect(h.close('syv-ai/a')).rejects.toThrow('the PTY would not die')
    expect(h.active()).toBe(a)
    expect(h.get('syv-ai/a')).toBe(a)
    expect(h.get('syv-ai/b')).toBeNull()

    fail = false
    await h.close('syv-ai/a')
    expect(h.get('syv-ai/a')).toBeNull()
    await h.open('syv-ai/b')
    expect(h.active()?.remote).toBe('syv-ai/b')
  })

  it('does not force a commit when selecting another vault', async () => {
    const { registry, a } = await twoVaults()
    const { h } = host(registry, { commitQuietMs: 60_000 })

    await h.open('syv-ai/a')
    await writeFile(join(a, 'unsaved.md'), 'mid-sentence\n', 'utf8')
    await h.open('syv-ai/b')

    expect(await plainGit(a, ['status', '--porcelain'])).not.toBe('')
  })

  it('is idempotent for the vault already open', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)

    const first = await h.open('syv-ai/a')
    expect(await h.open('syv-ai/a')).toBe(first)
  })

  it('refuses a remote that is not registered', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    await expect(h.open('someone/unknown')).rejects.toThrow(/someone\/unknown/)
  })

  it('leaves nothing running after close()', async () => {
    const { registry, a } = await twoVaults()
    const { h, snaps } = host(registry, { rescanDebounceMs: 30, healIntervalMs: 50 })

    await h.open('syv-ai/a')
    await h.close()
    const before = snaps.count

    await writeFile(join(a, 'after.md'), 'too late\n', 'utf8')
    await sleep(SETTLE)

    expect(snaps.count).toBe(before)
    expect(h.active()).toBeNull()
  })

  it('replays the selected runtime after a non-selecting start and isolates background callbacks', async () => {
    const { registry } = await twoVaults()
    const seen: Array<{ remote: string; snapshot: VaultSnapshot }> = []
    const states: string[] = []
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: (remote, snapshot) => seen.push({ remote, snapshot }),
      onSyncState: (remote, state) => states.push(`${remote}:${state.kind}`),
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const a = await h.getOrOpen('syv-ai/a')
    const count = seen.length
    await h.open('syv-ai/b')
    expect(seen.at(-1)?.remote).toBe('syv-ai/b')
    const afterSelection = seen.length
    await a.refresh()
    expect(seen.length).toBe(afterSelection + 1)
    expect(seen.at(-1)?.remote).toBe('syv-ai/a')
    expect(states).toContain('syv-ai/b:up-to-date')
  })

  it('keeps the selected runtime when preparation for a switch fails', async () => {
    const { registry } = await twoVaults()
    let fail = false
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      beforeOpen: async () => {
        if (fail) throw new Error('preparation failed')
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const selected = await h.open('syv-ai/a')
    fail = true
    await expect(h.open('syv-ai/b')).rejects.toThrow('preparation failed')
    expect(h.active()).toBe(selected)
    expect(h.get('syv-ai/a')).toBe(selected)
  })

  it('opens despite a failed best-effort bridge attach and cleans partial work', async () => {
    const { registry } = await twoVaults()
    let detached = 0
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      bridgeEnv: {
        attach: async () => {
          throw new Error('partial attach')
        },
        detach: async () => {
          detached++
        },
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    await expect(h.open('syv-ai/a')).resolves.toMatchObject({ remote: 'syv-ai/a' })
    expect(detached).toBeGreaterThan(0)
  })

  it('opens runtimes independently and closes only the requested remote', async () => {
    const { registry, a } = await twoVaults()
    const { h, snaps } = host(registry, { rescanDebounceMs: 30 })
    const first = await h.getOrOpen('syv-ai/a')
    const second = await h.getOrOpen('syv-ai/b')
    expect(h.active()).toBeNull()
    expect(h.get('syv-ai/a')).toBe(first)
    expect(h.get('syv-ai/b')).toBe(second)
    await h.open('syv-ai/b')
    await h.close('syv-ai/a')
    expect(h.active()).toBe(second)
    const before = snaps.count
    await writeFile(join(a, 'orphan.md'), 'closed runtime\\n', 'utf8')
    await sleep(SETTLE)
    expect(snaps.count).toBe(before)
    expect(h.get('syv-ai/a')).toBeNull()
    expect(h.get('syv-ai/b')).toBe(second)
  })

  it('coalesces concurrent starts for the same remote', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    const [first, second] = await Promise.all([h.getOrOpen('syv-ai/a'), h.getOrOpen('syv-ai/a')])
    expect(first).toBe(second)
    expect(h.get('syv-ai/a')).toBe(first)
  })

  it('does not let a slow remote start block a different remote', async () => {
    const { registry, a, b } = await twoVaults()
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const h = createVaultHost({
      registry,
      claims: async (root) => {
        if (root === a) {
          entered()
          await gate
        }
        return CLAIMS()
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    try {
      const slowA = h.getOrOpen('syv-ai/a')
      await started
      const fastB = await h.getOrOpen('syv-ai/b')
      expect(fastB.remote).toBe('syv-ai/b')
      release()
      expect((await slowA).remote).toBe('syv-ai/a')
    } finally {
      release()
    }
  })

  it('closeAll closes starts admitted before it and rejects starts during drain', async () => {
    const { registry, a } = await twoVaults()
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const h = createVaultHost({
      registry,
      claims: async (root) => {
        if (root === a) {
          entered()
          await gate
        }
        return CLAIMS()
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    try {
      const pending = h.getOrOpen('syv-ai/a')
      await started
      const draining = h.closeAll()
      await expect(h.getOrOpen('syv-ai/b')).rejects.toThrow(/closing/)
      release()
      await pending
      await draining
      expect(h.get('syv-ai/a')).toBeNull()
      await expect(h.getOrOpen('syv-ai/b')).resolves.toMatchObject({ remote: 'syv-ai/b' })
    } finally {
      release()
    }
  })

  it('orders targeted close and reopen behind a visible open awaiting preparation', async () => {
    const { registry } = await twoVaults()
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let preparing = true
    const h = createVaultHost({
      registry,
      beforeOpen: async () => {
        if (preparing) {
          preparing = false
          entered()
          await gate
        }
      },
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    try {
      const visibleOpen = h.open('syv-ai/a')
      await started
      const close = h.close('syv-ai/a')
      const reopen = h.open('syv-ai/a')
      release()
      await visibleOpen
      await close
      const reopened = await reopen
      expect(h.get('syv-ai/a')).toBe(reopened)
      expect(h.active()).toBe(reopened)
    } finally {
      release()
    }
  })

  it('makes non-selecting starts wait for an admitted targeted close', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    const old = await h.getOrOpen('syv-ai/a')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const dispose = old.close.bind(old)
    old.close = async () => {
      entered()
      await gate
      await dispose()
    }
    try {
      const closing = h.close('syv-ai/a')
      await started
      const reopening = h.getOrOpen('syv-ai/a')
      expect(h.get('syv-ai/a')).toBeNull()
      release()
      await closing
      const replacement = await reopening
      expect(replacement).not.toBe(old)
      expect(h.get('syv-ai/a')).toBe(replacement)
    } finally {
      release()
      await h.closeAll().catch(() => {})
    }
  })

  it('keeps independent targeted closes from serializing globally', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    const a = await h.getOrOpen('syv-ai/a')
    const b = await h.getOrOpen('syv-ai/b')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const disposeA = a.close.bind(a)
    a.close = async () => {
      entered()
      await gate
      await disposeA()
    }
    try {
      const closingA = h.close('syv-ai/a')
      await started
      await h.close('syv-ai/b')
      expect(h.get('syv-ai/b')).toBeNull()
      expect(h.get('syv-ai/a')).toBeNull()
      release()
      await closingA
    } finally {
      release()
      await h.closeAll().catch(() => {})
    }
  })

  it('keeps non-selecting reopen ordered through visible preparation and close', async () => {
    const { registry } = await twoVaults()
    let releasePreparation!: () => void
    let enteredPreparation!: () => void
    let releaseDispose!: () => void
    let enteredDispose!: () => void
    const preparation = new Promise<void>((resolve) => {
      releasePreparation = resolve
    })
    const preparing = new Promise<void>((resolve) => {
      enteredPreparation = resolve
    })
    const disposal = new Promise<void>((resolve) => {
      releaseDispose = resolve
    })
    const disposing = new Promise<void>((resolve) => {
      enteredDispose = resolve
    })
    let blockPreparation = false
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      beforeOpen: async () => {
        if (blockPreparation) {
          blockPreparation = false
          enteredPreparation()
          await preparation
        }
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    try {
      const runtime = await h.getOrOpen('syv-ai/a')
      blockPreparation = true
      const runtimeDispose = runtime.close.bind(runtime)
      runtime.close = async () => {
        enteredDispose()
        await disposal
        await runtimeDispose()
      }
      const visible = h.open('syv-ai/b')
      await preparing
      const closing = h.close('syv-ai/a')
      const reopening = h.getOrOpen('syv-ai/a')
      releasePreparation()
      await visible
      await disposing
      releaseDispose()
      await closing
      const replacement = await reopening
      expect(replacement).not.toBe(runtime)
      expect(h.active()?.remote).toBe('syv-ai/b')
      expect(h.get('syv-ai/a')).toBe(replacement)
    } finally {
      releasePreparation()
      releaseDispose()
      await h.closeAll().catch(() => {})
    }
  })

  it('closeAll drains an already-running targeted close', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    const runtime = await h.getOrOpen('syv-ai/a')
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const close = runtime.close.bind(runtime)
    runtime.close = async () => {
      entered()
      await gate
      await close()
    }
    try {
      const targeted = h.close('syv-ai/a')
      await started
      let allDone = false
      const all = h.closeAll().then(() => {
        allDone = true
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(allDone).toBe(false)
      release()
      await Promise.all([targeted, all])
      expect(allDone).toBe(true)
    } finally {
      release()
    }
  })

  it('isolates throwing selection replay observers and keeps the runtime closable', async () => {
    const { registry } = await twoVaults()
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {
        throw new Error('renderer observer failed')
      },
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    await expect(h.open('syv-ai/a')).resolves.toMatchObject({ remote: 'syv-ai/a' })
    expect(h.active()?.remote).toBe('syv-ai/a')
    await h.close('syv-ai/a')
    expect(h.get('syv-ai/a')).toBeNull()
  })

  it('coalesces concurrent closeAll and closes remaining runtimes after one teardown fails', async () => {
    const { registry } = await twoVaults()
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      activity: ({ message }) => {
        if (message === 'Closed syv-ai/a') throw new Error('activity failed')
      },
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const a = await h.getOrOpen('syv-ai/a')
    const b = await h.getOrOpen('syv-ai/b')
    const first = h.closeAll()
    const second = h.closeAll()
    expect(second).toBe(first)
    await expect(first).rejects.toThrow(/Could not close all/)
    expect(h.get('syv-ai/a')).toBeNull()
    expect(h.get('syv-ai/b')).toBeNull()
    expect(a).not.toBe(b)
  })

  it('continues teardown of every runtime when one push throws', async () => {
    const { registry } = await twoVaults()
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const a = await h.getOrOpen('syv-ai/a')
    const b = await h.getOrOpen('syv-ai/b')
    let closedA = false
    let closedB = false
    const closeA = a.close.bind(a)
    const closeB = b.close.bind(b)
    a.pushNow = async () => {
      throw new Error('push failed')
    }
    a.close = async () => {
      closedA = true
      await closeA()
    }
    b.close = async () => {
      closedB = true
      await closeB()
    }

    await expect(h.closeAll()).rejects.toThrow(/Could not close all/)
    expect(closedA).toBe(true)
    expect(closedB).toBe(true)
  })

  it('keeps a clone registered and reopenable when trash refuses it', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    const b = await h.open('syv-ai/b')
    await h.getOrOpen('syv-ai/a')

    await expect(
      h.remove('syv-ai/a', async () => {
        throw new Error('fixture trash refused')
      }),
    ).rejects.toThrow('fixture trash refused')

    expect((await registry.list()).some((entry) => entry.remote === 'syv-ai/a')).toBe(true)
    await expect(h.getOrOpen('syv-ai/a')).resolves.toMatchObject({ remote: 'syv-ai/a' })
    expect(h.active()).toBe(b)
  })

  it('drains startup activation before unregistering and refuses queued resurrection', async () => {
    const { registry } = await twoVaults()
    const original = (await registry.list()).find((entry) => entry.remote === 'syv-ai/a')!
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const activating = new Promise<void>((resolve) => {
      entered = resolve
    })
    let resourceAlive = false
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      onLeave: async (remote) => {
        if (remote === 'syv-ai/a') resourceAlive = false
      },
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const b = await h.open('syv-ai/b')
    try {
      const startup = h.withRuntime(
        'syv-ai/a',
        async () => {},
        async () => {
          entered()
          await gate
          resourceAlive = true
        },
      )
      await activating
      let finishTrash!: () => void
      let trashStarted!: () => void
      const trashGate = new Promise<void>((resolve) => {
        finishTrash = resolve
      })
      const trashing = new Promise<void>((resolve) => {
        trashStarted = resolve
      })
      const removing = h.remove('syv-ai/a', async () => {
        trashStarted()
        await trashGate
      })
      const queued = h
        .withRuntime(
          'syv-ai/a',
          async () => {},
          async () => 'resurrected',
        )
        .then(
          (value) => value,
          (error: Error) => error.message,
        )
      release()
      await startup
      await trashing
      finishTrash()
      await removing
      expect(await queued).toMatch(/no such vault/)
      expect(resourceAlive).toBe(false)
      expect(h.get('syv-ai/a')).toBeNull()
      expect((await registry.list()).map((entry) => entry.remote)).toEqual(['syv-ai/b'])
      expect(h.active()).toBe(b)
      await registry.add(original)
      expect((await h.getOrOpen('syv-ai/a')).remote).toBe('syv-ai/a')
    } finally {
      release()
      await h.closeAll()
    }
  })

  it('admits cold preparation once across visible and non-selecting starts', async () => {
    const { registry } = await twoVaults()
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    let preparations = 0
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    const previous = await h.open('syv-ai/a')
    try {
      const visible = h.open('syv-ai/b', async () => {
        preparations++
        entered()
        await gate
      })
      await started
      const background = h.getOrOpen('syv-ai/b')
      expect(h.active()).toBe(previous)
      release()
      const [selected, startedRuntime] = await Promise.all([visible, background])
      expect(selected).toBe(startedRuntime)
      expect(preparations).toBe(1)
      expect(h.active()).toBe(selected)
    } finally {
      release()
      await h.closeAll().catch(() => {})
    }
  })

  it('lets independent vaults prepare without a global start lock', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    hosts.push(h)
    await h.open('syv-ai/b')
    let release!: () => void
    let entered!: () => void
    let independentEntered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const blocked = new Promise<void>((resolve) => (entered = resolve))
    const independent = new Promise<void>((resolve) => (independentEntered = resolve))
    try {
      const first = h.open('syv-ai/a', async () => {
        entered()
        await gate
      })
      await blocked
      const second = h.open('syv-ai/b', async () => independentEntered())
      await independent
      expect(h.active()?.remote).toBe('syv-ai/b')
      release()
      await Promise.all([first, second])
    } finally {
      release()
      await h.closeAll().catch(() => {})
    }
  })

  it('keeps startup prerequisites when a router supplies cold preparation', async () => {
    const { registry } = await twoVaults()
    const order: string[] = []
    const h = createVaultHost({
      registry,
      claims: CLAIMS,
      beforeOpen: async () => {
        order.push('prerequisite')
      },
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
    })
    hosts.push(h)
    await h.open('syv-ai/a', async () => {
      order.push('prepare')
    })
    expect(order).toEqual(['prerequisite', 'prepare'])
  })

  it('closes a selected open admitted while cold preparation is pending', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const preparing = new Promise<void>((resolve) => {
      entered = resolve
    })
    try {
      const opening = h.open('syv-ai/a', async () => {
        entered()
        await gate
      })
      await preparing
      const closing = h.close('syv-ai/a')
      await new Promise<void>((resolve) => setImmediate(resolve))
      release()
      await Promise.all([opening, closing])
      expect(h.get('syv-ai/a')).toBeNull()
      expect(h.active()).toBeNull()
    } finally {
      release()
      await h.closeAll()
    }
  })

  it('serialises concurrent opens rather than racing two vaults into one slot', async () => {
    const { registry } = await twoVaults()
    const { h } = host(registry)

    await Promise.all([h.open('syv-ai/a'), h.open('syv-ai/b')])
    expect(h.active()?.remote).toBe('syv-ai/b')
  })
})
