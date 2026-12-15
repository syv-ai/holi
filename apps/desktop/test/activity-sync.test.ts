import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { taskClaim } from '@holi/shared'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { openRepo, type GitRepo } from '../src/main/git'
import { formatDiagnosticReport } from './diagnostic-report'
import { createActivityLog, type ActivityLog } from '../src/main/activity/log'
import { openActiveVault, type ActiveVault } from '../src/main/vault/active-vault'
import { cleanupFixtures, makeClone, makeRemote, plainGit } from './helpers/git-fixtures'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function waitFor(what: string, predicate: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 8_000
  for (;;) {
    if (await predicate()) return
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`)
    await sleep(25)
  }
}

const open: ActiveVault[] = []
afterEach(async () => {
  for (const v of open.splice(0)) await v.close().catch(() => {})
})
afterAll(cleanupFixtures)

const CLAIMS = async () => [{ ...taskClaim, plugin: 'tasks' }]

async function rig(
  opts: {
    pullIntervalMs?: number
    repo?: (real: GitRepo) => GitRepo
    onCommitted?: (active: ActiveVault, paths: string[] | null) => void
  } = {},
) {
  const origin = await makeRemote()
  const dir = await makeClone(origin)
  const teammate = await makeClone(origin, 'teammate')
  await sleep(150)
  const log: ActivityLog = createActivityLog()
  const real = openRepo(dir)
  let active: ActiveVault
  active = await openActiveVault({
    claims: CLAIMS,
    remote: 'syv-ai/notes',
    repo: opts.repo?.(real) ?? real,
    onSnapshot: () => {},
    onSyncState: () => {},
    activity: log.write,
    onCommitted: (paths) => opts.onCommitted?.(active, paths),
    timings: {
      commitQuietMs: 50,
      pushQuietMs: 50,
      pullIntervalMs: opts.pullIntervalMs ?? 60_000,
      healIntervalMs: 60_000,
    },
  })
  open.push(active)
  const lines = () => log.entries().map((e) => `${e.channel}:${e.level}:${e.message}`)
  return { active, dir, teammate, origin, log, lines }
}

describe('activity log — sync engine', () => {
  it('logs an autosave commit with its sha, then the push', async () => {
    const gitOperations: string[] = []
    const { active, dir, teammate, origin, log, lines } = await rig({
      repo: (real) =>
        new Proxy(real, {
          get(target, property, receiver) {
            const method = Reflect.get(target, property, receiver)
            if (
              typeof property !== 'string' ||
              !['status', 'head', 'commitAll', 'push', 'pull'].includes(property) ||
              typeof method !== 'function'
            )
              return method
            return async (...args: unknown[]) => {
              const operation = `${property}(${args.map(String).join(', ')})`
              gitOperations.push(`${operation}: started`)
              try {
                const result = await method.apply(target, args)
                const outcome =
                  result === null || typeof result !== 'object'
                    ? String(result)
                    : JSON.stringify(result)
                gitOperations.push(`${operation}: completed ${outcome}`)
                return result
              } catch (error) {
                gitOperations.push(
                  `${operation}: failed ${error instanceof Error ? error.name : 'unknown error'}`,
                )
                throw error
              }
            }
          },
        }) as GitRepo,
    })
    await writeFile(join(dir, 'note.md'), 'hello\n', 'utf8')
    try {
      await waitFor('the push line', () => lines().some((l) => l.startsWith('git:info:Pushed')))
    } catch (error) {
      const admitted = [
        `git operations: ${gitOperations.join(' | ') || 'none observed'}`,
        `sync state: ${JSON.stringify(active.syncState())}`,
        `sync info: ${JSON.stringify(active.syncInfo())}`,
        `activity: ${JSON.stringify(log.entries())}`,
      ]
      const inspectGit = (cwd: string, args: string[]) =>
        new Promise<string>((resolve, reject) => {
          execFile(
            'git',
            ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
            { cwd, timeout: 1_000, maxBuffer: 65_536, killSignal: 'SIGKILL' },
            (failure, stdout) => (failure ? reject(failure) : resolve(stdout.trim())),
          )
        })
      const observe = async (label: string, operation: () => Promise<unknown>) => {
        try {
          return `${label}: ${JSON.stringify(await operation())}`
        } catch (failure) {
          return `${label}: unavailable (${failure instanceof Error ? failure.name : 'error'})`
        }
      }
      const [disk, localHead, localHeadNote, remoteHead, remoteHeadNote, dirty] = await Promise.all(
        [
          observe('disk note', () =>
            readFile(join(dir, 'note.md'), {
              encoding: 'utf8',
              signal: AbortSignal.timeout(1_000),
            }),
          ),
          observe('local HEAD', () => inspectGit(dir, ['rev-parse', 'HEAD'])),
          observe('note at local HEAD', () => inspectGit(dir, ['show', 'HEAD:note.md'])),
          observe('bare remote main', () => inspectGit(origin, ['rev-parse', 'refs/heads/main'])),
          observe('note at bare remote main', () =>
            inspectGit(origin, ['show', 'refs/heads/main:note.md']),
          ),
          observe('working tree', () => inspectGit(dir, ['status', '--porcelain=v2'])),
        ],
      )
      const details = [
        ...admitted,
        disk,
        localHead,
        localHeadNote,
        remoteHead,
        remoteHeadNote,
        dirty,
      ]
      throw new Error(
        formatDiagnosticReport(error instanceof Error ? error.message : String(error), details, [
          dir,
          teammate,
          origin,
          tmpdir(),
        ]),
        { cause: error },
      )
    }
    const sha = (await plainGit(dir, ['rev-parse', '--short=7', 'HEAD'])).trim()
    const commit = log.entries().find((e) => e.message.startsWith('Committed'))!
    expect(commit).toMatchObject({
      channel: 'git',
      level: 'info',
      message: `Committed ${sha} Update note.md`,
      remote: 'syv-ai/notes',
    })
    expect(lines()).toContain('git:info:Pushed 1 commit to origin/main')
  })

  it('pushes autosave after a concurrent clean commit settles', async () => {
    let holdNextStatus = false
    let releaseStatus!: () => void
    let markStatusHeld!: () => void
    const statusHeld = new Promise<void>((resolve) => (releaseStatus = resolve))
    const statusStarted = new Promise<void>((resolve) => (markStatusHeld = resolve))
    const { active, dir, origin } = await rig({
      repo: (real) =>
        new Proxy(real, {
          get(target, property, receiver) {
            const method = Reflect.get(target, property, receiver)
            if (property !== 'status' || typeof method !== 'function') return method
            return async (...args: unknown[]) => {
              if (holdNextStatus) {
                holdNextStatus = false
                markStatusHeld()
                await statusHeld
              }
              return method.apply(target, args)
            }
          },
        }) as GitRepo,
      onCommitted: (vault, paths) => {
        if (paths === null) return
        holdNextStatus = true
        queueMicrotask(() => void vault.commitNow())
      },
    })
    await active.caughtUp()
    await active.pushNow()
    await writeFile(join(dir, 'note.md'), 'hello\n', 'utf8')
    await statusStarted
    await sleep(100)
    releaseStatus()
    await waitFor('the autosaved commit on the remote', async () => {
      const remoteHead = await plainGit(origin, ['rev-parse', 'refs/heads/main'])
      const localHead = await plainGit(dir, ['rev-parse', 'HEAD'])
      return remoteHead.trim() === localHead.trim()
    })
  })

  it('logs a manual pause and its lifting as state changes', async () => {
    const { active, lines } = await rig()
    active.pause('an agent turn is running')
    active.resume()
    await waitFor('up to date again', () => lines().includes('sync:info:Sync: up to date'))
    expect(lines()).toContain('sync:info:Sync paused: an agent turn is running')
  })
})
