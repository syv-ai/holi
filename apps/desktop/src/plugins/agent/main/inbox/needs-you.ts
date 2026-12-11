import type { SessionSummary } from '../claude/listing'
import type { AgentSessions } from '../host/sessions'
import { enteredNeedsYou, type InboxNotice } from './rules'

export interface NeedsYouDeps {
  sessions: Pick<AgentSessions, 'onSessions' | 'watched'>
  focused(): boolean
  told(): Promise<Iterable<string>>
  raise(notice: InboxNotice): Promise<unknown>
  log?: (msg: string) => void
}

const needsYouNotice = (s: SessionSummary): InboxNotice => ({
  title: `${s.name} needs you`,
  line:
    s.waitingFor === undefined
      ? 'Claude is waiting for you.'
      : `Claude is waiting: ${s.waitingFor}.`,
  session: s.id,
})

export function watchNeedsYou(deps: NeedsYouDeps): () => Promise<void> {
  let closed = false
  const failures: unknown[] = []
  let waiting: Promise<Set<string>> = deps.told().then(
    (ids) => new Set(ids),
    (err: unknown) => {
      failures.push(err)
      deps.log?.(`needs-you could not read the inbox: ${String(err)}`)
      return new Set<string>()
    },
  )
  const unsubscribe = deps.sessions.onSessions((sessions) => {
    if (closed) return
    waiting = waiting.then(async (before) => {
      if (closed) return before
      const step = enteredNeedsYou(before, sessions)
      for (const s of step.entered) {
        if (closed) return before
        if (deps.sessions.watched(s.id) && deps.focused()) continue
        try {
          await deps.raise(needsYouNotice(s))
        } catch (err) {
          failures.push(err)
          deps.log?.(`needs-you notice failed: ${String(err)}`)
        }
      }
      return step.waiting
    })
  })
  let stopped: Promise<void> | undefined
  return () => {
    closed = true
    unsubscribe()
    stopped ??= waiting.then(() => {
      if (failures.length > 0)
        throw new AggregateError(failures, 'Could not finish needs-you notifications.')
    })
    return stopped
  }
}
