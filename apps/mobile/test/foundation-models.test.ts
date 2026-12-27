import { afterEach, expect, it, vi } from 'vitest'
import {
  createFoundationModelsNoteSession,
  createFoundationModelsTextSession,
  foundationModelsAvailability,
  startFoundationModelsText,
  type FoundationModelsEvent,
  type FoundationModelsTextRequest,
} from '../app/foundation-models.ios'

function nativeHost() {
  const requests: {
    requestId: string
    prompt: string
    cancelled: boolean
    send: (event: unknown) => void
    raw: (value: unknown) => void
  }[] = []
  vi.stubGlobal('HoliFoundationModels', {
    availabilityReason: () => 'available',
    startTextPromptCallback(prompt: string, callback: (value: unknown) => void) {
      const requestId = `request-${requests.length}`
      const raw = (value: unknown) => {
        queueMicrotask(() => callback(value))
      }
      const request = {
        requestId,
        prompt,
        cancelled: false,
        raw,
        send: (event: unknown) => raw(JSON.stringify({ requestId, ...Object(event) })),
      }
      requests.push(request)
      return {
        requestId,
        cancel() {
          request.cancelled = true
          request.send({ kind: 'cancelled' })
        },
      }
    },
  })
  return requests
}
afterEach(() => vi.unstubAllGlobals())
const drain = async () => {
  await new Promise<void>((resolve) => queueMicrotask(resolve))
}

it('delivers revised cumulative snapshots and a final response with concurrent request isolation', async () => {
  const native = nativeHost()
  const first: FoundationModelsEvent[] = []
  const second: FoundationModelsEvent[] = []
  const a = startFoundationModelsText('first', (event) => first.push(event))
  const b = startFoundationModelsText('second', (event) => second.push(event))
  expect(a.requestId).not.toBe(b.requestId)
  native[0].send({ kind: 'snapshot', text: 'a draft' })
  native[1].send({ kind: 'error', code: 'unavailable', reason: 'model-not-ready' })
  native[0].send({ kind: 'snapshot', text: 'revised' })
  native[0].send({ kind: 'complete', text: 'final' })
  native[0].send({ kind: 'snapshot', text: 'late' })
  native[0].send({ kind: 'complete', text: 'duplicate' })
  native[1].send({ kind: 'error', code: 'generation-failed' })
  expect(first).toEqual([])
  await drain()
  expect(first).toEqual([
    { requestId: a.requestId, kind: 'snapshot', text: 'a draft' },
    { requestId: a.requestId, kind: 'snapshot', text: 'revised' },
    { requestId: a.requestId, kind: 'complete', text: 'final' },
  ])
  expect(second).toEqual([
    { requestId: b.requestId, kind: 'error', code: 'unavailable', reason: 'model-not-ready' },
  ])
  a.cancel()
  expect(native[0].cancelled).toBe(false)
})

it('passes blank prompts to native rejection and fences queued progress on repeated cancellation', async () => {
  const native = nativeHost()
  const blank: FoundationModelsEvent[] = []
  startFoundationModelsText(' \n', (event) => blank.push(event))
  expect(native[0].prompt).toBe(' \n')
  native[0].send({ kind: 'error', code: 'blank-prompt' })
  const events: FoundationModelsEvent[] = []
  const request = startFoundationModelsText('explicit prompt', (event) => events.push(event))
  native[1].send({ kind: 'snapshot', text: 'queued' })
  native[1].send({ kind: 'complete', text: 'queued' })
  request.cancel()
  request.cancel()
  await drain()
  expect(blank[0]).toMatchObject({ kind: 'error', code: 'blank-prompt' })
  expect(events).toEqual([{ requestId: request.requestId, kind: 'cancelled' }])
})

it('cancelling one request leaves another request able to complete', async () => {
  const native = nativeHost()
  const events: FoundationModelsEvent[] = []
  const a = startFoundationModelsText('first', (event) => events.push(event))
  const b = startFoundationModelsText('second', (event) => events.push(event))
  a.cancel()
  native[0].send({ kind: 'error', code: 'generation-failed' })
  native[1].send({ kind: 'complete', text: 'independent' })
  await drain()
  expect(events).toEqual([
    { requestId: a.requestId, kind: 'cancelled' },
    { requestId: b.requestId, kind: 'complete', text: 'independent' },
  ])
})

it('turns malformed envelopes and identity mismatches into one integration error and cancels native work', async () => {
  for (const value of [
    'not json',
    null,
    '{}',
    '[]',
    JSON.stringify({ requestId: 'other', kind: 'complete', text: 'wrong' }),
    JSON.stringify({
      requestId: 'request-0',
      kind: 'error',
      code: 'unavailable',
      reason: 'invalid',
    }),
    JSON.stringify({ requestId: 'request-0', kind: 'complete', text: 1 }),
    JSON.stringify({ requestId: 'request-0', kind: 'cancelled', text: 'extra' }),
  ]) {
    const native = nativeHost()
    const events: FoundationModelsEvent[] = []
    const request = startFoundationModelsText('prompt', (event) => events.push(event))
    native[0].raw(value)
    native[0].send({ kind: 'complete', text: 'late' })
    await drain()
    expect(events).toEqual([
      { requestId: request.requestId, kind: 'error', code: 'integration-error' },
    ])
    expect(native[0].cancelled).toBe(true)
  }
})

it('reports missing or broken start integration', () => {
  for (const host of [
    undefined,
    {},
    { startTextPromptCallback: () => null },
    { startTextPromptCallback: () => ({ requestId: 'bad' }) },
    {
      startTextPromptCallback: () => {
        throw new Error('native failure')
      },
    },
    {
      startTextPromptCallback: (_prompt: string, callback: (value: string) => void) => {
        callback('{}')
        return { requestId: 'early', cancel() {} }
      },
    },
  ]) {
    vi.stubGlobal('HoliFoundationModels', host)
    expect(() => startFoundationModelsText('prompt', () => {})).toThrow(
      expect.objectContaining({ code: 'integration-error' }),
    )
  }
})

it('contains consumer exceptions and reports native cancellation failures once', async () => {
  const native = nativeHost()
  startFoundationModelsText('prompt', () => {
    throw new Error('consumer failure')
  })
  native[0].send({ kind: 'snapshot', text: 'draft' })
  await drain()
  expect(native[0].cancelled).toBe(true)
  vi.stubGlobal('HoliFoundationModels', {
    startTextPromptCallback: () => ({
      requestId: 'broken-cancel',
      cancel() {
        throw new Error('native failure')
      },
    }),
  })
  const events: FoundationModelsEvent[] = []
  const request = startFoundationModelsText('prompt', (event) => events.push(event))
  request.cancel()
  request.cancel()
  expect(events).toEqual([
    { requestId: request.requestId, kind: 'error', code: 'integration-error' },
  ])
})

it('preserves availability and rejects invalid availability integration', () => {
  nativeHost()
  expect(foundationModelsAvailability()).toBe('available')
  for (const reason of [
    'device-not-eligible',
    'apple-intelligence-not-enabled',
    'model-not-ready',
    'unknown',
  ]) {
    vi.stubGlobal('HoliFoundationModels', { availabilityReason: () => reason })
    expect(foundationModelsAvailability()).toBe(reason)
  }
  for (const host of [undefined, {}, { availabilityReason: () => 'invalid' }]) {
    vi.stubGlobal('HoliFoundationModels', host)
    expect(() => foundationModelsAvailability()).toThrow()
  }
})

function sessionHost() {
  const requests = nativeHost()
  const host = globalThis as typeof globalThis & {
    HoliFoundationModels: {
      startTextPromptCallback: (
        prompt: string,
        callback: (value: unknown) => void,
      ) => FoundationModelsTextRequest
      createTextSession?: () => unknown
    }
  }
  host.HoliFoundationModels.createTextSession = () => {
    let disposed = false
    let active: { cancelled: boolean; cancel: () => void } | undefined
    return {
      startTextPromptCallback(prompt: string, callback: (value: unknown) => void) {
        const refusal = disposed ? 'session-disposed' : active ? 'session-busy' : undefined
        const state = { cancelled: false, cancel: () => {} }
        if (!refusal) active = state
        const index = requests.length
        const handle = host.HoliFoundationModels.startTextPromptCallback(prompt, (raw) => {
          let kind: unknown
          let code: unknown
          let identity: unknown
          try {
            const event = JSON.parse(String(raw)) as {
              kind?: unknown
              code?: unknown
              requestId?: unknown
            }
            kind = event.kind
            code = event.code
            identity = event.requestId
          } catch {
            callback(raw)
            return
          }
          if (state.cancelled && kind !== 'cancelled') return
          if (
            identity === handle.requestId &&
            ['complete', 'error', 'cancelled'].includes(String(kind)) &&
            active === state
          ) {
            if (code === 'generation-failed') disposed = true
            active = undefined
          }
          callback(raw)
        })
        state.cancel = () => {
          if (active === state) disposed = true
          state.cancelled = true
          handle.cancel()
        }
        if (refusal) requests[index].send({ kind: 'error', code: refusal })
        return { requestId: handle.requestId, cancel: state.cancel }
      },
      dispose() {
        if (disposed) return
        disposed = true
        active?.cancel()
      },
    }
  }
  return { requests }
}

it('routes serialized native note-tool requests to the authorized callback and fences late results', async () => {
  let callback: ((raw: string) => void) | undefined
  const responses: string[] = []
  vi.stubGlobal('HoliFoundationModels', {
    createNoteSession: () => ({
      startNotePromptCallback(_prompt: string, receive: (raw: string) => void) {
        callback = receive
        return {
          requestId: 'native-note-request',
          cancel() {},
          respondToolResult(_toolId: string, result: string) {
            responses.push(result)
          },
        }
      },
      dispose() {},
    }),
  })
  const session = createFoundationModelsNoteSession()
  const events: unknown[] = []
  let resolveTool: ((value: string) => void) | undefined
  const request = session.start(
    'summarise',
    () =>
      new Promise((resolve) => {
        resolveTool = resolve
      }),
    (event) => events.push(event),
  )
  callback?.(
    JSON.stringify({
      requestId: 'native-note-request',
      kind: 'tool',
      toolId: 'tool-1',
      input: JSON.stringify({ kind: 'search', query: 'heading' }),
    }),
  )
  request.cancel()
  resolveTool?.('late result')
  await drain()
  expect(responses).toEqual([])
  expect(events).toEqual([])
})

it('supports sequential starts from the completion callback and isolates session and one-shot handles', async () => {
  const { requests } = sessionHost()
  const a = createFoundationModelsTextSession()
  const b = createFoundationModelsTextSession()
  const events: FoundationModelsEvent[] = []
  a.start('first', (event) => {
    events.push(event)
    if (event.kind === 'complete') a.start('follow-up', (next) => events.push(next))
  })
  b.start('independent', (event) => events.push(event))
  startFoundationModelsText('one-shot', (event) => events.push(event))
  requests[0].send({ kind: 'complete', text: 'first response' })
  requests[1].send({ kind: 'complete', text: 'isolated response' })
  requests[2].send({ kind: 'complete', text: 'one-shot response' })
  await drain()
  expect(requests.map((request) => request.prompt)).toEqual([
    'first',
    'independent',
    'one-shot',
    'follow-up',
  ])
  requests[3].send({ kind: 'snapshot', text: 'revised' })
  requests[3].send({ kind: 'complete', text: 'follow-up response' })
  await drain()
  expect(events.filter((event) => event.kind === 'complete').map((event) => event.text)).toEqual([
    'first response',
    'isolated response',
    'one-shot response',
    'follow-up response',
  ])
})

it('leaves busy/disposed admission and repeated disposal to native without throwing on later starts', async () => {
  const { requests } = sessionHost()
  const session = createFoundationModelsTextSession()
  const events: FoundationModelsEvent[] = []
  session.start('active', (event) => events.push(event))
  const overlap = session.start('overlap', (event) => events.push(event))
  await drain()
  overlap.cancel()
  expect(requests[0].cancelled).toBe(false)
  requests[0].send({ kind: 'complete', text: 'active survives' })
  await drain()
  session.dispose()
  session.dispose()
  const later = session.start('later', (event) => events.push(event))
  expect(events).toHaveLength(2)
  await drain()
  expect(events).toEqual([
    { requestId: overlap.requestId, kind: 'error', code: 'session-busy' },
    { requestId: requests[0].requestId, kind: 'complete', text: 'active survives' },
    { requestId: later.requestId, kind: 'error', code: 'session-disposed' },
  ])
})

it('uses the same checked envelopes and terminal arbitration for session requests', async () => {
  for (const raw of [
    'not json',
    '{}',
    JSON.stringify({ requestId: 'other', kind: 'complete', text: 'wrong' }),
  ]) {
    const { requests } = sessionHost()
    const session = createFoundationModelsTextSession()
    const events: FoundationModelsEvent[] = []
    const request = session.start('prompt', (event) => events.push(event))
    requests[0].raw(raw)
    requests[0].send({ kind: 'complete', text: 'late' })
    await drain()
    expect(events).toEqual([
      { requestId: request.requestId, kind: 'error', code: 'integration-error' },
    ])
    expect(requests[0].cancelled).toBe(true)
    const next = session.start('next', (event) => events.push(event))
    await drain()
    expect(events.at(-1)).toEqual({
      requestId: next.requestId,
      kind: 'error',
      code: 'session-disposed',
    })
  }
})

it('fences cancelled and completed session callbacks and contains throwing listeners', async () => {
  const { requests } = sessionHost()
  const session = createFoundationModelsTextSession()
  const completedSession = createFoundationModelsTextSession()
  const events: FoundationModelsEvent[] = []
  const request = session.start('cancel', (event) => events.push(event))
  requests[0].send({ kind: 'snapshot', text: 'queued' })
  requests[0].send({ kind: 'complete', text: 'queued' })
  request.cancel()
  request.cancel()
  await drain()
  expect(events).toEqual([{ requestId: request.requestId, kind: 'cancelled' }])
  completedSession.start('complete', (event) => events.push(event))
  requests[1].send({ kind: 'complete', text: 'done' })
  requests[1].raw('malformed late callback')
  requests[1].send({ kind: 'complete', text: 'duplicate' })
  await drain()
  expect(events).toHaveLength(2)
  expect(requests[1].cancelled).toBe(false)
  completedSession.start('throw', () => {
    throw new Error('listener failure')
  })
  requests[2].send({ kind: 'snapshot', text: 'draft' })
  await drain()
  expect(requests[2].cancelled).toBe(true)
})

it('reports stable integration errors for invalid session and request handles', () => {
  for (const value of [null, {}, { startTextPromptCallback() {} }, { dispose() {} }]) {
    vi.stubGlobal('HoliFoundationModels', { createTextSession: () => value })
    expect(() => createFoundationModelsTextSession()).toThrow(
      expect.objectContaining({ code: 'integration-error' }),
    )
  }
  for (const result of [
    null,
    {},
    { requestId: '', cancel() {} },
    { requestId: 'missing-cancel' },
  ]) {
    vi.stubGlobal('HoliFoundationModels', {
      createTextSession: () => ({ startTextPromptCallback: () => result, dispose() {} }),
    })
    const session = createFoundationModelsTextSession()
    expect(() => session.start('prompt', () => {})).toThrow(
      expect.objectContaining({ code: 'integration-error' }),
    )
  }
  vi.stubGlobal('HoliFoundationModels', {
    createTextSession: () => ({
      startTextPromptCallback(_prompt: string, callback: (value: string) => void) {
        callback('{}')
        return { requestId: 'early', cancel() {} }
      },
      dispose() {
        throw new Error('native failure')
      },
    }),
  })
  const session = createFoundationModelsTextSession()
  expect(() => session.start('prompt', () => {})).toThrow(
    expect.objectContaining({ code: 'integration-error' }),
  )
  expect(() => session.dispose()).toThrow(expect.objectContaining({ code: 'integration-error' }))
})
