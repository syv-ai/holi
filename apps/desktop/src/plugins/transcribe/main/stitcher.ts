import type { Segment } from '../shared/meeting'
import {
  ECHO_RATIO,
  FRAME_SECONDS,
  MARGIN_DB,
  MAX_THRESHOLD_DB,
  MIN_THRESHOLD_DB,
} from '../shared/speech'
import { dropHallucinations, isAsrJunk, trimmed, type Dropped } from './junk'
import { rms, type Pcm } from './wav'

export type ChunkSegment = Omit<Segment, 'i'> & {
  compression?: number
}

export interface AsrSegment {
  start: number
  end: number
  text: string
  speaker?: unknown
  compression?: number
}

const word = (w: string): string => w.toLowerCase().replace(/[.,!?;:"'“”…]+/g, '')

/** @public */
export function collapseRepeats(text: string): string {
  const words = text.trim().split(/\s+/)
  if (words.length < 3) return text.trim()
  const out: string[] = []
  let i = 0
  while (i < words.length) {
    let taken = false
    for (let n = 1; n <= 12 && i + n * 3 <= words.length; n++) {
      const unit = words.slice(i, i + n).map(word)
      let reps = 1
      while (
        i + (reps + 1) * n <= words.length &&
        words
          .slice(i + reps * n, i + (reps + 1) * n)
          .map(word)
          .every((w, k) => w === unit[k])
      ) {
        reps++
      }
      if (reps >= 3) {
        out.push(...words.slice(i, i + n))
        i += reps * n
        taken = true
        break
      }
    }
    if (!taken) out.push(words[i++]!)
  }
  return out.join(' ')
}

/** @public */
export function cleanSegments(segments: readonly ChunkSegment[]): ChunkSegment[] {
  const out: ChunkSegment[] = []
  let run = 0
  for (const seg of segments) {
    if (isAsrJunk(seg.text)) continue
    const text = collapseRepeats(seg.text)
    if (isAsrJunk(text)) continue
    const prev = out.at(-1)
    const same =
      prev !== undefined &&
      prev.speaker === seg.speaker &&
      trimmed(prev.text).toLowerCase() === trimmed(text).toLowerCase()
    run = same ? run + 1 : 1
    if (same && (run >= 3 || text.split(/\s+/).length >= 6)) continue
    const kept: ChunkSegment = { ...seg, text }
    if (text !== seg.text) delete kept.compression
    out.push(kept)
  }
  return out
}

export function speakerOf(pcm: Pcm, from: number, to: number): 'Me' | 'Them' {
  if (pcm.channels === 1) return 'Me'
  const me = rms(pcm.left, pcm.rate, from, to)
  const them = rms(pcm.right, pcm.rate, from, to)
  return them > me ? 'Them' : 'Me'
}

const BOTH_SHARE = 0.25
const MIN_TALK_FRAMES = 5

interface Talk {
  frameSeconds: number
  me: Uint8Array
  them: Uint8Array
}

const dbfs = (value: number): number => 20 * Math.log10(Math.max(value, 1e-3) / 32768)

export function talkOf(pcm: Pcm): Talk {
  const frames = Math.floor(pcm.left.length / (pcm.rate * FRAME_SECONDS))
  const level = (ch: Int16Array) =>
    Array.from({ length: frames }, (_, f) =>
      rms(ch, pcm.rate, f * FRAME_SECONDS, (f + 1) * FRAME_SECONDS),
    )
  const left = level(pcm.left)
  const right = level(pcm.right)
  const threshold = (levels: number[]) => {
    const floor = Math.min(...levels.map(dbfs))
    return Math.min(MAX_THRESHOLD_DB, Math.max(MIN_THRESHOLD_DB, floor + MARGIN_DB))
  }
  const [meAt, themAt] = [threshold(left), threshold(right)]
  const me = new Uint8Array(frames)
  const them = new Uint8Array(frames)
  for (let f = 0; f < frames; f++) {
    them[f] = dbfs(right[f]!) >= themAt ? 1 : 0
    me[f] = dbfs(left[f]!) >= meAt && right[f]! < ECHO_RATIO * left[f]! ? 1 : 0
  }
  return { frameSeconds: FRAME_SECONDS, me, them }
}

const count = (frames: Uint8Array, from = 0, to = frames.length): number => {
  let n = 0
  for (let f = Math.max(0, from); f < Math.min(frames.length, to); f++) n += frames[f]!
  return n
}

export function bothTalk(talk: Talk): boolean {
  let any = 0
  for (let f = 0; f < talk.me.length; f++) any += talk.me[f]! | talk.them[f]!
  const enough = Math.max(MIN_TALK_FRAMES, BOTH_SHARE * any)
  return count(talk.me) >= enough && count(talk.them) >= enough
}

export function splitSegments(
  sides: { me: readonly AsrSegment[]; them: readonly AsrSegment[] },
  pcm: Pcm,
  talk: Talk,
  chunk: { n: number; start: number; duration: number },
): ChunkSegment[] {
  const within = (t: number) => Math.min(Math.max(0, t), chunk.duration)
  const spoken = (seg: AsrSegment, side: 'me' | 'them'): boolean => {
    const from = within(Number(seg.start) || 0)
    const to = within(Number(seg.end) || from)
    if (to <= from) return false
    const a = Math.floor(from / talk.frameSeconds)
    const b = Math.ceil(to / talk.frameSeconds)
    if (count(talk[side], a, b) < Math.min(MIN_TALK_FRAMES, b - a)) return false
    return (
      side === 'them' ||
      rms(pcm.right, pcm.rate, from, to) < ECHO_RATIO * rms(pcm.left, pcm.rate, from, to)
    )
  }
  const raw = [
    ...sides.me.filter((s) => spoken(s, 'me')).map((s) => ({ ...s, speaker: 'Me' })),
    ...sides.them.filter((s) => spoken(s, 'them')).map((s) => ({ ...s, speaker: 'Them' })),
  ].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0))
  return chunkSegments(raw, chunk, (seg) => (seg.speaker === 'Them' ? 'Them' : 'Me'))
}

export function roomSpeaker(label: unknown): string {
  if (typeof label === 'number' && Number.isInteger(label)) return `Speaker ${label + 1}`
  if (typeof label === 'string') {
    const digits = /(\d+)\s*$/.exec(label)?.[1]
    if (digits !== undefined) return `Speaker ${Number(digits) + 1}`
    const letter = /^[A-Za-z]$/.exec(label.trim())?.[0]
    if (letter !== undefined) return `Speaker ${letter.toUpperCase().charCodeAt(0) - 64}`
  }
  return 'Speaker 1'
}

export function chunkSegments(
  raw: readonly AsrSegment[],
  chunk: { n: number; start: number; duration: number },
  label: (seg: AsrSegment, from: number, to: number) => string,
): ChunkSegment[] {
  const within = (t: number) => Math.min(Math.max(0, t), chunk.duration)
  return cleanSegments(
    raw
      .filter((s) => typeof s.text === 'string' && s.text.trim() !== '')
      .map((s) => {
        const from = within(Number(s.start) || 0)
        const to = Math.max(from, within(Number(s.end) || from))
        return {
          speaker: label(s, from, to),
          start: chunk.start + from,
          end: chunk.start + to,
          text: s.text.trim(),
          chunk: chunk.n,
          ...(typeof s.compression === 'number' && Number.isFinite(s.compression)
            ? { compression: s.compression }
            : {}),
        }
      }),
  )
}

export interface StitchState {
  segments: Segment[]
  next: number
  pending: Record<number, ChunkSegment[]>
}

export function stitch(
  state: StitchState,
  opts: { skip?: ReadonlySet<number>; final?: boolean } = {},
): { state: StitchState; dropped: Dropped[] } {
  const segments = [...state.segments]
  const pending = { ...state.pending }
  const dropped: Dropped[] = []
  let next = state.next
  const take = (n: number) => {
    const lines = [...(pending[n] ?? [])].sort((a, b) => a.start - b.start)
    const judged = dropHallucinations(lines, segments)
    dropped.push(...judged.dropped)
    for (const { speaker, start, end, text, chunk } of judged.kept) {
      segments.push({ i: segments.length, speaker, start, end, text, chunk })
    }
    delete pending[n]
  }
  for (;;) {
    if (pending[next] !== undefined || opts.skip?.has(next) === true) {
      take(next)
      next++
    } else if (opts.final === true) {
      const later = Object.keys(pending)
        .map(Number)
        .filter((n) => n > next)
        .sort((a, b) => a - b)[0]
      if (later === undefined) break
      next = later
    } else {
      break
    }
  }
  return { state: { segments, next, pending }, dropped }
}
