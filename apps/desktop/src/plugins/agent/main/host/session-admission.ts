import type { AgentSessions } from './sessions'

export interface OwnedOperationTracker {
  admit<T>(operation: () => Promise<T>): Promise<T>
  readonly pending: ReadonlySet<Promise<unknown>>
}

export function createOwnedOperationTracker(canAdmit: () => boolean): OwnedOperationTracker {
  const operations = new Set<Promise<unknown>>()
  return {
    admit<T>(operation: () => Promise<T>): Promise<T> {
      if (!canAdmit()) return Promise.reject(new Error('Agent session activation is stopping.'))
      const work = operation()
      operations.add(work)
      void work.then(
        () => operations.delete(work),
        () => operations.delete(work),
      )
      return work
    },
    get pending() {
      return operations
    },
  }
}

export function admitAgentSessions(
  api: AgentSessions,
  tracker: OwnedOperationTracker,
  isRevoked: () => boolean,
): AgentSessions {
  const asyncCall = <T>(call: () => Promise<T>): Promise<T> => tracker.admit(call)

  return {
    ensure: (vault) => asyncCall(() => api.ensure(vault)),
    sessions: () => (isRevoked() ? [] : api.sessions()),
    listed: () => !isRevoked() && api.listed(),
    past: () => (isRevoked() ? [] : api.past()),
    refresh: () => asyncCall(() => api.refresh()),
    open: (args, lease) => asyncCall(() => api.open(args, lease)),
    start: (args, lease) => asyncCall(() => api.start(args, lease)),
    launch: (args) => asyncCall(() => api.launch(args)),
    watched: (id) => !isRevoked() && api.watched(id),
    onTurnEnd: (listener) => api.onTurnEnd(listener),
    onSessions: (listener) => api.onSessions(listener),
    send: (args, lease) => asyncCall(() => api.send(args, lease)),
    stop: (id) => asyncCall(() => api.stop(id)),
    goneRuns: (ids) => asyncCall(() => api.goneRuns(ids)),
    runStatus: (id) => asyncCall(() => api.runStatus(id)),
    stopRuns: (ids) => asyncCall(() => api.stopRuns(ids)),
    respawn: (id, lease) => asyncCall(() => api.respawn(id, lease)),
    duplicate: (id, geometry, lease) => asyncCall(() => api.duplicate(id, geometry, lease)),
    noteTurn: (remote, jobId, active, pending, pid) =>
      asyncCall(() => api.noteTurn(remote, jobId, active, pending, pid)),
    noteAsked: (remote, jobId) => {
      if (!isRevoked()) api.noteAsked(remote, jobId)
    },
    noteStatus: (remote, jobId, status) => {
      if (!isRevoked()) api.noteStatus(remote, jobId, status)
    },
    noteChannel: (remote, jobId, channel) => {
      if (!isRevoked()) api.noteChannel(remote, jobId, channel)
    },
    message: (id, text) => asyncCall(() => api.message(id, text)),
    setFocus: (focus) => {
      if (!isRevoked()) api.setFocus(focus)
    },
    bracket: (id, edge) => api.bracket(id, edge),
    leave: (opts) => api.leave(opts),
  }
}
