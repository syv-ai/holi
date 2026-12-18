import diff from 'fast-diff'

export interface Hunk {
  start: number
  end: number
  lines: string[]
}

const SURROGATE_START = 0xd800
const SURROGATE_END = 0xdfff
const MAX_CODE_UNIT = 0xffff

export function lineHunks(base: string[], other: string[]): Hunk[] | null {
  const code = new Map<string, string>()
  const line = new Map<string, string>()
  let next = 0

  const encode = (lines: string[]): string | null => {
    let out = ''
    for (const text of lines) {
      let ch = code.get(text)
      if (ch === undefined) {
        if (next === SURROGATE_START) next = SURROGATE_END + 1
        if (next > MAX_CODE_UNIT) return null
        ch = String.fromCharCode(next++)
        code.set(text, ch)
        line.set(ch, text)
      }
      out += ch
    }
    return out
  }

  const a = encode(base)
  const b = encode(other)
  if (a === null || b === null) return null

  const ops = diff(a, b)

  const hunks: Hunk[] = []
  let cursor = 0
  let pending: Hunk | null = null

  for (const [op, text] of ops) {
    if (op === diff.EQUAL) {
      if (pending !== null) {
        hunks.push(pending)
        pending = null
      }
      cursor += text.length
      continue
    }

    pending ??= { start: cursor, end: cursor, lines: [] }

    if (op === diff.DELETE) {
      cursor += text.length
      pending.end = cursor
    } else {
      for (const ch of text) pending.lines.push(line.get(ch)!)
    }
  }
  if (pending !== null) hunks.push(pending)

  return hunks
}

export interface ConflictRegion {
  base: { start: number; lines: string[] }
  mine: { start: number; lines: string[] }
  theirs: { start: number; lines: string[] }
}

export type Merge3Result =
  { kind: 'merged'; text: string } | { kind: 'conflict'; regions: ConflictRegion[] }

export interface Merge3MarkedConflict {
  id: string
  from: number
  to: number
  local: string
  incoming: string
  base?: string
}

export interface Merge3WithMarkersResult {
  text: string
  conflicts: Merge3MarkedConflict[]
}

export function merge3(base: string, mine: string, theirs: string): Merge3Result {
  return merge3Internal(base, mine, theirs, false).result
}

export function merge3WithMarkers(
  base: string,
  mine: string,
  theirs: string,
): Merge3WithMarkersResult {
  return merge3Internal(base, mine, theirs, true).marked
}

function merge3Internal(
  base: string,
  mine: string,
  theirs: string,
  marked: boolean,
): { result: Merge3Result; marked: Merge3WithMarkersResult } {
  const b = base.split('\n')
  const m = mine.split('\n')
  const t = theirs.split('\n')

  const mineHunks = lineHunks(b, m)
  const theirsHunks = lineHunks(b, t)

  if (mineHunks === null || theirsHunks === null) {
    const region: ConflictRegion = {
      base: { start: 0, lines: b },
      mine: { start: 0, lines: m },
      theirs: { start: 0, lines: t },
    }
    const text = marked ? formatMergeConflict(m.join('\n'), t.join('\n'), b.join('\n')) : ''
    const result: Merge3Result = { kind: 'conflict', regions: [region] }
    return {
      result,
      marked: { text: marked ? text : '', conflicts: marked ? readMergeConflicts(text) : [] },
    }
  }

  const all: Tagged[] = [
    ...mineHunks.map((h): Tagged => ({ ...h, side: 'mine' })),
    ...theirsHunks.map((h): Tagged => ({ ...h, side: 'theirs' })),
  ].sort((x, y) => x.start - y.start || x.end - y.end)

  const out: string[] = []
  const regions: ConflictRegion[] = []
  let cursor = 0
  let driftMine = 0
  let driftTheirs = 0

  for (let i = 0; i < all.length;) {
    const group: Tagged[] = [all[i]!]
    let hi = all[i]!.end
    let j = i + 1
    while (j < all.length && group.some((g) => overlaps(g, all[j]!))) {
      group.push(all[j]!)
      hi = Math.max(hi, all[j]!.end)
      j++
    }
    const lo = group[0]!.start

    out.push(...b.slice(cursor, lo))

    const ours = group.filter((h) => h.side === 'mine')
    const theirsGroup = group.filter((h) => h.side === 'theirs')

    if (ours.length === 0 || theirsGroup.length === 0) {
      out.push(...applyWithin(b, lo, hi, group))
    } else {
      const mineText = applyWithin(b, lo, hi, ours)
      const theirsText = applyWithin(b, lo, hi, theirsGroup)

      if (sameLines(mineText, theirsText)) {
        out.push(...mineText)
      } else {
        regions.push({
          base: { start: lo, lines: b.slice(lo, hi) },
          mine: { start: lo + driftMine, lines: mineText },
          theirs: { start: lo + driftTheirs, lines: theirsText },
        })
        if (marked)
          out.push(
            ...formatMergeConflict(
              mineText.join('\n'),
              theirsText.join('\n'),
              b.slice(lo, hi).join('\n'),
            ).split('\n'),
          )
      }
    }

    for (const h of ours) driftMine += h.lines.length - (h.end - h.start)
    for (const h of theirsGroup) driftTheirs += h.lines.length - (h.end - h.start)

    cursor = hi
    i = j
  }

  out.push(...b.slice(cursor))
  const text = out.join('\n')
  const result: Merge3Result =
    regions.length > 0 ? { kind: 'conflict', regions } : { kind: 'merged', text }
  return { result, marked: { text, conflicts: marked ? readMergeConflicts(text) : [] } }
}

export interface MergeConflict {
  from: number
  to: number
  local: string
  incoming: string
  base?: string
  id: string
}

export function formatMergeConflict(local: string, incoming: string, base?: string): string {
  return [
    '<<<<<<< local',
    local,
    ...(base === undefined ? [] : ['||||||| base', base]),
    '=======',
    incoming,
    '>>>>>>> incoming',
  ].join('\n')
}

export function readMergeConflicts(text: string): MergeConflict[] {
  const lines = text.split('\n')
  const conflicts: MergeConflict[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '<<<<<<< local') continue
    let middle = -1
    let separator = -1
    let end = -1
    let depth = 1
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j] === '<<<<<<< local') depth++
      else if (lines[j] === '>>>>>>> incoming') {
        depth--
        if (depth === 0 && separator >= 0) {
          end = j
          break
        }
      } else if (depth === 1 && lines[j] === '||||||| base' && middle < 0 && separator < 0) {
        middle = j
      } else if (depth === 1 && lines[j] === '=======') {
        separator = j
      }
    }
    if (separator < 0 || end < 0) continue
    const localEnd = middle >= 0 ? middle : separator
    const local = lines.slice(i + 1, localEnd).join('\n')
    const base = middle >= 0 ? lines.slice(middle + 1, separator).join('\n') : undefined
    const incoming = lines.slice(separator + 1, end).join('\n')
    const from = lines.slice(0, i).join('\n').length + (i === 0 ? 0 : 1)
    const to = lines.slice(0, end + 1).join('\n').length
    const identity = `${from}\0${local}\0${incoming}\0${base ?? ''}`
    conflicts.push({
      from,
      to,
      local,
      incoming,
      ...(base === undefined ? {} : { base }),
      id: stableConflictId(identity),
    })
    i = end
  }
  return conflicts
}

export function hasMergeConflicts(text: string): boolean {
  return readMergeConflicts(text).length > 0
}

export function replaceMergeConflict(
  text: string,
  conflict: MergeConflict,
  replacement: string,
): string | null {
  if (
    text.slice(conflict.from, conflict.to) !==
    formatMergeConflict(conflict.local, conflict.incoming, conflict.base)
  )
    return null
  return text.slice(0, conflict.from) + replacement + text.slice(conflict.to)
}

function stableConflictId(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}

interface Tagged extends Hunk {
  side: 'mine' | 'theirs'
}

function overlaps(a: Hunk, b: Hunk): boolean {
  const aEmpty = a.start === a.end
  const bEmpty = b.start === b.end
  if (aEmpty && bEmpty) return a.start === b.start
  return a.start < b.end && b.start < a.end
}

function applyWithin(base: string[], lo: number, hi: number, hunks: Hunk[]): string[] {
  const out: string[] = []
  let cursor = lo
  for (const h of [...hunks].sort((x, y) => x.start - y.start)) {
    out.push(...base.slice(cursor, h.start), ...h.lines)
    cursor = Math.max(cursor, h.end)
  }
  out.push(...base.slice(cursor, hi))
  return out
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, i) => line === b[i])
}
