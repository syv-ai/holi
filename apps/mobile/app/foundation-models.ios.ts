export type FoundationModelsAvailability =
  | 'available'
  | 'device-not-eligible'
  | 'apple-intelligence-not-enabled'
  | 'model-not-ready'
  | 'unknown'

export type FoundationModelsEvent =
  | { requestId: string; kind: 'snapshot'; text: string; mainThread: boolean }
  | { requestId: string; kind: 'complete'; text: string; mainThread: boolean }
  | { requestId: string; kind: 'error'; code: string; reason?: FoundationModelsAvailability; mainThread: boolean }
  | { requestId: string; kind: 'cancelled'; mainThread: boolean }

const reasons: FoundationModelsAvailability[] = [
  'available',
  'device-not-eligible',
  'apple-intelligence-not-enabled',
  'model-not-ready',
  'unknown',
]

export function foundationModelsAvailability(): FoundationModelsAvailability {
  const native = (globalThis as typeof globalThis & { HoliFoundationModels?: any }).HoliFoundationModels
  if (!native || typeof native.availabilityReason !== 'function')
    throw new Error('HoliFoundationModels availability selector is unavailable')
  const reason = native.availabilityReason()
  if (typeof reason !== 'string' || !reasons.includes(reason as FoundationModelsAvailability))
    throw new Error('HoliFoundationModels returned an invalid availability reason')
  return reason as FoundationModelsAvailability
}

export function startFoundationModelsText(prompt: string, callback: (event: FoundationModelsEvent) => void) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Prompt must not be blank')
  const native = (globalThis as typeof globalThis & { HoliFoundationModels?: any }).HoliFoundationModels
  if (!native || typeof native.startTextPromptCallback !== 'function')
    throw new Error('HoliFoundationModels text prompt selector is unavailable')
  const requests = new Map<string, { handle: any; terminal: boolean }>()
  let handle: any
  const onEvent = (raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid Foundation Models event')
    const event = raw as Record<string, unknown>
    if (typeof event.requestId !== 'string' || !event.requestId) throw new Error('Invalid request identity')
    const entry = requests.get(event.requestId)
    if (!entry || entry.terminal) return
    if (event.kind === 'snapshot' && typeof event.text === 'string') {
      callback(event as FoundationModelsEvent)
      return
    }
    if (event.kind === 'complete' && typeof event.text === 'string') entry.terminal = true
    else if (event.kind === 'error' && typeof event.code === 'string') entry.terminal = true
    else if (event.kind === 'cancelled') entry.terminal = true
    else throw new Error('Invalid Foundation Models event envelope')
    callback(event as FoundationModelsEvent)
    entry.handle = null
  }
  handle = native.startTextPromptCallback(prompt, onEvent)
  if (!handle || typeof handle.requestId !== 'string' || typeof handle.cancel !== 'function')
    throw new Error('HoliFoundationModels returned an invalid request handle')
  requests.set(handle.requestId, { handle, terminal: false })
  return { requestId: handle.requestId, cancel: () => handle.cancel() }
}
