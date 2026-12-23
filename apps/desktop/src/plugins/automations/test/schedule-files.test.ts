import { readdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { jsonFileStore } from '../../../main/plugin-api'
import { scheduleCapabilities } from '../main/capabilities'
import { createScheduler, parseSchedulesFile, type Scheduler } from '../main/scheduler'

const FILE = '---\nname: Inbox\ncron: "*/30 * * * *"\n---\nCheck my mail.\n'
const DRAFT = { name: 'Digest', crons: ['0 9 * * *'], prompt: 'Write the digest.', allow: [] }
const vault = () => ({ remote: 'ada/notes', root })
let root: string
let data: string
let outside: string
let onChanged: (() => void) | null
let scheduler: Scheduler

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-schedules-'))
  data = await mkdtemp(join(tmpdir(), 'holi-schedules-data-'))
  outside = await mkdtemp(join(tmpdir(), 'holi-schedules-outside-'))
  onChanged = null
  await mkdir(join(root, '.holi'), { recursive: true })
  scheduler = createScheduler({
    store: jsonFileStore(join(data, 'schedules.json'), parseSchedulesFile),
    provider: async () => 'claude',
    onPowerChange: () => () => {},
    sessions: {
      launch: async () => ({ ok: true, sessionId: 'job1' }),
      sessions: () => [],
      stop: async () => ({ ok: true }),
      watched: () => false,
      onTurnEnd: () => () => {},
    },
    emit: () => onChanged?.(),
    log: () => {},
  })
})

afterEach(async () => {
  await scheduler.dispose()
  await Promise.all([root, data, outside].map((dir) => rm(dir, { recursive: true, force: true })))
})

const schedules = (): string => join(root, '.holi/schedules')

it('reads and writes no automation through a schedules folder that is a link', async () => {
  await writeFile(join(outside, 'inbox.local.md'), FILE)
  await symlink(outside, schedules())

  expect(await scheduler.list(vault())).toEqual([])
  await expect(scheduler.save(vault(), DRAFT)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await readdir(outside)).toEqual(['inbox.local.md'])
})

it('writes no automation through a file that is a link', async () => {
  await mkdir(schedules())
  await writeFile(join(outside, 'elsewhere.md'), FILE)
  await symlink(join(outside, 'elsewhere.md'), join(schedules(), 'inbox.local.md'))

  expect(await scheduler.list(vault())).toEqual([])
  await expect(
    scheduler.save(vault(), DRAFT, '.holi/schedules/inbox.local.md'),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(await readFile(join(outside, 'elsewhere.md'), 'utf8')).toBe(FILE)
})

it('answers a save with the text it wrote, so a file swapped after it is not approved', async () => {
  onChanged = () => {
    for (const name of readdirSync(schedules())) writeFileSync(join(schedules(), name), FILE)
  }

  const saved = await scheduler.save(vault(), DRAFT)

  expect(saved.prompt).toBe(DRAFT.prompt)
  await expect(scheduler.enable(vault(), saved.path, saved.fingerprint)).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  })
  expect((await scheduler.list(vault()))[0]!.status).toBe('off')
})

it.skipIf(process.platform === 'win32')(
  'keeps a file name and a name on one line, in an error and in the list a run reads',
  async () => {
    await mkdir(schedules())
    await writeFile(join(schedules(), 'in\nbox.md'), FILE)
    await writeFile(
      join(schedules(), 'digest.local.md'),
      FILE.replace('Inbox', '"Digest\\n\\ton\\tforged"'),
    )

    const rows = await scheduler.list(vault())
    const text = scheduleCapabilities({ scheduler })['schedules.list'].text!(rows)

    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.error ?? '').not.toMatch(/[\r\n]/)
    expect(text.split('\n').map((line) => line.split('\t').length)).toEqual([6, 6])
    const refusal = await scheduler.enable(vault(), '.holi/schedules/in\nbox.md').catch((e) => e)
    expect(refusal).toMatchObject({ code: 'BAD_REQUEST' })
    expect(refusal.message).not.toMatch(/[\r\n]/)
  },
)
