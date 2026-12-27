/**
 * Ported from MonoCode's `monoMemory.ts` (MIT, Copyright (c) 2026 Nick; see
 * apps/desktop/src/plugins/holis/NOTICE.md).
 */

import { replaceSecrets } from './secrets'
import { normalizeShownLineBreaks, shownLines, viewsOfHidden, withoutHidden } from './untrusted'

export const MEMORY_MAX_LINES = 200
export const MEMORY_MAX_BYTES = 24 * 1024

export const MEMORY_ENTRY_MAX = 1000

export const MEMORY_FILE = 'MEMORY.md'
export const MEMORY_TOPICS_DIR = 'memory'
export const MEMORY_ARCHIVE = 'archive'

export class MemoryRuleError extends Error {}

const DATED = /^- (?:~~)?(\d{4}-\d{2}-\d{2}) · /
const STRUCK = /^- ~~/
const UNTIL = / · until (\d{4}-\d{2}-\d{2})(?=~~ · superseded \d{4}-\d{2}-\d{2}$|\s*$)/
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

export const isMemoryFact = (line: string): boolean => DATED.test(line) && !STRUCK.test(line)

function dayOf(value: string, add = 0): string | undefined {
  const [year, month, day] = (DAY.exec(value) ?? []).slice(1).map(Number)
  if (year === undefined || month === undefined || day === undefined) return undefined
  const at = new Date(Date.UTC(year, month - 1, day))
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) {
    return undefined
  }
  at.setUTCDate(day + add)
  return at.toISOString().slice(0, 10)
}

export const memoryDayAfter = (date: string): string => dayOf(date, 1) ?? date

const untilOf = (line: string): string | undefined => UNTIL.exec(line)?.[1]

function expired(line: string, date: string): boolean {
  const until = untilOf(line)
  return until !== undefined && until < date
}

export function memoryDate(now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const MARK = ['«redacted ', ' chars»'] as const
const MARKED = new RegExp(`(${MARK[0]}\\d{1,9}${MARK[1]})`)
const markOf = (secret: string): string => `${MARK[0]}${secret.length}${MARK[1]}`

function redactLine(text: string): string {
  return text
    .split(MARKED)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : replaceSecrets(part, (secret) => markOf(withoutHidden(secret)), viewsOfHidden(part)),
    )
    .join('')
}

export function redactSecrets(text: string): string {
  return redactLine(
    replaceSecrets(
      text,
      (secret) => markOf(withoutHidden(secret)),
      viewsOfHidden(text),
      'privateKeys',
    ),
  )
}

function redactKeyBlock(block: string): string {
  const parts = block.split('\n')
  return parts
    .map((part, index) => {
      const prefix = DATED.exec(part)?.[0] ?? ''
      const suffix =
        /(?: · until \d{4}-\d{2}-\d{2})?(?:~~ · superseded \d{4}-\d{2}-\d{2})?(?: · moved \d{4}-\d{2}-\d{2})?\r?$/.exec(
          part,
        )![0]
      const body = part.slice(prefix.length, part.length - suffix.length)
      if (!body) return part
      if (index > 0 && index < parts.length - 1) {
        const pieces = withoutHidden(body)
          .split(MARKED)
          .filter((_, i) => i % 2 === 0)
          .map((piece) => piece.trim())
          .filter(Boolean)
        if (!pieces.length || !pieces.every((piece) => /^[A-Za-z0-9+/_=-]+$/.test(piece)))
          return part
        if (
          pieces.length === 1 &&
          pieces[0]!.length < 20 &&
          (prefix !== '' || /^[A-Za-z]+$/.test(pieces[0]!))
        )
          return part
      }
      return prefix + markOf(withoutHidden(body)) + suffix
    })
    .join('\n')
}

export function redactShownLines(text: string): string {
  const normalized = normalizeShownLineBreaks(text)
  return shownLines(redactSecrets(normalized))
}

export function redactAddedLines(text: string, before: string, beforeFitting = false): string {
  const old = new Map<string, number>()
  for (const line of before.split('\n')) old.set(line, (old.get(line) ?? 0) + 1)
  const ends: number[] = []
  const onDisk: boolean[] = []
  let at = 0
  for (const line of text.split('\n')) {
    at += line.length + 1
    ends.push(at)
    const occurrences = old.get(line) ?? 0
    onDisk.push(occurrences > 0)
    if (occurrences > 0) old.set(line, occurrences - 1)
  }
  const lineOf = (offset: number): number => {
    let low = 0
    let high = ends.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (ends[middle]! > offset) high = middle
      else low = middle + 1
    }
    return low
  }
  const original = text.split('\n')
  const protectedText = replaceSecrets(
    text,
    (block, start) => {
      if (beforeFitting) return redactKeyBlock(block)
      const last = lineOf(start + block.length - 1)
      for (let i = lineOf(start); i <= last; i++) if (!onDisk[i]) return redactKeyBlock(block)
      return block
    },
    viewsOfHidden(text),
    'privateKeys',
  )
  return protectedText
    .split('\n')
    .map((line, i) => {
      if (onDisk[i] && original[i] === line) return line
      const result = redactLine(line)
      return result !== original[i] && withoutHidden(result) !== result && result.includes(MARK[0])
        ? withoutHidden(result)
        : result
    })
    .join('\n')
}

export function memoryFact(fact: string): { text: string; redacted: boolean } {
  const folded = fact.replace(/\s+/g, ' ').trim()
  const text = redactSecrets(redactSecrets(fact).replace(/\s+/g, ' ').trim())
  return { text, redacted: text !== folded }
}

function entryLine(fact: string, date: string, until?: string): string {
  const { text } = memoryFact(fact)
  if (text === '') throw new MemoryRuleError('the fact is empty')
  if (text.length > MEMORY_ENTRY_MAX) {
    throw new MemoryRuleError(`a fact is at most ${MEMORY_ENTRY_MAX} characters`)
  }
  return `- ${date} · ${text}${until === undefined ? '' : ` · until ${until}`}`
}

export function memoryEntry(fact: string, date: string, until?: string): string {
  const line = entryLine(fact, date, until)
  const ends = until ?? untilOf(line)
  if (ends !== undefined && (dayOf(ends) === undefined || ends < date)) {
    throw new MemoryRuleError(
      `\`until\` is a day on the calendar, today or later, like ${memoryDayAfter(date)}`,
    )
  }
  return line
}

function lines(text: string): string[] {
  return text.trim() === '' ? [] : text.trimEnd().split('\n')
}

function join(list: readonly string[]): string {
  return list.length === 0 ? '' : `${list.join('\n')}\n`
}

function factOf(line: string): string {
  return line.replace(DATED, '').replace(/^- /, '').replace(UNTIL, '').trim()
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length

function loadStart(list: readonly string[], date: string): number {
  let start = list.length
  let count = 0
  let bytes = 0
  for (let index = list.length - 1; index >= 0 && count < MEMORY_MAX_LINES; index--) {
    if (expired(list[index]!, date)) continue
    bytes += bytesOf(list[index]!) + 1
    if (bytes > MEMORY_MAX_BYTES) break
    start = index
    count++
  }
  return start
}

const loadsAt = (list: readonly string[], index: number, date: string): boolean =>
  index >= loadStart(list, date) && !expired(list[index]!, date)

export function loadedMemory(text: string, date: string): { text: string; dropped: number } {
  const list = lines(text)
  const start = loadStart(list, date)
  const live = (line: string): boolean => !expired(line, date)
  return {
    text: join(list.slice(start).filter(live)),
    dropped: list.slice(0, start).filter(live).length,
  }
}

export interface MemoryAdd {
  text: string
  outcome: 'held' | 'added' | 'replaced' | 'moved' | 'ambiguous'
  until: string | undefined
}

export function addMemoryEntry(text: string, entry: string, loadedOn?: string): MemoryAdd {
  const list = lines(text)
  const fact = factOf(entry)
  const until = untilOf(entry)
  const start = loadedOn === undefined ? 0 : loadStart(list, loadedOn)
  const gone = (index: number): boolean => loadedOn !== undefined && expired(list[index]!, loadedOn)
  const same = list.flatMap((line, index) =>
    !STRUCK.test(line) && factOf(line) === fact ? [index] : [],
  )
  const holds = (index: number): boolean =>
    index >= start && !gone(index) && (until === undefined || untilOf(list[index]!) === until)
  if (same.length > 0 && /«redacted \d{1,9} chars»/.test(fact)) {
    return { text: join(list), outcome: 'ambiguous', until }
  }
  if (same.some(holds)) return { text: join(list), outcome: 'held', until }
  const dated = same.filter((index) => isMemoryFact(list[index]!))
  const kept = until === undefined ? dated.filter((index) => !gone(index)).at(-1) : undefined
  const out = new Set(
    kept === undefined ? dated.filter((i) => until !== undefined || gone(i)) : [kept],
  )
  return {
    text: join([
      ...list.filter((_, index) => !out.has(index)),
      kept === undefined ? entry : list[kept]!,
    ]),
    outcome: kept !== undefined ? 'moved' : out.size > 0 ? 'replaced' : 'added',
    until,
  }
}

function findLine(list: readonly string[], find: string): number {
  const needle = find.trim()
  if (needle === '') throw new MemoryRuleError('`find` is empty')
  const hits = list.flatMap((line, i) => (isMemoryFact(line) && line.includes(needle) ? [i] : []))
  if (hits.length === 0 && list.some((line) => line.includes(needle))) {
    throw new MemoryRuleError(
      'only a struck line or a line without a date contains that text; these commands change dated facts only',
    )
  }
  if (hits.length === 0)
    throw new MemoryRuleError('no memory entry contains that text; read the memory first')
  if (hits.length > 1) {
    throw new MemoryRuleError(
      `${hits.length} entries contain that text; quote more of the one you mean`,
    )
  }
  return hits[0]!
}

export function supersedeMemoryEntry(
  text: string,
  find: string,
  entry: string,
  date: string,
  clearUntil = false,
): string {
  const list = lines(text)
  const index = findLine(list, find)
  const oldUntil = untilOf(list[index]!)
  const replacement =
    !clearUntil && untilOf(entry) === undefined && oldUntil !== undefined
      ? `${entry} · until ${oldUntil}`
      : clearUntil
        ? entry.replace(UNTIL, '')
        : entry
  list.splice(
    index,
    1,
    `- ~~${list[index]!.slice(2).trimEnd()}~~ · superseded ${date}`,
    replacement,
  )
  return join(list)
}

export function removeMemoryEntry(text: string, find: string): { text: string; removed: string } {
  const list = lines(text)
  const index = findLine(list, find)
  const [removed] = list.splice(index, 1)
  return { text: join(list), removed: removed! }
}

function overBudget(list: readonly string[]): boolean {
  return list.length > MEMORY_MAX_LINES || bytesOf(join(list)) > MEMORY_MAX_BYTES
}

export const memoryOverBudget = (text: string): boolean => overBudget(lines(text))

export function fitMemoryBudget(
  text: string,
  keep: number | undefined,
  date: string,
): {
  text: string
  moved: string[]
  movedIndices: number[]
  kept: number | undefined
  over: boolean
} {
  type Row = { line: string; kept: boolean; index: number }
  const rows: Row[] = lines(text).map((line, index) => ({ line, index, kept: index === keep }))
  const moved: Row[] = []
  const movable = (row: Row): boolean => DATED.test(row.line) && !row.kept
  const linesOf = (list: readonly Row[]): string[] => list.map((row) => row.line)
  const over = overBudget(linesOf(rows.filter((row) => !movable(row))))
  const passes = [
    (row: Row) => movable(row) && STRUCK.test(row.line),
    (row: Row) => movable(row) && expired(row.line, date),
    movable,
  ]
  for (const pick of over ? [] : passes) {
    while (overBudget(linesOf(rows))) {
      const index = rows.findIndex(pick)
      if (index < 0) break
      moved.push(...rows.splice(index, 1))
    }
  }
  const at = rows.findIndex((row) => row.kept)
  if (at >= 0 && !loadsAt(linesOf(rows), at, date)) rows.push(...rows.splice(at, 1))
  const kept = rows.findIndex((row) => row.kept)
  return {
    text: join(linesOf(rows)),
    moved: linesOf(moved),
    movedIndices: moved.map((row) => row.index),
    kept: kept < 0 ? undefined : kept,
    over,
  }
}

export const archivedMemoryLine = (line: string, date: string): string => `${line} · moved ${date}`

export function archiveMemoryEntries(
  archive: string,
  moved: readonly string[],
  date: string,
): string {
  const header = lines(archive).length > 0 ? lines(archive) : ['# Archive', '']
  return join([...header, ...moved.map((line) => archivedMemoryLine(line, date))])
}

const ARCHIVE_ASIDE = new RegExp(`^${MEMORY_ARCHIVE}-(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?$`, 'i')

export const memoryArchiveAside = (date: string, n: number): string =>
  n === 1 ? `${MEMORY_ARCHIVE}-${date}` : `${MEMORY_ARCHIVE}-${date}-${n}`

export const memoryArchiveAsideDate = (name: string): string | undefined =>
  ARCHIVE_ASIDE.exec(name)?.[1]

export function topicName(value: string): string {
  const name = value.trim().replace(/\.md$/i, '')
  if (name.toLowerCase() === MEMORY_ARCHIVE)
    throw new MemoryRuleError('archive is reserved for older facts; choose another topic')
  if (name === '' || name.length > 80 || name.startsWith('.') || !/^[A-Za-z0-9 ._-]+$/.test(name)) {
    throw new MemoryRuleError('a topic is a short name of letters, digits, spaces, dots and dashes')
  }
  return name
}

export interface MemoryHit {
  file: string
  line: string
  date?: string
}

const STOPWORDS = new Set(
  "the and for are was were with that this what when where which who how why did does have has had you your our not but can will from into about there their them then than just any all its it's".split(
    ' ',
  ),
)

function queryWords(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}_.-]+/u)
        .map((word) => word.replace(/^[.-]+|[.-]+$/g, ''))
        .filter((word) => word.length >= 3 && !STOPWORDS.has(word)),
    ),
  ]
}

export function sinceDate(value: string, today: Date): string {
  const span = /^(\d{1,4})\s*([hdw])$/i.exec(value.trim())
  if (span !== null) {
    const unit = span[2]!.toLowerCase() as 'h' | 'd' | 'w'
    const hours = Number(span[1]) * { h: 1, d: 24, w: 24 * 7 }[unit]
    return memoryDate(new Date(today.getTime() - hours * 3_600_000))
  }
  const date = value.trim()
  if (dayOf(date) !== undefined) return date
  throw new MemoryRuleError('`since` is a date like 2026-10-01 or a span like 7d')
}

export function searchMemory(
  files: readonly { file: string; text: string }[],
  query: string,
  options: { since?: string; limit?: number } = {},
): MemoryHit[] {
  const words = queryWords(query)
  if (words.length === 0 && options.since === undefined) {
    throw new MemoryRuleError('the query needs a word of three letters or more')
  }
  const needed = words.length >= 4 ? 2 : words.length > 0 ? 1 : 0
  const hits: (MemoryHit & { score: number })[] = []
  for (const { file, text } of files) {
    for (const line of text.split('\n')) {
      if (line.trim() === '' || line.startsWith('# ')) continue
      const date = DATED.exec(line)?.[1]
      if (options.since !== undefined && (date === undefined || date < options.since)) continue
      const lower = line.toLowerCase()
      const score = words.filter((word) => lower.includes(word)).length
      if (score < needed) continue
      hits.push({ file, line, ...(date === undefined ? {} : { date }), score })
    }
  }
  return hits
    .sort((a, b) => b.score - a.score || (b.date ?? '').localeCompare(a.date ?? ''))
    .slice(0, options.limit ?? 20)
    .map(({ score: _score, ...hit }) => hit)
}

export interface MemoryLine {
  index: number
  text: string
  date?: string
  until?: string
  struck: boolean
}

export function memoryLines(text: string): MemoryLine[] {
  const out: MemoryLine[] = []
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim()
    if (line === '' || /^#{1,6}\s/.test(line)) return
    const struck = STRUCK.test(line)
    const date = DATED.exec(line)?.[1]
    const until = untilOf(line)
    const body = line.replace(UNTIL, '').replace(/^[-*]\s+/, '')
    const fact = (
      struck ? body.replace(/^~~/, '').replace(/~~(?= · superseded \d{4}-\d{2}-\d{2}|$)/, '') : body
    )
      .replace(/^\d{4}-\d{2}-\d{2} · /, '')
      .replace(/ · (?:superseded|moved) \d{4}-\d{2}-\d{2}.*$/, '')
      .trim()
    if (fact === '') return
    out.push({
      index,
      text: fact,
      struck,
      ...(date === undefined ? {} : { date }),
      ...(until === undefined ? {} : { until }),
    })
  })
  return out
}

export function withoutLine(text: string, index: number): string {
  const list = text.split('\n')
  list.splice(index, 1)
  return list.join('\n')
}

export function withLineEdited(text: string, index: number, fact: string, date: string): string {
  const list = text.split('\n')
  const old = list[index] ?? ''
  if (DATED.test(old.trim())) {
    list[index] = entryLine(fact, date, untilOf(old))
  } else {
    const clean = memoryFact(fact).text
    if (clean === '') throw new MemoryRuleError('the fact is empty')
    const until = untilOf(old.trim())
    list[index] =
      `${/^\s*[-*]\s+/.exec(old)?.[0] ?? '- '}${clean}${until === undefined ? '' : ` · until ${until}`}`
  }
  return list.join('\n')
}
