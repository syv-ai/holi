import { join } from 'node:path'
import { jsonFileStore } from '../../../../main/plugin-api'

/** @public */
export const TURNS_FILE = '.holi/state/turns.local.json'

export interface TurnRecord {
  base: string
  end: string
  at: string
  sessionId?: string
  overlapped?: boolean
  incoming?: { base: string; end: string; at: string }
}

export interface TurnLog {
  list(): Promise<TurnRecord[]>
  append(record: TurnRecord): Promise<void>
}

const CAP = 50

function isRecord(value: unknown): value is TurnRecord {
  if (value === null || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    typeof r['base'] === 'string' && typeof r['end'] === 'string' && typeof r['at'] === 'string'
  )
}

export function openTurnLog(vaultRoot: string): TurnLog {
  const store = jsonFileStore<TurnRecord[]>(
    join(vaultRoot, TURNS_FILE),
    (raw) => {
      return Array.isArray(raw) ? raw.filter(isRecord).slice(0, CAP) : []
    },
    { guard: false },
  )

  const list = async (): Promise<TurnRecord[]> => {
    try {
      return await store.read()
    } catch {
      return []
    }
  }

  const append = async (record: TurnRecord): Promise<void> => {
    await store.update((previous) => {
      const noChange = (r: TurnRecord): boolean =>
        r.base === r.end &&
        r.incoming === undefined &&
        r.sessionId !== undefined &&
        r.sessionId === record.sessionId
      const retained = noChange(record) ? previous.filter((r) => !noChange(r)) : previous
      return [record, ...retained].slice(0, CAP)
    })
  }

  return { list, append }
}
