import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isMailLabelId,
  type MailLabelState,
  type MailLabelPreferences,
} from '../shared/mail-labels'

export type MailLabelStoredPreferences = MailLabelPreferences & { classificationRevision: number }

type Data = {
  version: 1
  accounts: Record<
    string,
    { threads: Record<string, MailLabelState>; preferences: MailLabelStoredPreferences }
  >
}

const queues = new Map<string, Promise<unknown>>()

const empty = (): Data => ({ version: 1, accounts: Object.create(null) })
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(raw: unknown): Data {
  if (!record(raw) || raw.version !== 1 || !record(raw.accounts))
    throw new Error('Invalid mail labels store')
  for (const account of Object.values(raw.accounts)) {
    if (!record(account) || !record(account.threads) || !record(account.preferences))
      throw new Error('Invalid mail labels store')
    const preferences = account.preferences
    if (
      !Array.isArray(preferences.enabled) ||
      preferences.enabled.some((id) => !isMailLabelId(id)) ||
      typeof preferences.automatic !== 'boolean' ||
      (preferences.boardSync !== undefined && typeof preferences.boardSync !== 'boolean') ||
      (preferences.classificationRevision !== undefined &&
        (!Number.isSafeInteger(preferences.classificationRevision) ||
          (preferences.classificationRevision as number) < 0)) ||
      !Number.isSafeInteger(preferences.revision) ||
      (preferences.revision as number) < 0
    )
      throw new Error('Invalid mail labels store')
    preferences.classificationRevision ??= preferences.revision
    preferences.boardSync ??= true
    delete preferences.approvedProvider
    for (const state of Object.values(account.threads)) {
      if (
        !record(state) ||
        !Array.isArray(state.labels) ||
        state.labels.some((id) => !isMailLabelId(id)) ||
        (state.manualOverrides !== undefined &&
          (!Array.isArray(state.manualOverrides) ||
            state.manualOverrides.some((id) => !isMailLabelId(id)))) ||
        (state.subject !== undefined && typeof state.subject !== 'string') ||
        (state.webUrl !== undefined && typeof state.webUrl !== 'string') ||
        (state.task !== undefined &&
          (!record(state.task) ||
            !['none', 'ready', 'pending', 'unavailable', 'error'].includes(
              state.task.status as string,
            ) ||
            (state.task.path !== undefined && typeof state.task.path !== 'string') ||
            (state.task.message !== undefined && typeof state.task.message !== 'string'))) ||
        !Number.isSafeInteger(state.revision) ||
        (state.revision as number) < 0
      )
        throw new Error('Invalid mail labels store')
    }
  }
  const data = raw as Data
  data.accounts = Object.assign(Object.create(null), data.accounts)
  for (const account of Object.values(data.accounts))
    account.threads = Object.assign(Object.create(null), account.threads)
  return data
}

export function createMailLabelStore(userData: string) {
  const path = join(userData, 'google-mail-labels.json')
  const read = async (): Promise<Data> => {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
      throw error
    }
    try {
      return parse(JSON.parse(text))
    } catch {
      throw new Error('Unable to read mail labels state')
    }
  }
  const update = <T>(
    change: (data: Data) => { data: Data; result: T },
    assertCurrent: () => void | Promise<void> = () => {},
  ): Promise<T> => {
    const run = (queues.get(path) ?? Promise.resolve()).then(async () => {
      await assertCurrent()
      const current = await read()
      await assertCurrent()
      const { data, result } = change(current)
      await mkdir(userData, { recursive: true })
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
      try {
        await assertCurrent()
        await writeFile(temporary, JSON.stringify(data), { mode: 0o600 })
        await assertCurrent()
        await rename(temporary, path)
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
      return result
    })
    queues.set(
      path,
      run.catch(() => {}),
    )
    return run
  }
  return { read, update }
}
