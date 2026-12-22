import type { SessionSummary, SessionView } from './scheduler'

export interface LiveSessions {
  current(): SessionView | null
  refresh(): Promise<void>
  hear(sessions: SessionSummary[]): void
}

export function createLiveSessions(deps: { read(): Promise<unknown> }): LiveSessions {
  let list: SessionSummary[] | null = null
  let claudeListed = false
  let reading: Promise<void> | null = null

  async function read(): Promise<void> {
    const answer = (await deps.read().catch(() => null)) as {
      sessions?: unknown
      backgroundListed?: unknown
    } | null
    if (answer === null || typeof answer !== 'object' || !Array.isArray(answer.sessions)) return
    list ??= answer.sessions as SessionSummary[]
    if (answer.backgroundListed === true) claudeListed = true
  }

  return {
    current: () => (list === null ? null : { list, claudeListed }),
    refresh() {
      if (reading === null) {
        const work = read().finally(() => {
          if (reading === work) reading = null
        })
        reading = work
      }
      return reading
    },
    hear(sessions) {
      list = sessions
    },
  }
}
