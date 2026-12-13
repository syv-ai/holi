import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type MailLabelCandidate = { messageId: string; threadId: string; historyId: string }
export type MailLabelConnectionState = {
  historyId?: string
  preferenceRevision?: number
  enabledAt?: number
  candidates: MailLabelCandidate[]
  attempted: string[]
  lastRunAt: number
}
type Data = {
  version: 1
  connections: Record<string, MailLabelConnectionState>
  vaultRuns?: Record<string, number>
}

const queues = new Map<string, Promise<unknown>>()
const emptyConnection = (): MailLabelConnectionState => ({
  candidates: [],
  attempted: [],
  lastRunAt: 0,
})
const empty = (): Data => ({ version: 1, connections: {} })
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(value: unknown): Data {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.connections))
    throw new Error('Invalid mail label classifier state')
  if (
    value.vaultRuns !== undefined &&
    (!isRecord(value.vaultRuns) ||
      !Object.values(value.vaultRuns).every((at) => typeof at === 'number' && Number.isFinite(at)))
  )
    throw new Error('Invalid mail label classifier state')
  for (const state of Object.values(value.connections)) {
    if (
      !isRecord(state) ||
      !Array.isArray(state.candidates) ||
      state.candidates.length > 100 ||
      !state.candidates.every(
        (candidate) =>
          isRecord(candidate) &&
          typeof candidate.messageId === 'string' &&
          typeof candidate.threadId === 'string' &&
          typeof candidate.historyId === 'string',
      ) ||
      !Array.isArray(state.attempted) ||
      !state.attempted.every((id) => typeof id === 'string') ||
      typeof state.lastRunAt !== 'number' ||
      !Number.isFinite(state.lastRunAt) ||
      (state.historyId !== undefined && typeof state.historyId !== 'string') ||
      (state.preferenceRevision !== undefined && !Number.isInteger(state.preferenceRevision)) ||
      (state.enabledAt !== undefined &&
        (typeof state.enabledAt !== 'number' || !Number.isFinite(state.enabledAt)))
    )
      throw new Error('Invalid mail label classifier state')
  }
  return value as Data
}

export function createMailLabelClassifierState(userData: string) {
  const path = join(userData, 'google-mail-label-classifier.json')
  async function readData(): Promise<Data> {
    try {
      return parse(JSON.parse(await readFile(path, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
      throw new Error('Unable to read mail label classifier state', { cause: error })
    }
  }
  function transact<T>(change: (data: Data) => T, current: () => boolean): Promise<T> {
    const run = (queues.get(path) ?? Promise.resolve()).then(async () => {
      const data = await readData()
      if (!current()) throw new Error('Mail classifier is no longer current')
      const result = change(data)
      await mkdir(userData, { recursive: true })
      if (!current()) throw new Error('Mail classifier is no longer current')
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
      try {
        await writeFile(temporary, JSON.stringify(data), { mode: 0o600 })
        if (!current()) throw new Error('Mail classifier is no longer current')
        await rename(temporary, path)
        return result
      } finally {
        await rm(temporary, { force: true })
      }
    })
    queues.set(
      path,
      run.catch(() => {}),
    )
    return run
  }
  return {
    read: async (connectionId: string): Promise<MailLabelConnectionState> => {
      await queues.get(path)
      return structuredClone((await readData()).connections[connectionId] ?? emptyConnection())
    },
    update<T>(
      change: (state: MailLabelConnectionState) => T,
      connectionId: string,
      current = () => true,
    ): Promise<T> {
      if (!connectionId) return Promise.reject(new Error('Mail connection is required'))
      return transact(
        (data) => change((data.connections[connectionId] ??= emptyConnection())),
        current,
      )
    },
    claim(
      connectionId: string,
      ids: string[],
      at: number,
      vault: string,
      current = () => true,
    ): Promise<boolean> {
      return transact((data) => {
        const state = data.connections[connectionId]
        const runs = (data.vaultRuns ??= {})
        if (
          !state ||
          (runs[vault] !== undefined && at - runs[vault]! < 300_000) ||
          ids.some(
            (id) =>
              state.attempted.includes(id) || !state.candidates.some((c) => c.messageId === id),
          )
        )
          return false
        state.attempted.push(...ids)
        state.candidates = state.candidates.filter((c) => !ids.includes(c.messageId))
        state.lastRunAt = at
        runs[vault] = at
        return true
      }, current)
    },
    purge(connectionId: string): Promise<void> {
      return transact(
        (data) => {
          delete data.connections[connectionId]
        },
        () => true,
      )
    },
  }
}
