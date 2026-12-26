import { CapabilityError, jsonFileStore } from '../../../main/plugin-api'
import type { SpeechService } from '../shared/meeting'

const SYV_BASE = 'https://platform.syv.ai/v1'
const PATH = '/audio/transcriptions'
const MAX_URL = 500
const MAX_MODEL = 120

/** @public */
export const SYV_SERVICE: SpeechService = { url: null, model: null }

export const isSyv = (s: SpeechService): boolean => s.url === null

export function endpointOf(s: SpeechService): string {
  const base = (s.url ?? SYV_BASE).replace(/\/+$/, '')
  return base.endsWith(PATH) ? base : `${base}${PATH}`
}

export const SYV_MODELS_URL = `${SYV_BASE}/models`

export function serviceParam(raw: Record<string, unknown>): SpeechService {
  const url = raw['url'] ?? null
  if (url === null || url === '') return SYV_SERVICE
  if (typeof url !== 'string') bad('url must be an address')
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    bad('that is not an address, e.g. https://api.example.com/v1')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    bad('the address must be https, or http on this machine')
  }
  if (parsed.username !== '' || parsed.password !== '') bad('put the key in the key field')
  const model = typeof raw['model'] === 'string' ? raw['model'].trim() : ''
  if (model === '') bad('name the model the service should use')
  if (model.length > MAX_MODEL || /\s/.test(model)) bad('a model is one word, e.g. whisper-1')
  const address = parsed.href.replace(/\/+$/, '')
  if (address.length > MAX_URL) bad('the address is too long')
  return { url: address, model }
}

export interface SpeechServices {
  read(): Promise<SpeechService | null>
  choose(service: SpeechService): Promise<void>
}

export function createSpeechServices(path: string): SpeechServices {
  const file = jsonFileStore(path, parseServiceFile, { guard: false })
  return {
    read: () => file.read().catch(() => null),
    choose: (service) => file.replace(service),
  }
}

function parseServiceFile(raw: unknown, text: string | null): SpeechService | null {
  if (text === null) return SYV_SERVICE
  if (typeof raw !== 'object' || raw === null) return null
  const { url, model, version } = raw as Record<string, unknown>
  if (typeof version === 'number' && version > 1) return null
  if (url === null) return (model ?? null) === null ? SYV_SERVICE : null
  if (typeof url !== 'string' || url === '') return null
  try {
    return serviceParam({ url, model })
  } catch {
    return null
  }
}

function bad(message: string): never {
  throw new CapabilityError('BAD_REQUEST', message)
}
