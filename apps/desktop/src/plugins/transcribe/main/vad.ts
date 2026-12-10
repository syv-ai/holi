import {
  bothTalk,
  chunkSegments,
  roomSpeaker,
  speakerOf,
  splitSegments,
  talkOf,
  type AsrSegment,
  type ChunkSegment,
} from './stitcher'
import { ECHO_RATIO, FRAME_SECONDS } from '../shared/speech'
import { channelWav, monoWav, rms, type Pcm } from './wav'

export interface ChunkVad {
  speech(samples: Float32Array): Promise<Float32Array | null>
}

const RATE = 16_000
export const VAD_WINDOW = 512
const THRESHOLD = 0.5
const NEG_THRESHOLD = THRESHOLD - 0.15
const MIN_SPEECH_SECONDS = 0.25
const MIN_SILENCE_SECONDS = 0.3
const PAD_SECONDS = 0.25
const GAP_SECONDS = 0.3
const QUIET = 32768 * 10 ** (-60 / 20)

interface Region {
  start: number
  end: number
}

/** @public */
export function speechRuns(probs: ArrayLike<number>, length: number): Region[] {
  const minSpeech = RATE * MIN_SPEECH_SECONDS
  const minSilence = RATE * MIN_SILENCE_SECONDS
  const runs: Region[] = []
  let start: number | null = null
  let tempEnd = 0
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i]!
    const pos = VAD_WINDOW * i
    if (p >= THRESHOLD && tempEnd !== 0) tempEnd = 0
    if (p >= THRESHOLD && start === null) {
      start = pos
      continue
    }
    if (p < NEG_THRESHOLD && start !== null) {
      if (tempEnd === 0) tempEnd = pos
      if (pos - tempEnd < minSilence) continue
      if (tempEnd - start > minSpeech) runs.push({ start, end: tempEnd })
      start = null
      tempEnd = 0
    }
  }
  if (start !== null && length - start > minSpeech) runs.push({ start, end: length })
  return runs
}

/** @public */
export function padRuns(runs: readonly Region[], length: number): Region[] {
  const pad = Math.round(RATE * PAD_SECONDS)
  const out = runs.map((r) => ({ ...r }))
  for (let i = 0; i < out.length; i++) {
    const r = out[i]!
    const next = out[i + 1]
    if (i === 0) r.start = Math.max(0, r.start - pad)
    if (next === undefined) {
      r.end = Math.min(length, r.end + pad)
    } else {
      const gap = next.start - r.end
      if (gap < 2 * pad) {
        r.end += Math.floor(gap / 2)
        next.start = Math.max(0, next.start - Math.floor(gap / 2))
      } else {
        r.end = Math.min(length, r.end + pad)
        next.start = Math.max(0, next.start - pad)
      }
    }
  }
  return out
}

/** @public */
export function joinRegions(...lists: ReadonlyArray<readonly Region[]>): Region[] {
  const all = lists.flat().sort((a, b) => a.start - b.start)
  const out: Region[] = []
  for (const r of all) {
    const last = out.at(-1)
    if (last !== undefined && r.start - last.end < RATE * GAP_SECONDS) {
      last.end = Math.max(last.end, r.end)
    } else {
      out.push({ ...r })
    }
  }
  return out
}

interface Piece {
  at: number
  from: number
  length: number
}

/** @public */
export function splice(pcm: Pcm, regions: readonly Region[]): { pcm: Pcm; pieces: Piece[] } {
  const gap = Math.round(pcm.rate * GAP_SECONDS)
  const joined = joinRegions(regions).map((r) => ({
    start: Math.max(0, r.start),
    end: Math.min(pcm.left.length, r.end),
  }))
  const kept = joined.filter((r) => r.end > r.start)
  const total = kept.reduce((n, r) => n + r.end - r.start, 0) + gap * Math.max(0, kept.length - 1)
  const left = new Int16Array(total)
  const right = new Int16Array(total)
  const pieces: Piece[] = []
  let at = 0
  for (const [k, r] of kept.entries()) {
    if (k > 0) at += gap
    left.set(pcm.left.subarray(r.start, r.end), at)
    right.set(pcm.right.subarray(r.start, r.end), at)
    pieces.push({
      at: at / pcm.rate,
      from: r.start / pcm.rate,
      length: (r.end - r.start) / pcm.rate,
    })
    at += r.end - r.start
  }
  return { pcm: { rate: pcm.rate, left, right, channels: pcm.channels }, pieces }
}

/** @public */
export function chunkTime(pieces: readonly Piece[], t: number, edge: 'start' | 'end'): number {
  let before: Piece | undefined
  for (const p of pieces) {
    if (t < p.at)
      return edge === 'start' || before === undefined ? p.from : before.from + before.length
    if (t <= p.at + p.length) return p.from + (t - p.at)
    before = p
  }
  return before === undefined ? t : before.from + before.length
}

function remap(segments: readonly AsrSegment[], pieces: readonly Piece[]): AsrSegment[] {
  return segments.map((s) => {
    const start = chunkTime(pieces, Number(s.start) || 0, 'start')
    const end = chunkTime(pieces, Number(s.end) || 0, 'end')
    return { ...s, start, end: Math.max(start, end) }
  })
}

interface ChannelSpeech {
  runs: Region[]
  regions: Region[]
}

async function channelSpeech(vad: ChunkVad, samples: Int16Array): Promise<ChannelSpeech | null> {
  const seconds = samples.length / RATE
  let heard = false
  for (let t = 0; t < seconds && !heard; t += FRAME_SECONDS) {
    heard = rms(samples, RATE, t, t + FRAME_SECONDS) >= QUIET
  }
  if (!heard) return { runs: [], regions: [] }
  const floats = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) floats[i] = samples[i]! / 32768
  const probs = await vad.speech(floats)
  if (probs === null) return null
  const runs = speechRuns(probs, samples.length)
  return { runs, regions: padRuns(runs, samples.length) }
}

async function speechOf(
  pcm: Pcm,
  vad: ChunkVad,
): Promise<{ left: ChannelSpeech; right: ChannelSpeech } | null> {
  if (pcm.rate !== RATE) return null
  try {
    const left = await channelSpeech(vad, pcm.left)
    if (left === null) return null
    if (pcm.channels === 1) return { left, right: left }
    const right = await channelSpeech(vad, pcm.right)
    return right === null ? null : { left, right }
  } catch {
    return null
  }
}

/** @public */
export function vadTalk(
  pcm: Pcm,
  left: readonly Region[],
  right: readonly Region[],
): ReturnType<typeof talkOf> {
  const frames = Math.floor(pcm.left.length / (pcm.rate * FRAME_SECONDS))
  const me = new Uint8Array(frames)
  const them = new Uint8Array(frames)
  const within = (regions: readonly Region[], sample: number) =>
    regions.some((r) => sample >= r.start && sample < r.end)
  for (let f = 0; f < frames; f++) {
    const from = f * FRAME_SECONDS
    const mid = Math.floor((from + FRAME_SECONDS / 2) * pcm.rate)
    them[f] = within(right, mid) ? 1 : 0
    if (within(left, mid)) {
      const to = from + FRAME_SECONDS
      const echo =
        rms(pcm.right, pcm.rate, from, to) >= ECHO_RATIO * rms(pcm.left, pcm.rate, from, to)
      me[f] = echo ? 0 : 1
    }
  }
  return { frameSeconds: FRAME_SECONDS, me, them }
}

export async function transcribeChunk(args: {
  pcm: Pcm
  chunk: { n: number; start: number; duration: number }
  roomDiarize: boolean
  vad: ChunkVad | undefined
  ask(wav: Uint8Array): Promise<AsrSegment[]>
}): Promise<ChunkSegment[]> {
  const { pcm, chunk, roomDiarize, ask } = args
  const label = (seg: AsrSegment, from: number, to: number) =>
    roomDiarize ? roomSpeaker(seg.speaker) : speakerOf(pcm, from, to)
  const sides = !roomDiarize && pcm.channels === 2
  const speech = args.vad === undefined ? null : await speechOf(pcm, args.vad)

  if (speech === null) {
    const talk = sides ? talkOf(pcm) : null
    if (talk !== null && bothTalk(talk)) {
      const [me, them] = await Promise.all([
        ask(channelWav(pcm, 'left')),
        ask(channelWav(pcm, 'right')),
      ])
      return splitSegments({ me, them }, pcm, talk, chunk)
    }
    return chunkSegments(await ask(monoWav(pcm)), chunk, label)
  }

  const talk = sides ? vadTalk(pcm, speech.left.runs, speech.right.runs) : null
  if (talk !== null && bothTalk(talk)) {
    const side = async (regions: readonly Region[], channel: 'left' | 'right') => {
      const cut = splice(pcm, regions)
      return remap(await ask(channelWav(cut.pcm, channel)), cut.pieces)
    }
    const [me, them] = await Promise.all([
      side(speech.left.regions, 'left'),
      side(speech.right.regions, 'right'),
    ])
    return splitSegments({ me, them }, pcm, talk, chunk)
  }
  const regions = joinRegions(speech.left.regions, speech.right.regions)
  if (regions.length === 0) return []
  const cut = splice(pcm, regions)
  return chunkSegments(remap(await ask(monoWav(cut.pcm)), cut.pieces), chunk, label)
}
