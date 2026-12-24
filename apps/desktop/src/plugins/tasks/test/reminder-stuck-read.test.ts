import { SETTINGS_LOCAL_FILE, type Task, type VaultSnapshot } from '@holi/shared'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testCredentials } from '../../../../test/helpers/credentials'
import type { AppCtx } from '../../../main/plugin-api'
import { REMINDER_TICK_MS } from '../main/reminders/runtime'
import { startReminders } from '../main/reminders/start'

vi.mock('../../../main/plugin-api', async () => {
  const { startMachineClock } = await import('../../../main/machine-clock')
  return { installedInfos: () => [], readVaultStatuses: async () => [], startMachineClock }
})

const never = <T>(): Promise<T> => new Promise(() => {})

let folder: string
let stop: (() => unknown) | undefined

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'holi-reminder-stuck-'))
  await mkdir(join(folder, 'stuck'))
  await mkdir(join(folder, 'well'))
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 10, 12, 12, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  stop?.()
  stop = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(folder, { recursive: true, force: true })
})

const reminding = (title: string, extra: Partial<Task> = {}): Task => ({
  path: 'task.t.md',
  title,
  status: 'todo',
  tags: [],
  assignees: [],
  description: '',
  due: '2026-11-13',
  reminder: '2026-11-12T09:00',
  ...extra,
})

const snapshot = (title: string, extra: Partial<Task> = {}): VaultSnapshot => ({
  docs: [],
  files: [],
  dirs: [],
  icons: {},
  ignored: [],
  claimed: {
    tasks: { broken: [], items: [reminding(title, extra)] },
  },
})

function begin(names: string[], over: Partial<AppCtx> = {}) {
  const shown: string[] = []
  const listed = names.map((name) => ({ remote: `fixture/${name}`, root: join(folder, name) }))
  stop = startReminders({
    userData: folder,
    credentials: testCredentials,
    vaults: async () => [...listed],
    scan: async () => snapshot('well'),
    viewerLogin: () => null,
    notify: ({ title }) => void shown.push(title),
    navigate: () => {},
    open: () => {},
    ...over,
  })
  return { shown, listed }
}

function heldScans() {
  const reads: { finish(read: VaultSnapshot): void; fail(error: Error): void }[] = []
  const scan = vi.fn<AppCtx['scan']>(
    () => new Promise((finish, fail) => void reads.push({ finish, fail })),
  )
  return { reads, scan }
}

const HOUR = 60 * REMINDER_TICK_MS

async function startsPerHour(read: { mock: { calls: unknown[] } }, hours: number) {
  const starts: number[] = []
  for (let hour = 0; hour < hours; hour++) {
    const before = read.mock.calls.length
    await vi.advanceTimersByTimeAsync(HOUR)
    starts.push(read.mock.calls.length - before)
  }
  return starts
}

it('notifies for the other vaults without waiting for one that never finishes reading', async () => {
  const { shown } = begin(['stuck', 'well'], {
    scan: (root) => (root.endsWith('stuck') ? never() : Promise.resolve(snapshot('well'))),
  })
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['well'])
})

it('recovers at the next check from one read of a vault that hangs', async () => {
  const scan = vi
    .fn<AppCtx['scan']>()
    .mockReturnValueOnce(never())
    .mockResolvedValue(snapshot('back'))
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual(['back'])
})

it('recovers at the next check from one list of vaults that hangs', async () => {
  const vaults = vi
    .fn<AppCtx['vaults']>()
    .mockReturnValueOnce(never())
    .mockResolvedValue([{ remote: 'fixture/well', root: join(folder, 'well') }])
  const { shown } = begin([], { vaults })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual(['well'])
})

it('uses a slow read the moment it finishes', async () => {
  const { reads, scan } = heldScans()
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS + 5_000)
  reads[0]!.finish(snapshot('slow'))
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['slow'])
})

it('goes by the newest read when an older one finishes after it', async () => {
  const { reads, scan } = heldScans()
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  reads[1]!.finish(snapshot('moved', { reminder: '2026-11-12T12:03' }))
  await vi.advanceTimersByTimeAsync(1)
  reads[0]!.finish(snapshot('before the move'))
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual([])
})

it('notifies for what has come due since the newest read when an older one finishes', async () => {
  const { reads, scan } = heldScans()
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  reads[1]!.finish(snapshot('now due', { reminder: '2026-11-12T12:03' }))
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual([])
  reads[0]!.finish(snapshot('now due', { reminder: '2026-11-12T12:03' }))
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['now due'])
})

it('reads again at the next check after a slow read fails', async () => {
  const { reads, scan } = heldScans()
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS - 1)
  reads[0]!.fail(new Error('unreadable'))
  await vi.advanceTimersByTimeAsync(1)
  reads[1]!.finish(snapshot('back'))
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['back'])
})

it.each(['vault', 'list of vaults'])(
  'reads a stuck %s less often, at a pace that holds, and at every check once it answers',
  async (what) => {
    let hangs = true
    const listed = [{ remote: 'fixture/well', root: join(folder, 'well') }]
    const scan = vi.fn<AppCtx['scan']>(async () =>
      what === 'vault' && hangs ? never() : snapshot('back'),
    )
    const vaults = vi.fn<AppCtx['vaults']>(async () =>
      what !== 'vault' && hangs ? never() : listed,
    )
    const { shown } = begin([], { scan, vaults })
    const read = what === 'vault' ? scan : vaults
    const checksPerHour = HOUR / REMINDER_TICK_MS
    const [, second, ...later] = await startsPerHour(read, 12)
    expect(second).toBeGreaterThan(1)
    expect(second).toBeLessThan(checksPerHour / 2)
    expect(new Set(later)).toEqual(new Set([second]))

    hangs = false
    const [, afterwards] = await startsPerHour(read, 2)
    expect(shown).toEqual(['back'])
    expect(afterwards).toBe(checksPerHour)
  },
)

it('drops the read of a vault that is no longer listed', async () => {
  const { reads, scan } = heldScans()
  const { shown, listed } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS - 1)
  listed.splice(0)
  await vi.advanceTimersByTimeAsync(1)
  reads[0]!.finish(snapshot('old'))
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual([])
})

it('keeps an unwritten mark while its vault is not listed', async () => {
  const blocked = join(folder, 'stuck', SETTINGS_LOCAL_FILE)
  await mkdir(blocked, { recursive: true })
  const names = ['stuck', 'well']
  const { shown, listed } = begin(names)
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['well'])

  const [removed] = listed.splice(0, 1)
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  await rm(blocked, { recursive: true })
  listed.push(removed!)
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  stop?.()
  const restarted = begin(names)
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(restarted.shown).toEqual([])
})

it.each(['finishes', 'fails'] as const)(
  'says and shows nothing when a read %s after the reminders stopped',
  async (how) => {
    const { reads, scan } = heldScans()
    let failList!: (error: Error) => void
    const { shown } = begin([], {
      scan,
      vaults: vi
        .fn<AppCtx['vaults']>()
        .mockResolvedValueOnce([{ remote: 'fixture/stuck', root: join(folder, 'stuck') }])
        .mockImplementation(() => new Promise((_, fail) => (failList = fail))),
    })
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
    stop?.()
    expect(vi.getTimerCount()).toBe(0)
    if (how === 'finishes') reads[0]!.finish(snapshot('old'))
    else {
      reads[0]!.fail(new Error('unreadable'))
      failList(new Error('unreadable'))
    }
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
    expect(shown).toEqual([])
    expect(console.warn).not.toHaveBeenCalled()
  },
)
