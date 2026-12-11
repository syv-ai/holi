import { fillColour } from '@holi/shared'

export interface AgentIndicator {
  dot: string
  state: string
  title: string
}

export function agentIndicator(args: {
  state: 'needs-you' | 'working' | 'idle'
  waitingFor?: string
}): AgentIndicator {
  const { state, waitingFor } = args

  if (state === 'needs-you') {
    return {
      dot: 'bg-amber-600 dark:bg-amber-400',
      state: 'needs you',
      title:
        waitingFor === undefined
          ? 'Claude is waiting for you'
          : `Claude is waiting for you: ${waitingFor}`,
    }
  }

  if (state === 'working') {
    return {
      dot: 'motion-pulse bg-foreground',
      state: 'working…',
      title: 'Claude is working on your turn',
    }
  }

  return {
    dot: 'bg-emerald-600 dark:bg-emerald-400',
    state: 'running',
    title: 'Session running, ready for your next message',
  }
}

export interface FleetSession {
  state: 'needs-you' | 'working' | 'idle'
  waitingFor?: string
}

export function sessionsWorthAsking<T extends FleetSession>(sessions: T[]): T[] {
  return sessions.filter((s) => s.state === 'working' || s.state === 'needs-you')
}

/** @public */
export const contextColour = fillColour
