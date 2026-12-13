import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAIL_LABELS,
  isMailLabelId,
  type MailLabelId,
  type MailLabelState,
  type MailLabelPreferences,
} from '../shared/mail-labels'

type Data = {
  version: 1
  accounts: Record<
    string,
    { threads: Record<string, MailLabelState>; preferences: MailLabelPreferences }
  >
}

const empty = (): Data => ({ version: 1, accounts: {} })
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
      (preferences.approvedProvider !== null && typeof preferences.approvedProvider !== 'string') ||
      !Number.isSafeInteger(preferences.revision)
    )
      throw new Error('Invalid mail labels store')
    for (const state of Object.values(account.threads)) {
      if (
        !record(state) ||
        !Array.isArray(state.labels) ||
        state.labels.some((id) => !isMailLabelId(id)) ||
        (state.manualOverrides !== undefined &&
          (!Array.isArray(state.manualOverrides) || state.manualOverrides.some((id) => !isMailLabelId(id)))) ||
        !Number.isSafeInteger(state.revision) || state.revision < 0
      )
        throw new Error('Invalid mail labels store')
    }
  }
  return raw as Data
}

export function createMailLabelStore(userData: string) {
  const path = join(userData, 'google-mail-labels.json')
  let queue = Promise.resolve()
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
  const update = <T>(change: (data: Data) => { data: Data; result: T }): Promise<T> => {
    const run = queue.then(async () => {
      const current = await read()
      const { data, result } = change(current)
      await mkdir(userData, { recursive: true })
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
      await writeFile(temporary, JSON.stringify(data), { mode: 0o600 })
      await rename(temporary, path)
      return result
    })
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
  return { read, update }
}
