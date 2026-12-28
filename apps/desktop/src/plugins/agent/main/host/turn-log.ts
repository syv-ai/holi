import { stateFileStore } from '../../../../main/plugin-api'

/** @public */
export const TURNS_FILE = '.holi/state/turns.local.json'

export interface TurnRecord {
  base: string
  end: string
  at: string
  sessionId?: string
  logicalTurnId?: string
  overlapped?: boolean
  incoming?: { base: string; end: string; at: string }
}

export interface TurnLog {
  list(): Promise<TurnRecord[]>
  append(record: TurnRecord, protectedTurns?: ReadonlySet<string>): Promise<void>
}

const CAP = 50

function retainRecentTurns(
  records: TurnRecord[],
  protectedTurns?: ReadonlySet<string>,
): TurnRecord[] {
  const retained = new Set<string | number>()
  return records.filter(({ sessionId, logicalTurnId }, index) => {
    const key =
      sessionId === undefined || logicalTurnId === undefined
        ? index
        : JSON.stringify([sessionId, logicalTurnId])
    if (retained.has(key)) return true
    if (retained.size >= CAP)
      return logicalTurnId !== undefined && protectedTurns?.has(logicalTurnId) === true
    retained.add(key)
    return true
  })
}

function isRecord(value: unknown): value is TurnRecord {
  if (value === null || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return (
    typeof r['base'] === 'string' && typeof r['end'] === 'string' && typeof r['at'] === 'string'
  )
}

export function openTurnLog(vaultRoot: string): TurnLog {
  const store = stateFileStore<TurnRecord[]>(vaultRoot, TURNS_FILE, (raw) => {
    return Array.isArray(raw) ? raw.filter(isRecord) : []
  })

  const list = async (): Promise<TurnRecord[]> => {
    try {
      return retainRecentTurns(await store.read())
    } catch {
      return []
    }
  }

  const append: TurnLog['append'] = async (record, protectedTurns) => {
    await store.update((previous) => {
      const noChange = (r: TurnRecord): boolean =>
        r.base === r.end &&
        r.incoming === undefined &&
        r.sessionId !== undefined &&
        r.sessionId === record.sessionId
      const retained = noChange(record) ? previous.filter((r) => !noChange(r)) : previous
      return retainRecentTurns([record, ...retained], protectedTurns)
    })
  }

  return { list, append }
}
