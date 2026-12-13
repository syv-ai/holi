import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type Candidate = { messageId: string; threadId: string; historyId: string }
type ConnectionState = {
  historyId?: string
  candidates: Candidate[]
  attempted: string[]
  lastRunAt: number
}
type Data = { version: 1; connections: Record<string, ConnectionState> }

const emptyConnection = (): ConnectionState => ({ candidates: [], attempted: [], lastRunAt: 0 })
const empty = (): Data => ({ version: 1, connections: {} })
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parse(value: unknown): Data {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.connections))
    throw new Error('Invalid mail label classifier state')
  for (const state of Object.values(value.connections)) {
    if (
      !isRecord(state) ||
      !Array.isArray(state.candidates) ||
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
      (state.historyId !== undefined && typeof state.historyId !== 'string')
    )
      throw new Error('Invalid mail label classifier state')
  }
  return value as Data
}

export function createMailLabelClassifierState(userData: string) {
  const path = join(userData, 'google-mail-label-classifier.json')
  let queue = Promise.resolve()

  async function read(): Promise<Data> {
    try {
      return parse(JSON.parse(await readFile(path, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
      throw new Error('Unable to read mail label classifier state', { cause: error })
    }
  }

  function update<T>(change: (state: ConnectionState) => T, connectionId: string): Promise<T> {
    if (!connectionId) return Promise.reject(new Error('Mail connection is required'))
    const run = queue.then(async () => {
      const data = await read()
      const connection = (data.connections[connectionId] ??= emptyConnection())
      const result = change(connection)
      await mkdir(userData, { recursive: true })
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
      await writeFile(temporary, JSON.stringify(data), { mode: 0o600 })
      await rename(temporary, path)
      return result
    })
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  return {
    read: async (connectionId: string): Promise<ConnectionState> => {
      const data = await read()
      return structuredClone(data.connections[connectionId] ?? emptyConnection())
    },
    update,
  }
}
