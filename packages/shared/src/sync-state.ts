export type SyncState =
  | { kind: 'up-to-date' }
  | { kind: 'unsynced'; ahead: number; behind: number }
  | { kind: 'pulling' }
  | { kind: 'offline'; count: number }
  | { kind: 'no-access' }
  | { kind: 'markers'; oid: string; paths: string[] }
  | { kind: 'conflict'; paths: string[] }
  | { kind: 'reconciling'; paths: string[]; halfway?: boolean }
  | {
      kind: 'paused'
      reason: string
      manual?: boolean
      commitFailing?: boolean
    }

export function syncBlocked(state: SyncState): boolean {
  switch (state.kind) {
    case 'conflict':
    case 'reconciling':
    case 'markers':
    case 'pulling':
      return true
    case 'paused':
      return state.commitFailing !== true
    default:
      return false
  }
}

export interface SyncLabel {
  text: string
  tone: 'quiet' | 'busy' | 'warn'
}

export function syncLabel(state: SyncState): SyncLabel {
  switch (state.kind) {
    case 'up-to-date':
      return { text: 'up to date', tone: 'quiet' }
    case 'unsynced':
      return {
        text: [
          state.ahead > 0 ? `${state.ahead} ahead` : null,
          state.behind > 0 ? `${state.behind} behind` : null,
        ]
          .filter((part) => part !== null)
          .join(', '),
        tone: 'quiet',
      }
    case 'pulling':
      return { text: 'pulling', tone: 'busy' }
    case 'offline':
      return {
        text: state.count > 0 ? `offline — ${state.count} waiting` : 'offline',
        tone: 'warn',
      }
    case 'no-access':
      return { text: 'no write access', tone: 'warn' }
    case 'markers':
      return { text: 'conflict markers', tone: 'warn' }
    case 'conflict':
      return {
        text: `${state.paths.length} file${state.paths.length === 1 ? '' : 's'} conflict`,
        tone: 'warn',
      }
    case 'reconciling':
      return { text: state.halfway ? 'merge stopped halfway' : 'reconciling', tone: 'warn' }
    case 'paused':
      if (state.manual) return { text: 'sync paused', tone: 'quiet' }
      return { text: state.reason, tone: 'warn' }
  }
}
