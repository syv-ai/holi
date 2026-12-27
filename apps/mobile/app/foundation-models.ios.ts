export type FoundationModelsAvailability =
  | 'available'
  | 'device-not-eligible'
  | 'apple-intelligence-not-enabled'
  | 'model-not-ready'
  | 'unknown'

export type FoundationModelsEvent =
  | { requestId: string; kind: 'snapshot' | 'complete'; text: string }
  | { requestId: string; kind: 'error'; code: string; reason?: FoundationModelsAvailability }
  | { requestId: string; kind: 'cancelled' }

export interface FoundationModelsTextRequest {
  readonly requestId: string
  cancel(): void
}

import type { NoteAgentSession, NoteTool } from './note-agent'

interface FoundationModelsTextSession {
  start(
    prompt: string,
    onEvent: (event: FoundationModelsEvent) => void,
  ): FoundationModelsTextRequest
  dispose(): void
}

const reasons: FoundationModelsAvailability[] = [
  'available',
  'device-not-eligible',
  'apple-intelligence-not-enabled',
  'model-not-ready',
  'unknown',
]

function isReason(value: unknown): value is FoundationModelsAvailability {
  return typeof value === 'string' && reasons.includes(value as FoundationModelsAvailability)
}

function nativeHost(): Record<string, unknown> {
  try {
    const native: unknown = (globalThis as typeof globalThis & { HoliFoundationModels?: unknown })
      .HoliFoundationModels
    if (!native || (typeof native !== 'object' && typeof native !== 'function'))
      throw integrationError()
    return native as Record<string, unknown>
  } catch {
    throw integrationError()
  }
}

function integrationError(): Error {
  return Object.assign(new Error('Foundation Models integration error'), {
    code: 'integration-error',
  })
}

export function foundationModelsAvailability(): FoundationModelsAvailability {
  try {
    const native = nativeHost()
    if (typeof native.availabilityReason !== 'function') throw integrationError()
    const reason: unknown = native.availabilityReason()
    if (!isReason(reason)) throw integrationError()
    return reason
  } catch {
    throw integrationError()
  }
}

function parseEvent(raw: unknown, requestId: string): FoundationModelsEvent {
  if (typeof raw !== 'string') throw integrationError()
  const event: unknown = JSON.parse(raw)
  if (!event || typeof event !== 'object' || Array.isArray(event)) throw integrationError()
  const value = event as Record<string, unknown>
  if (value.requestId !== requestId) throw integrationError()
  let fields: string[]
  if ((value.kind === 'snapshot' || value.kind === 'complete') && typeof value.text === 'string')
    fields = ['requestId', 'kind', 'text']
  else if (
    value.kind === 'error' &&
    typeof value.code === 'string' &&
    value.code.trim() &&
    (value.reason === undefined || isReason(value.reason))
  )
    fields = ['requestId', 'kind', 'code', ...(value.reason === undefined ? [] : ['reason'])]
  else if (value.kind === 'cancelled') fields = ['requestId', 'kind']
  else throw integrationError()
  if (Object.keys(value).some((key) => !fields.includes(key))) throw integrationError()
  return value as FoundationModelsEvent
}

export function createFoundationModelsTextSession(): FoundationModelsTextSession {
  const native = nativeHost()
  let nativeSession: Record<string, unknown>
  try {
    if (typeof native.createTextSession !== 'function') throw integrationError()
    const value: unknown = native.createTextSession()
    if (!value || typeof value !== 'object') throw integrationError()
    nativeSession = value as Record<string, unknown>
    if (
      typeof nativeSession.startTextPromptCallback !== 'function' ||
      typeof nativeSession.dispose !== 'function'
    )
      throw integrationError()
  } catch {
    throw integrationError()
  }
  return {
    start(prompt, onEvent) {
      return startCheckedRequest(nativeSession, prompt, onEvent)
    },
    dispose() {
      try {
        ;(nativeSession.dispose as () => void).call(nativeSession)
      } catch {
        throw integrationError()
      }
    },
  }
}

export function startFoundationModelsText(
  prompt: string,
  onEvent: (event: FoundationModelsEvent) => void,
): FoundationModelsTextRequest {
  return startCheckedRequest(nativeHost(), prompt, onEvent)
}

function startCheckedRequest(
  native: Record<string, unknown>,
  prompt: string,
  onEvent: (event: FoundationModelsEvent) => void,
): FoundationModelsTextRequest {
  if (typeof prompt !== 'string' || typeof onEvent !== 'function') throw integrationError()
  let requestId: string | undefined
  let handle: FoundationModelsTextRequest | undefined
  let listener: typeof onEvent | undefined = onEvent
  let terminal = false
  let cancelling = false
  let earlyCallback = false
  const cancelNative = (request = handle) => {
    try {
      request?.cancel()
    } catch {
      return
    }
  }
  const deliver = (event: FoundationModelsEvent) => {
    const callback = listener
    if (event.kind !== 'snapshot') {
      terminal = true
      listener = undefined
      handle = undefined
    }
    try {
      callback?.(event)
    } catch {
      terminal = true
      listener = undefined
      cancelNative()
      handle = undefined
    }
  }
  const callback = (raw: unknown) => {
    if (terminal) return
    if (!handle || !requestId) {
      earlyCallback = true
      return
    }
    let event: FoundationModelsEvent
    try {
      event = parseEvent(raw, requestId)
    } catch {
      const failedHandle = handle
      terminal = true
      cancelNative(failedHandle)
      deliver({ requestId, kind: 'error', code: 'integration-error' })
      return
    }
    if (cancelling && event.kind !== 'cancelled') return
    deliver(event)
  }
  try {
    if (typeof native.startTextPromptCallback !== 'function') throw integrationError()
    const result: unknown = native.startTextPromptCallback(prompt, callback)
    if (!result || typeof result !== 'object') throw integrationError()
    const candidate = result as Record<string, unknown>
    if (
      typeof candidate.requestId !== 'string' ||
      !candidate.requestId.trim() ||
      typeof candidate.cancel !== 'function'
    ) {
      if (typeof candidate.cancel === 'function') {
        try {
          candidate.cancel()
        } catch {
          throw integrationError()
        }
      }
      throw integrationError()
    }
    requestId = candidate.requestId
    handle = result as FoundationModelsTextRequest
    if (earlyCallback) {
      terminal = true
      cancelNative()
      throw integrationError()
    }
  } catch {
    terminal = true
    listener = undefined
    handle = undefined
    throw integrationError()
  }
  const identity = requestId
  return {
    requestId: identity,
    cancel() {
      if (terminal || cancelling) return
      cancelling = true
      try {
        handle?.cancel()
      } catch {
        deliver({ requestId: identity, kind: 'error', code: 'integration-error' })
      }
    },
  }
}

export function createFoundationModelsNoteSession(): NoteAgentSession {
  const native = nativeHost()
  if (typeof native.createNoteSession !== 'function') throw integrationError()
  const value: unknown = (native.createNoteSession as () => unknown)()
  if (!value || typeof value !== 'object') throw integrationError()
  const session = value as Record<string, unknown>
  if (
    typeof session.startNotePromptCallback !== 'function' ||
    typeof session.dispose !== 'function'
  )
    throw integrationError()
  let disposed = false
  return {
    start(prompt, tool, onEvent) {
      if (
        disposed ||
        typeof prompt !== 'string' ||
        typeof tool !== 'function' ||
        typeof onEvent !== 'function'
      )
        throw integrationError()
      const nativeRequest: { value?: Record<string, unknown> } = {}
      let terminal = false
      const pending = new Set<string>()
      const deliver = (raw: unknown) => {
        if (terminal || typeof raw !== 'string') return
        let event: Record<string, unknown>
        try {
          const parsed: unknown = JSON.parse(raw)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
            throw integrationError()
          event = parsed as Record<string, unknown>
          if (event.requestId !== nativeRequest.value?.requestId) throw integrationError()
          if (event.kind === 'tool') {
            if (typeof event.toolId !== 'string' || typeof event.input !== 'string')
              throw integrationError()
            const toolId = event.toolId
            if (pending.has(toolId)) throw integrationError()
            const input: unknown = JSON.parse(event.input)
            if (!input || typeof input !== 'object' || Array.isArray(input))
              throw integrationError()
            const value = input as Record<string, unknown>
            const request: NoteTool =
              value.kind === 'read'
                ? { kind: 'read' }
                : value.kind === 'search' && typeof value.query === 'string'
                  ? { kind: 'search', query: value.query }
                  : value.kind === 'propose' && typeof value.replacement === 'string'
                    ? { kind: 'propose', replacement: value.replacement }
                    : (() => {
                        throw integrationError()
                      })()
            pending.add(toolId)
            const respond = nativeRequest.value?.respondToolResult as
              ((id: string, result: string) => void) | undefined
            void tool(request).then(
              (result) => {
                if (!terminal && pending.delete(toolId))
                  respond?.call(nativeRequest.value, toolId, JSON.stringify({ ok: true, result }))
              },
              () => {
                if (!terminal && pending.delete(toolId))
                  respond?.call(
                    nativeRequest.value,
                    toolId,
                    JSON.stringify({ ok: false, result: '' }),
                  )
              },
            )
            return
          }
          if (event.kind === 'snapshot' || event.kind === 'complete') {
            if (typeof event.text !== 'string') throw integrationError()
            if (event.kind === 'complete') terminal = true
            onEvent({ kind: event.kind, text: event.text })
            return
          }
          if (event.kind === 'error') {
            if (typeof event.code !== 'string') throw integrationError()
            terminal = true
            onEvent({ kind: 'error' })
            return
          }
          if (event.kind === 'cancelled') {
            terminal = true
            onEvent({ kind: 'cancelled' })
            return
          }
          throw integrationError()
        } catch {
          terminal = true
          if (typeof nativeRequest.value?.cancel === 'function') nativeRequest.value.cancel()
          onEvent({ kind: 'error' })
        }
      }
      const start = session.startNotePromptCallback as (
        prompt: string,
        callback: (event: unknown) => void,
      ) => unknown
      const created: unknown = start.call(session, prompt, deliver)
      if (!created || typeof created !== 'object') throw integrationError()
      const candidate = created as Record<string, unknown>
      if (
        typeof candidate.requestId !== 'string' ||
        typeof candidate.cancel !== 'function' ||
        typeof candidate.respondToolResult !== 'function'
      )
        throw integrationError()
      nativeRequest.value = candidate
      return {
        cancel() {
          if (terminal) return
          terminal = true
          pending.clear()
          ;(candidate.cancel as () => void).call(candidate)
        },
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      ;(session.dispose as () => void).call(session)
    },
  }
}
