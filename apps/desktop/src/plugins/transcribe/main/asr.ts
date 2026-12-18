import type { SpeechService } from '../shared/meeting'
import { endpointOf, isSyv, SYV_MODELS_URL } from './speech-service'
import type { AsrSegment } from './stitcher'
import { encodeWav } from './wav'

const TIMEOUT_MS = 60_000
const CHECK_TIMEOUT_MS = 15_000

export interface AsrRequest {
  service: SpeechService
  wav: Uint8Array
  apiKey: string | null
  model: string
  language: 'da' | 'en' | 'auto'
  diarize: boolean
  vocab: readonly string[]
  duration: number
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

class AsrError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'AsrError'
  }
}

export const keyRefused = (err: unknown): boolean =>
  err instanceof AsrError && (err.status === 401 || err.status === 403)

function asrForm(req: AsrRequest): FormData {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(req.wav)], { type: 'audio/wav' }), 'chunk.wav')
  form.append('model', req.model)
  if (req.language !== 'auto') form.append('language', req.language)
  form.append('response_format', 'verbose_json')
  form.append('temperature', '0')
  if (isSyv(req.service)) {
    form.append('diarize', req.diarize ? 'on' : 'off')
    if (req.vocab.length > 0) form.append('vocab', req.vocab.join(', '))
  } else if (req.vocab.length > 0) {
    form.append('prompt', req.vocab.join(', '))
  }
  return form
}

const auth = (key: string | null): Record<string, string> =>
  key === null || key === '' ? {} : { Authorization: `Bearer ${key}` }

export async function transcribe(fetchImpl: Fetch, req: AsrRequest): Promise<AsrSegment[]> {
  const res = await fetchImpl(endpointOf(req.service), {
    method: 'POST',
    headers: auth(req.apiKey),
    body: asrForm(req),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200)
    throw new AsrError(
      `transcription failed: ${res.status} ${res.statusText} ${body}`.trim(),
      res.status,
    )
  }
  const data = (await res.json()) as { segments?: unknown; text?: unknown }
  const raw = Array.isArray(data.segments) ? (data.segments as Record<string, unknown>[]) : []
  const segments = raw.flatMap((s): AsrSegment[] =>
    typeof s.text === 'string'
      ? [
          {
            start: Number(s.start) || 0,
            end: Number(s.end) || 0,
            text: s.text,
            speaker: s.speaker ?? s.speaker_id ?? s.label,
            ...(typeof s.compression_ratio === 'number'
              ? { compression: s.compression_ratio }
              : {}),
          },
        ]
      : [],
  )
  if (segments.length === 0 && typeof data.text === 'string' && data.text.trim() !== '') {
    return [{ start: 0, end: req.duration, text: data.text }]
  }
  return segments
}

const silence = (): Uint8Array => encodeWav(16_000, [new Int16Array(8000)])

export async function checkService(
  fetchImpl: Fetch,
  service: SpeechService,
  apiKey: string | null,
): Promise<'ok' | 'invalid' | 'unreachable'> {
  try {
    const res = isSyv(service)
      ? await fetchImpl(SYV_MODELS_URL, {
          method: 'GET',
          headers: auth(apiKey),
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        })
      : await fetchImpl(endpointOf(service), {
          method: 'POST',
          headers: auth(apiKey),
          body: asrForm({
            service,
            wav: silence(),
            apiKey,
            model: service.model ?? '',
            language: 'auto',
            diarize: false,
            vocab: [],
            duration: 0.5,
          }),
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        })
    if (res.ok) return 'ok'
    return res.status === 401 || res.status === 403 ? 'invalid' : 'unreachable'
  } catch {
    return 'unreachable'
  }
}
