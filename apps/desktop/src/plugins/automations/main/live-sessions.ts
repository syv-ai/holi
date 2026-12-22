import type { SessionSummary } from './scheduler'

const READ_ATTEMPTS = 3

export interface LiveSessions {
  current(): SessionSummary[] | null
  refresh(): Promise<void>
  hear(sessions: SessionSummary[]): void
}

export function createLiveSessions(deps: {
  read(): Promise<unknown>
  stopped(): boolean
}): LiveSessions {
  let live: SessionSummary[] | null = null
  let heard = 0
  let reading: Promise<void> | null = null

  async function read(): Promise<void> {
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      const before = heard
      let list: unknown
      try {
        list = await deps.read()
      } catch {
        return
      }
      if (deps.stopped()) return
      if (heard !== before) continue
      if (Array.isArray(list)) live = list as SessionSummary[]
      return
    }
  }

  const refresh = (): Promise<void> =>
    (reading ??= read().finally(() => {
      reading = null
    }))

  return {
    current: () => live,
    refresh,
    hear(sessions) {
      heard++
      if (live === null) void refresh()
      else live = sessions
    },
  }
}
