import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createScheduler, parseSchedulesFile, type Scheduler } from '../main/scheduler'
import { listed } from './listed'
import { schedulesStore } from '../main/store'

const vault = () => ({ remote: 'ada/notes', root })
const OTHER_VAULT = {
  'ada/other': {
    '.holi/schedules/digest.md': {
      approved: 'a1b2',
      runs: [{ at: '2026-12-21T08:00:00.000Z', trigger: 'schedule', outcome: 'started' }],
    },
  },
}
let root: string
let data: string
let file: string
let logged: { level: string; detail?: string }[]
let scheduler: Scheduler
let checks: string[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-schedules-'))
  data = await mkdtemp(join(tmpdir(), 'holi-schedules-data-'))
  file = join(data, 'schedules.json')
  logged = []
  checks = []
  await mkdir(join(root, '.holi/schedules'), { recursive: true })
  await writeFile(
    join(root, '.holi/schedules/inbox.local.md'),
    '---\nname: Inbox\ncron: "*/30 * * * *"\n---\nCheck my mail.\n',
  )
  scheduler = createScheduler({
    signApproval: (remote, path, digest) => JSON.stringify([remote, path, digest]),
    store: schedulesStore(data, (level, _message, detail) => logged.push({ level, detail })),
    provider: async () => 'claude',
    googleServices: async () => null,
    onPowerChange: () => () => {},
    sessions: {
      launch: async () => ({ ok: true, sessionId: 'job1' }),
      sessions: () => [],
      runStatus: async () => ({ kind: 'gone' }),
      stopRuns: async () => ({ stopped: [], gone: [], failed: [] }),
      stop: async () => ({ ok: true }),
      watched: () => false,
      onTurnEnd: () => () => {},
    },
    emit: () => {},
    log: (line) => checks.push(line),
    tell: () => {},
    lastTurn: async () => null,
  })
})

afterEach(async () => {
  await scheduler.dispose()
  await Promise.all([root, data].map((dir) => rm(dir, { recursive: true, force: true })))
})

const status = async (): Promise<string> => (await listed(scheduler.list(vault())))[0]!.status

it('preserves unknown state and literal special keys but rejects array-shaped entries', async () => {
  const sample = {
    ['__proto__']: { ['__proto__']: { runs: [], future: { enabled: false } }, invalid: [] },
  }
  await writeFile(file, JSON.stringify(sample))
  await scheduler.enable(vault(), 'inbox')
  const stored = JSON.parse(await readFile(file, 'utf8'))
  expect(Object.hasOwn(stored, '__proto__')).toBe(true)
  expect(Object.hasOwn(stored.__proto__, '__proto__')).toBe(true)
  expect(stored.__proto__.__proto__.future).toEqual({ enabled: false })
  expect(stored.__proto__).not.toHaveProperty('invalid')
})

it('keeps the approvals and runs a damaged file held when an automation is turned on', async () => {
  const damaged = JSON.stringify(OTHER_VAULT).slice(0, -2)
  await writeFile(file, damaged)

  expect(await status()).toBe('off')
  await scheduler.enable(vault(), 'inbox')

  expect(await status()).toBe('on')
  const [aside] = (await readdir(data)).filter((name) => name !== 'schedules.json')
  expect(await readFile(join(data, aside!), 'utf8')).toBe(damaged)
  expect(logged).toEqual([{ level: 'warn', detail: join(data, aside!) }])
})

it('keeps every vault in the file as this build writes it', async () => {
  await writeFile(file, JSON.stringify(OTHER_VAULT))

  await scheduler.enable(vault(), 'inbox')

  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject(OTHER_VAULT)
  expect(logged).toEqual([])
})

it('turns nothing on over a file written by a newer Holi', async () => {
  const newer = JSON.stringify({ version: 2, vaults: OTHER_VAULT })
  await writeFile(file, newer)

  await expect(scheduler.enable(vault(), 'inbox')).rejects.toMatchObject({
    code: 'UNAVAILABLE',
  })

  expect(await readFile(file, 'utf8')).toBe(newer)
  expect(logged).toEqual([])
})

it('logs a check that keeps failing for one reason once, and again after one that passed', async () => {
  const newer = JSON.stringify({ version: 2, vaults: OTHER_VAULT })
  scheduler.attach(vault())
  await writeFile(file, newer)
  await scheduler.tick()
  await scheduler.tick()
  expect(checks).toHaveLength(1)

  await writeFile(file, JSON.stringify(OTHER_VAULT))
  await scheduler.tick()
  await writeFile(file, newer)
  await scheduler.tick()
  expect(checks).toHaveLength(2)
})

it('says it cannot when a damaged file cannot be set aside', async () => {
  await writeFile(file, '{')
  await chmod(data, 0o555)
  try {
    await expect(scheduler.list(vault())).rejects.toMatchObject({ code: 'UNAVAILABLE' })
    expect(await readFile(file, 'utf8')).toBe('{')
  } finally {
    await chmod(data, 0o755)
  }
})

it('removes no automation while its approvals cannot be read', async () => {
  await writeFile(file, JSON.stringify({ version: 2, vaults: OTHER_VAULT }))

  await expect(scheduler.remove(vault(), 'inbox')).rejects.toMatchObject({ code: 'UNAVAILABLE' })

  expect((await stat(join(root, '.holi/schedules/inbox.local.md'))).isFile()).toBe(true)
})

it('keeps of a stored automation the runs and times it can read, in the form Holi writes', () => {
  const run = {
    at: '2026-12-21T08:00:00.000Z',
    trigger: 'manual',
    outcome: 'started',
    jobId: 'job1',
    message: 'said',
    cause: 'file "a.md" added',
    finishedAt: '2026-12-21T08:04:00.000Z',
    kept: true,
  }
  const without = (key: keyof typeof run) =>
    Object.fromEntries(Object.entries(run).filter(([name]) => name !== key))
  const parsed = parseSchedulesFile({
    'ada/notes': {
      'a.local.md': {
        approved: 'a1b2',
        approvedAt: 'Dec 25',
        lastRun: '2026-12-23T06:12:00Z',
        momentsSince: {
          task: '1',
          'calendar:a': run.at,
          'calendar:b': '2026-12-21',
        },
        runs: [
          run,
          { ...run, at: '2026-12-23T04:13:00Z' },
          { ...run, at: '2026-12-23T05:13+01:00', finishedAt: '2026-12-23T04:53:00.5Z' },
          { ...run, at: 'not a time' },
          { ...run, at: '2026-12-21' },
          { ...run, at: '1' },
          { ...run, at: 'Dec 25' },
          { ...run, at: '2026-12-23T04:13:00' },
          { ...run, at: '2026-02-30T00:00:00.000Z' },
          { ...run, trigger: 'whim' },
          { ...run, outcome: 'ran' },
          { ...run, outcome: 'toString' },
          [run],
          { ...run, jobId: 5 },
          { ...run, cause: null },
          { ...run, message: { text: 'no' } },
          { ...run, finishedAt: 'later' },
          { ...run, kept: 'yes' },
        ],
      },
    },
  })

  expect(parsed).toEqual({
    'ada/notes': {
      'a.local.md': {
        approved: 'a1b2',
        momentsSince: { 'calendar:a': run.at },
        lastRun: '2026-12-23T06:12:00Z',
        runs: [
          run,
          { ...run, at: '2026-12-23T04:13:00Z' },
          { ...run, at: '2026-12-23T05:13+01:00', finishedAt: '2026-12-23T04:53:00.5Z' },
          without('jobId'),
          without('cause'),
          without('message'),
          without('finishedAt'),
          without('kept'),
        ],
      },
    },
  })
})
