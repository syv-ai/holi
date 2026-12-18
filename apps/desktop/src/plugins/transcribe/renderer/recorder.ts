import { atom } from 'jotai'
import { activeRemoteAtom } from '@/plugin-api'
import type { Capture, CapturedChunk } from '../shared/meeting'
import { startCapture } from './audio/capture'
import { base64 } from './format'
import { meetingCap } from './meeting-cap'
import { markStoppedAtom, message, shownMeetingIdAtom, speechKeyAtom } from './state'

export interface RecorderState {
  phase: 'idle' | 'starting' | 'recording' | 'stopping'
  meetingId: string | null
  remote: string | null
  startedAt: number | null
  error: string | null
  sources: { microphone: boolean; system: boolean } | null
  warning: string | null
  failedUploads: number
}

const IDLE: RecorderState = {
  phase: 'idle',
  meetingId: null,
  remote: null,
  startedAt: null,
  error: null,
  sources: null,
  warning: null,
  failedUploads: 0,
}

export const recorderAtom = atom<RecorderState>(IDLE)

export const selectedRecorderAtom = atom((get) => {
  const recorder = get(recorderAtom)
  return recorder.remote === null || recorder.remote === get(activeRemoteAtom) ? recorder : IDLE
})

export const levelAtom = atom(0)

export const recordingAtom = atom((get) => get(recorderAtom).phase !== 'idle')

export const clearRecorderErrorAtom = atom(null, (_get, set) =>
  set(recorderAtom, (s) => ({ ...s, error: null, warning: null })),
)

let capture: Capture | null = null
const uploads = new Set<Promise<void>>()
let generation = 0

const TRIES = 3
const RETRY_MS = 300

const NOT_SET_UP =
  'Set up transcription before recording: choose a speech service, and save its key if it needs one.'

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function captureError(e: unknown): string {
  if (e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
    return 'Holi may not record here. Allow the microphone (and screen recording, for computer audio) in System Settings › Privacy & Security, then press Record again.'
  }
  return `Recording didn’t start: ${message(e)}`
}

export interface StartArgs {
  profileId: string | null
  title: string
  microphone: boolean
  system: boolean
  path?: string
}

export const startRecordingAtom = atom(null, async (get, set, args: StartArgs): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (get(recorderAtom).phase !== 'idle' || remote === null) return
  const mine = ++generation
  const cancelled = () => generation !== mine
  set(recorderAtom, { ...IDLE, phase: 'starting', remote })

  try {
    const status = await meetingCap['key.status'](remote)
    if (get(activeRemoteAtom) === remote) set(speechKeyAtom, status)
    if (status.ready === false) {
      set(recorderAtom, { ...IDLE, remote, error: NOT_SET_UP })
      return
    }
  } catch {}
  if (cancelled()) return

  let meetingId: string
  try {
    const title = args.title.trim()
    ;({ meetingId } = await meetingCap.start(remote, {
      ...(args.profileId === null ? {} : { profileId: args.profileId }),
      ...(title === '' ? {} : { title }),
      ...(args.path === undefined ? {} : { path: args.path }),
    }))
  } catch (e) {
    if (!cancelled())
      set(recorderAtom, { ...IDLE, remote, error: `The meeting didn’t start: ${message(e)}` })
    return
  }
  if (cancelled()) {
    void meetingCap.stop(remote, { meetingId }).catch(() => {})
    return
  }
  set(recorderAtom, (s) => ({ ...s, meetingId }))
  if (get(activeRemoteAtom) === remote) set(shownMeetingIdAtom, meetingId)

  const lost = (chunk: CapturedChunk, error: unknown) => {
    set(recorderAtom, (s) =>
      s.meetingId === meetingId
        ? {
            ...s,
            failedUploads: s.failedUploads + 1,
            error: `Chunk ${chunk.n} didn’t reach Holi: ${message(error)}. Still recording.`,
          }
        : s,
    )
    void meetingCap['chunk.lost'](remote, {
      meetingId,
      n: chunk.n,
      start: chunk.start,
      duration: chunk.duration,
    }).catch(() => {})
  }

  const upload = (chunk: CapturedChunk) => {
    if (cancelled()) return
    const params = {
      meetingId,
      n: chunk.n,
      start: chunk.start,
      duration: chunk.duration,
      audio: base64(chunk.wav),
    }
    const sent = (async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          await meetingCap.chunk(remote, params)
          return
        } catch (e) {
          if (attempt >= TRIES) return lost(chunk, e)
          await wait(RETRY_MS * attempt)
        }
      }
    })()
    uploads.add(sent)
    void sent.finally(() => uploads.delete(sent))
  }

  let started: Capture
  try {
    started = await startCapture({
      microphone: args.microphone,
      system: args.system,
      onChunk: upload,
      onLevel: (level) => set(levelAtom, level),
    })
  } catch (e) {
    void meetingCap.stop(remote, { meetingId }).catch(() => {})
    if (!cancelled()) set(recorderAtom, { ...IDLE, remote, error: captureError(e) })
    return
  }
  if (cancelled()) {
    void started.stop().catch(() => {})
    void meetingCap.stop(remote, { meetingId }).catch(() => {})
    return
  }
  capture = started
  set(recorderAtom, (s) => ({
    ...s,
    phase: 'recording',
    startedAt: Date.now(),
    sources: started.sources,
    warning: started.problems.length === 0 ? null : `${started.problems.join('. ')}.`,
  }))
})

export const stopRecordingAtom = atom(null, async (get, set): Promise<void> => {
  const s = get(recorderAtom)
  if (s.phase === 'starting') {
    generation++
    set(levelAtom, 0)
    set(recorderAtom, IDLE)
    return
  }
  if (s.phase !== 'recording' || s.meetingId === null || s.remote === null) return
  set(recorderAtom, { ...s, phase: 'stopping' })
  let error =
    s.failedUploads === 0
      ? null
      : `${s.failedUploads} chunk${s.failedUploads === 1 ? '' : 's'} never reached Holi; the transcript has gaps there.`
  const running = capture
  capture = null
  try {
    await running?.stop()
  } catch (e) {
    error = `The last few seconds may be missing: ${message(e)}`
  }
  await Promise.allSettled([...uploads])
  try {
    await meetingCap.stop(s.remote, { meetingId: s.meetingId })
    if (get(activeRemoteAtom) === s.remote) set(markStoppedAtom, s.meetingId)
  } catch (e) {
    error = `The meeting didn’t close cleanly: ${message(e)}`
  }
  set(levelAtom, 0)
  set(recorderAtom, { ...IDLE, remote: s.remote, error })
})

export const discardRecordingAtom = atom(null, async (get, set, meetingId: string) => {
  const s = get(recorderAtom)
  if (s.meetingId !== meetingId || s.phase === 'idle') return
  generation++
  const running = capture
  capture = null
  set(levelAtom, 0)
  set(recorderAtom, {
    ...IDLE,
    remote: s.remote,
    error: 'The meeting’s folder was deleted from the vault, so its recording stopped.',
  })
  if (get(activeRemoteAtom) === s.remote && get(shownMeetingIdAtom) === meetingId)
    set(shownMeetingIdAtom, null)
  await running?.stop().catch(() => {})
})
