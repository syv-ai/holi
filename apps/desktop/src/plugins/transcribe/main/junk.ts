import { gzipSync } from 'node:zlib'
import type { ChunkSegment } from './stitcher'

const ASR_JUNK: readonly RegExp[] = [
  /^dr ?(\d|p ?\d( [a-zæøå]+)?|k|ramasjang|nyheder)?$/i,
  /^p ?\d$/i,
  /^tekst(er|et)?( af\b|:)/i,
  /^tekst(er|et)?$/i,
  /^undertekst\w*\b/i,
  /^danske tekster\b/i,
  /^tak,? fordi (du|i) (så|lyttede|kiggede|fulgte) med$/i,
  /^(subtitles?|captions?) (by|from)\b/i,
  /^thanks? (you )?for watching\b/i,
  /^amara\.org\b/i,
]

export const trimmed = (text: string): string =>
  text
    .trim()
    .replace(/^[\s"'“”«»().,:;!?…*[\]-]+|[\s"'“”«»().,:;!?…*[\]-]+$/g, '')
    .replace(/\s+/g, ' ')

/** @public */
export function isAsrJunk(text: string): boolean {
  const t = trimmed(text)
  return t === '' || ASR_JUNK.some((re) => re.test(t))
}

const PLACE = String.raw`\p{Lu}[\p{L}-]*(?: \p{Lu}[\p{L}-]*)?`

interface Cliche {
  re: RegExp
  alone: boolean
}

const BROADCAST_CLICHES: readonly Cliche[] = [
  {
    re: /^(tv ?\d+( (news|nyhederne|sport|charlie|echo|fri|play|lorry|øst|fyn|nord|syd))?|dr ?(\d|p ?\d|k|tv|nyheder)?|p ?\d( \p{L}+)?|kanal ?\d+|radio \p{L}+)$/iu,
    alone: true,
  },
  { re: /^(næste )?(station|stop|stoppested)$/iu, alone: true },
  {
    re: new RegExp(`^${PLACE} (centrum|station|st|havn|banegård|H)$`, 'u'),
    alone: true,
  },
  { re: /^(musik|applaus|latter|klapsalver|jingle|music|applause)$/iu, alone: true },
  {
    re: new RegExp(
      `^(?:[Dd]et er )?(?:[Dd]en )?(?:(?:[Ss]idste|[Nn]æste) (?:station|stop)(?:pested)?|[Ee]ndestation)(?:en)?(?: er)?:?(?: i| på| ved)? ${PLACE}$`,
      'u',
    ),
    alone: false,
  },
  { re: /^(og )?velkommen til (tv ?\d|dr|p ?\d|kanal ?\d)\b/i, alone: false },
]

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((w) => w !== '')

/** @public */
export function compressionRatio(text: string): number {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length === 0) return 0
  return bytes.length / gzipSync(bytes, { level: 9 }).length
}

const MAX_COMPRESSION = 2.4

const STAMP = /\b\d{1,2}:\d{2}\b/

/** @public */
export function isTimestampLoop(text: string): boolean {
  const parts = text.split(STAMP)
  if (parts.length < 3) return false
  const cues = parts.slice(1).filter((p) => /^:(\s|$)/.test(p)).length
  if (cues >= 2) return true
  const said = parts
    .slice(1)
    .map((p) => words(p).join(' '))
    .filter((p) => p.split(' ').length >= 2)
  return new Set(said).size < said.length
}

/** @public */
export function similarity(a: string, b: string): number {
  const x = new Set(words(a))
  const y = new Set(words(b))
  if (x.size === 0 || y.size === 0) return 0
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both)
}

const ECHO_SIMILARITY = 0.3
const ECHO_OVERLAP = 0.5
const BURST_SECONDS = 2.5
const NAME_WORDS = 5
const PHRASE_WORDS = 8
const NEIGHBOUR_SECONDS = 3
const LONE_SECONDS = 1.5
const LONE_WORDS = 2

type Timed = Pick<ChunkSegment, 'speaker' | 'start' | 'end'>

const seconds = (s: Timed): number => s.end - s.start
const gap = (a: Timed, b: Timed): number => Math.max(0, b.start - a.end, a.start - b.end)
const overlap = (a: Timed, b: Timed): number =>
  Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start))

export interface Dropped {
  segment: ChunkSegment
  reason: string
}

const loopOf = (s: ChunkSegment): string | null => {
  if (isTimestampLoop(s.text)) return 'timestamp loop'
  const ratio = s.compression ?? compressionRatio(s.text)
  return ratio > MAX_COMPRESSION ? `compression ratio ${ratio.toFixed(2)}` : null
}

const echoOf = (s: ChunkSegment, lines: readonly ChunkSegment[]): string | null => {
  if (s.speaker !== 'Me') return null
  for (const t of lines) {
    if (t.speaker !== 'Them') continue
    if (seconds(s) <= 0 || overlap(s, t) < ECHO_OVERLAP * seconds(s)) continue
    const alike = similarity(s.text, t.text)
    if (alike >= ECHO_SIMILARITY)
      return `echo of Them at ${t.start.toFixed(1)}s (${alike.toFixed(2)})`
  }
  return null
}

const burstOf = (s: ChunkSegment, around: readonly Timed[]): string | null => {
  const long = seconds(s)
  if (long >= BURST_SECONDS) return null
  const n = words(s.text).length
  const near = (same: boolean) =>
    around.some(
      (o) => o !== s && (o.speaker === s.speaker) === same && gap(s, o) <= NEIGHBOUR_SECONDS,
    )
  const text = trimmed(s.text)
  const cliche = BROADCAST_CLICHES.find((c) => c.re.test(text))
  if (cliche !== undefined && (cliche.alone ? n <= NAME_WORDS && !near(true) : n <= PHRASE_WORDS)) {
    return `broadcast cliché, ${long.toFixed(1)}s`
  }
  if (n <= LONE_WORDS && long < LONE_SECONDS && !near(true) && !near(false)) {
    return `lone burst, ${long.toFixed(1)}s`
  }
  return null
}

export function dropHallucinations(
  lines: readonly ChunkSegment[],
  earlier: readonly Timed[] = [],
): { kept: ChunkSegment[]; dropped: Dropped[] } {
  const dropped: Dropped[] = []
  const pass = (list: readonly ChunkSegment[], why: (s: ChunkSegment) => string | null) =>
    list.filter((s) => {
      const reason = why(s)
      if (reason !== null) dropped.push({ segment: s, reason })
      return reason === null
    })
  const looped = pass(lines, loopOf)
  const echoed = pass(looped, (s) => echoOf(s, looped))
  const around = [...earlier, ...echoed]
  const kept = pass(echoed, (s) => burstOf(s, around))
  return { kept, dropped }
}
