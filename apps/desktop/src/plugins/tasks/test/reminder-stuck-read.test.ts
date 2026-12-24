import type { Task, VaultSnapshot } from '@holi/shared'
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

const reminding = (title: string): Task => ({
  path: 'task.t.md',
  title,
  status: 'todo',
  tags: [],
  assignees: [],
  description: '',
  due: '2026-11-13',
  reminder: '2026-11-12T09:00',
})

const snapshot = (title: string): VaultSnapshot => ({
  docs: [],
  files: [],
  dirs: [],
  icons: {},
  ignored: [],
  claimed: {
    tasks: {
      broken: [],
      items: [reminding(title)],
    },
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

it('notifies for the other vaults while one vault never finishes reading', async () => {
  const { shown } = begin(['stuck', 'well'], {
    scan: (root) => (root.endsWith('stuck') ? never() : Promise.resolve(snapshot('well'))),
  })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual(['well'])
})

it('reads a stuck vault again, and ever more rarely', async () => {
  const scan = vi.fn<AppCtx['scan']>(() => never())
  begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(60 * REMINDER_TICK_MS)
  const inTheFirstHour = scan.mock.calls.length
  await vi.advanceTimersByTimeAsync(60 * REMINDER_TICK_MS)
  const inTheSecondHour = scan.mock.calls.length - inTheFirstHour
  expect(inTheFirstHour).toBeGreaterThan(1)
  expect(inTheSecondHour).toBeLessThan(inTheFirstHour)
})

it('notifies for a stuck vault once a new read of it succeeds', async () => {
  const scan = vi
    .fn<AppCtx['scan']>()
    .mockReturnValueOnce(never())
    .mockResolvedValue(snapshot('back'))
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(60 * REMINDER_TICK_MS)
  expect(shown).toEqual(['back'])
})

it('uses a read that finished after its check had stopped waiting', async () => {
  let finish!: (read: VaultSnapshot) => void
  const scan = vi.fn<AppCtx['scan']>(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const { shown } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS - 1)
  finish(snapshot('slow'))
  await vi.advanceTimersByTimeAsync(1)
  expect(shown).toEqual(['slow'])
})

it('drops the read of a vault that is no longer listed', async () => {
  let finish!: (read: VaultSnapshot) => void
  const scan = vi.fn<AppCtx['scan']>(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const { shown, listed } = begin(['stuck'], { scan })
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS - 1)
  const [removed] = listed.splice(0)
  await vi.advanceTimersByTimeAsync(1)
  finish(snapshot('old'))
  listed.push(removed!)
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(scan).toHaveBeenCalledTimes(2)
  expect(shown).toEqual([])
})

it('checks again after the list of vaults never arrived', async () => {
  const vaults = vi
    .fn<AppCtx['vaults']>()
    .mockReturnValueOnce(never())
    .mockResolvedValue([{ remote: 'fixture/well', root: join(folder, 'well') }])
  const { shown } = begin([], { vaults })
  await vi.advanceTimersByTimeAsync(60 * REMINDER_TICK_MS)
  expect(shown).toEqual(['well'])
})

it('leaves no timer and notifies nothing once stopped during a stuck read', async () => {
  let finish!: (read: VaultSnapshot) => void
  const { shown } = begin(['stuck'], {
    scan: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  })
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.getTimerCount()).toBeGreaterThan(1)
  stop?.()
  expect(vi.getTimerCount()).toBe(0)
  finish(snapshot('old'))
  await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
  expect(shown).toEqual([])
})
