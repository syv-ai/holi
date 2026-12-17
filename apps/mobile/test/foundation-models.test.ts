import { afterEach, expect, it, vi } from 'vitest'
import {
  foundationModelsAvailability,
  startFoundationModelsText,
  type FoundationModelsEvent,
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
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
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
