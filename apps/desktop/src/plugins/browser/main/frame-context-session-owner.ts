import type { WebContents } from 'electron'
import { createFrameContextCancellation } from './frame-context-cancellation'
import { createFrameContextSessionBackend } from './frame-context-session-backend'

type ProtocolEvent = (method: string, params: any, sessionId?: string) => void
type ContextDescriptor = {
  context: { id: number; uniqueId?: string; auxData?: { frameId?: string } }
}
type Entry = {
  backend: ReturnType<typeof createFrameContextSessionBackend>
  subscribers: Set<Subscriber>
  sessions: Map<string, { method: string; params: any; sessionId?: string }>
  contexts: Map<string, { method: string; params: any; sessionId?: string }>
  pausedSessions: Set<string>
}
type Subscriber = {
  onProtocolEvent: ProtocolEvent
  onInvalidate: () => void
  cancellation: ReturnType<typeof createFrameContextCancellation>
  disposed: boolean
  epoch: number
  observed: Set<string>
  claimsPauses: boolean
}

const entries = new WeakMap<WebContents, Entry>()

export function createFrameContextSessionOwner(
  contents: WebContents,
  onProtocolEvent: ProtocolEvent,
  onInvalidate: () => void,
  claimsPauses = true,
) {
  let entry = entries.get(contents)
  if (!entry) {
    const created: Entry = {
      backend: undefined as never,
      subscribers: new Set(),
      sessions: new Map(),
      contexts: new Map(),
      pausedSessions: new Set(),
    }
    created.backend = createFrameContextSessionBackend(
      contents,
      (method, params, sessionId) => {
        if (method === 'Target.attachedToTarget' && typeof params?.sessionId === 'string') {
          created.sessions.set(params.sessionId, { method, params, sessionId })
        } else if (method === 'Target.detachedFromTarget') {
          created.pausedSessions.delete(params?.sessionId ?? '')
          created.sessions.delete(params?.sessionId)
          for (const [key, event] of created.contexts)
            if (event.sessionId === params?.sessionId) created.contexts.delete(key)
        } else if (method === 'Runtime.executionContextCreated') {
          const context = (params as ContextDescriptor | undefined)?.context
          if (context && typeof context.id === 'number')
            created.contexts.set(`${sessionId ?? ''}:${context.id}`, { method, params, sessionId })
        } else if (method === 'Runtime.executionContextDestroyed') {
          created.contexts.delete(`${sessionId ?? ''}:${params?.executionContextId}`)
        } else if (method === 'Runtime.executionContextsCleared') {
          for (const [key, event] of created.contexts)
            if (event.sessionId === sessionId) created.contexts.delete(key)
        } else if (method === 'Debugger.paused') {
          created.pausedSessions.add(sessionId ?? '')
        } else if (method === 'Debugger.resumed') {
          created.pausedSessions.delete(sessionId ?? '')
        } else if (method === 'Page.frameDetached') {
          for (const [key, event] of created.contexts) {
            const descriptor = (event.params as ContextDescriptor | undefined)?.context
            if (event.sessionId === sessionId && descriptor?.auxData?.frameId === params?.frameId)
              created.contexts.delete(key)
          }
        }
        for (const subscriber of created.subscribers) {
          if (subscriber.disposed) continue
          subscriber.epoch = created.backend.epoch
          if (method === 'Target.attachedToTarget')
            subscriber.observed.add(`session:${params?.sessionId}`)
          else if (method === 'Target.detachedFromTarget')
            subscriber.observed.delete(`session:${params?.sessionId}`)
          else if (method === 'Runtime.executionContextCreated')
            subscriber.observed.add(`context:${sessionId ?? ''}:${params?.context?.id}`)
          else if (method === 'Runtime.executionContextDestroyed')
            subscriber.observed.delete(`context:${sessionId ?? ''}:${params?.executionContextId}`)
          else if (method === 'Runtime.executionContextsCleared')
            for (const key of subscriber.observed)
              if (key.startsWith(`context:${sessionId ?? ''}:`)) subscriber.observed.delete(key)
          subscriber.onProtocolEvent(method, params, sessionId)
        }
        if (method === 'Debugger.paused') resumeUnclaimedPauses()
      },
      (reason) => {
        created.sessions.clear()
        created.contexts.clear()
        created.pausedSessions.clear()
        for (const subscriber of created.subscribers) {
          if (subscriber.disposed) continue
          subscriber.epoch = created.backend.epoch
          subscriber.cancellation.cancel(
            reason ?? new Error('frame addressing is no longer available'),
          )
          subscriber.onInvalidate()
        }
      },
    )
    entry = created
    entries.set(contents, entry)
  }
  const shared = entry
  const resumeUnclaimedPauses = () => {
    if (
      [...shared.subscribers].some((subscriber) => !subscriber.disposed && subscriber.claimsPauses)
    )
      return
    for (const sessionId of shared.pausedSessions) {
      shared.pausedSessions.delete(sessionId)
      void shared.backend.send('Debugger.resume', {}, sessionId || undefined, false).catch(() => {})
    }
  }
  const subscriber: Subscriber = {
    onProtocolEvent,
    onInvalidate,
    cancellation: createFrameContextCancellation(),
    disposed: false,
    epoch: shared.backend.epoch,
    observed: new Set(),
    claimsPauses,
  }
  shared.subscribers.add(subscriber)
  const assertActive = () => {
    if (subscriber.disposed) throw new Error('frame addressing lease is no longer available')
  }
  const assertLease = () => {
    assertActive()
    shared.backend.assertAvailable()
  }
  const run = <T>(operation: PromiseLike<T>) => {
    if (subscriber.disposed) return subscriber.cancellation.run(operation)
    return subscriber.cancellation.run(operation)
  }
  const ensureReady = async () => {
    assertActive()
    await run(shared.backend.ensureReady())
    assertLease()
    for (const [id, event] of shared.sessions) {
      if (subscriber.disposed || subscriber.observed.has(`session:${id}`)) continue
      subscriber.observed.add(`session:${id}`)
      subscriber.onProtocolEvent(event.method, event.params, event.sessionId)
    }
    for (const [id, event] of shared.contexts) {
      if (subscriber.disposed || subscriber.observed.has(`context:${id}`)) continue
      subscriber.observed.add(`context:${id}`)
      subscriber.onProtocolEvent(event.method, event.params, event.sessionId)
    }
  }
  const send = async (...args: Parameters<typeof shared.backend.send>) => {
    assertLease()
    const [method, params, sessionId, failOnCommandError = true] = args
    const sessionDescriptor = sessionId ? shared.sessions.get(sessionId) : undefined
    const operation = shared.backend
      .send(method, params, sessionId, false)
      .catch((error: unknown) => {
        if (
          failOnCommandError &&
          !subscriber.disposed &&
          (!sessionId ||
            (sessionDescriptor !== undefined &&
              shared.sessions.get(sessionId) === sessionDescriptor))
        )
          dispose(error instanceof Error ? error : new Error(String(error)))
        throw error
      })
    return run(operation)
  }
  const sendInput = async (...args: Parameters<typeof shared.backend.sendInput>) => {
    assertLease()
    return run(shared.backend.sendInput(...args))
  }
  const dispose = (reason: string | Error = 'frame addressing lease is no longer available') => {
    if (subscriber.disposed) return
    subscriber.disposed = true
    subscriber.cancellation.cancel(reason instanceof Error ? reason : new Error(reason))
    shared.subscribers.delete(subscriber)
    subscriber.onInvalidate()
    if (shared.subscribers.size === 0) {
      shared.backend.dispose()
      entries.delete(contents)
    } else if (subscriber.claimsPauses) {
      resumeUnclaimedPauses()
    }
  }
  return Object.freeze({
    ensureReady,
    assertAvailable: assertLease,
    send,
    sendInput,
    fail: (reason: string | Error) => dispose(reason || 'frame addressing is no longer available'),
    dispose: () => dispose(),
    get epoch() {
      return Math.max(subscriber.epoch, shared.backend.epoch)
    },
    get owned() {
      return !subscriber.disposed && shared.backend.owned
    },
    get terminal() {
      return subscriber.disposed || shared.backend.terminal
    },
    run,
    get pendingCount() {
      return subscriber.cancellation.pendingCount
    },
  })
}
