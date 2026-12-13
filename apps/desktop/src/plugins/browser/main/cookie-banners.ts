import type { WebContents } from 'electron'
import { createFrameContextSessionOwner } from './frame-context-session-owner'

type Registration = { sessionId?: string; identifier: string }
type Context = { uniqueId: string; sessionId?: string }

export function createCookieBanners(contents: WebContents, source: string) {
  const registrations = new Map<string, Registration>()
  const contexts = new Map<string, Context>()
  const sessions = new Set<string>()
  let disposed = false
  let ready: Promise<void> | null = null
  let initialReady: Promise<void>
  const key = (sessionId?: string) => sessionId ?? ''
  const owner = createFrameContextSessionOwner(
    contents,
    (method, params, sessionId) => {
      if (
        method === 'Target.attachedToTarget' &&
        typeof params?.sessionId === 'string' &&
        ['page', 'iframe'].includes(params.targetInfo?.type)
      ) {
        sessions.add(params.sessionId)
      } else if (method === 'Runtime.executionContextCreated') {
        const context = params?.context
        if (context?.name === 'holi-cookie-banners' && typeof context.uniqueId === 'string')
          contexts.set(`${key(sessionId)}:${context.id}`, { uniqueId: context.uniqueId, sessionId })
      } else if (method === 'Runtime.executionContextDestroyed') {
        contexts.delete(`${key(sessionId)}:${params?.executionContextId}`)
      } else if (method === 'Runtime.executionContextsCleared') {
        for (const [id, context] of contexts)
          if (context.sessionId === sessionId) contexts.delete(id)
      } else if (method === 'Target.detachedFromTarget') {
        sessions.delete(params?.sessionId)
        registrations.delete(key(params?.sessionId))
        for (const [id, context] of contexts)
          if (context.sessionId === params?.sessionId) contexts.delete(id)
      }
      if (method === 'Target.attachedToTarget') void ensureReady().catch(() => {})
    },
    () => {
      registrations.clear()
      contexts.clear()
      sessions.clear()
    },
    false,
  )

  const register = async (sessionId?: string) => {
    const id = key(sessionId)
    if (disposed || registrations.has(id)) return
    const result = (await owner.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source, worldName: 'holi-cookie-banners', runImmediately: true },
      sessionId,
    )) as { identifier: string }
    if (disposed) {
      void owner
        .send(
          'Page.removeScriptToEvaluateOnNewDocument',
          { identifier: result.identifier },
          sessionId,
        )
        .catch(() => {})
      return
    }
    registrations.set(id, { sessionId, identifier: result.identifier })
  }

  const ensureReady = () => {
    if (disposed) return Promise.resolve()
    if (ready) return ready
    ready = (async () => {
      await owner.ensureReady()
      while (!disposed) {
        const targets = new Set<string | undefined>([undefined, ...sessions])
        const missing = [...targets].filter((sessionId) => !registrations.has(key(sessionId)))
        if (!missing.length) break
        await Promise.all(missing.map((sessionId) => register(sessionId)))
      }
    })().finally(() => {
      ready = null
    })
    return ready
  }

  const dispose = async () => {
    if (disposed) return
    disposed = true
    const cleanup = async () => {
      await initialReady.catch(() => {})
      for (const registration of registrations.values()) {
        await owner
          .send(
            'Page.removeScriptToEvaluateOnNewDocument',
            { identifier: registration.identifier },
            registration.sessionId,
            false,
          )
          .catch(() => {})
      }
      for (const context of contexts.values()) {
        await owner
          .send(
            'Runtime.evaluate',
            {
              expression: 'globalThis.__holiCookieBanners?.dispose()',
              contextId: undefined,
              uniqueContextId: context.uniqueId,
              returnByValue: true,
            },
            context.sessionId,
            false,
          )
          .catch(() => {})
      }
    }
    await Promise.race([cleanup(), new Promise<void>((resolve) => setTimeout(resolve, 750))])
    registrations.clear()
    contexts.clear()
    owner.dispose()
  }

  initialReady = ensureReady()
  void initialReady.catch(() => {})
  return Object.freeze({ ready: initialReady, dispose })
}
