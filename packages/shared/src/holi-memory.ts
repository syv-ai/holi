/**
 * Ported from MonoCode's `monoMemory.ts` (MIT, Copyright (c) 2026 Nick; see
 * apps/desktop/src/plugins/holis/NOTICE.md).
 */

import { replaceSecrets } from './secrets'

export const MEMORY_MAX_LINES = 200
export const MEMORY_MAX_BYTES = 24 * 1024

export const MEMORY_ENTRY_MAX = 1000

export const MEMORY_FILE = 'MEMORY.md'
export const MEMORY_TOPICS_DIR = 'memory'
export const MEMORY_ARCHIVE = 'archive'

export class MemoryRuleError extends Error {}

const DATED = /^- (?:~~)?(\d{4}-\d{2}-\d{2}) · /
const LIVE = /^- \d{4}-\d{2}-\d{2} · /
const STRUCK = /^- ~~/
const UNTIL = / · until (\d{4}-\d{2}-\d{2})\s*$/
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

export const isStruckMemoryLine = (line: string): boolean => STRUCK.test(line)

function isDay(value: string): boolean {
  const [year, month, day] = (DAY.exec(value) ?? []).slice(1).map(Number)
  if (year === undefined || month === undefined || day === undefined) return false
  const at = new Date(Date.UTC(year, month - 1, day))
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day
}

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

function redact(text: string, kept: (start: number, end: number) => boolean): string {
  let offset = 0
  return text
    .split(MARKED)
    .map((part, index) => {
      const from = offset
      offset += part.length
      if (index % 2 === 1) return part
      return replaceSecrets(part, (secret, start) =>
        kept(from + start, from + start + secret.length) ? secret : markOf(secret),
      )
    })
    .join('')
}

export function redactSecrets(text: string): string {
  return redact(text, () => false)
}

export function redactAddedLines(text: string, before: string): string {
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
  return redact(text, (start, end) => {
    for (let line = lineOf(start); line <= lineOf(end - 1); line++) {
      if (!onDisk[line]) return false
    }
    return true
  })
}

function entryLine(fact: string, date: string, until?: string): string {
  const text = redactSecrets(fact).replace(/\s+/g, ' ').trim()
  if (text === '') throw new MemoryRuleError('the fact is empty')
  if (text.length > MEMORY_ENTRY_MAX) {
    throw new MemoryRuleError(`a fact is at most ${MEMORY_ENTRY_MAX} characters`)
  }
  return `- ${date} · ${text}${until === undefined ? '' : ` · until ${until}`}`
}

export function memoryEntry(fact: string, date: string, until?: string): string {
  const line = entryLine(fact, date, until)
  const ends = until ?? untilOf(line)
  if (ends !== undefined && (!isDay(ends) || ends < date)) {
    throw new MemoryRuleError('`until` is a day on the calendar, today or later, like 2026-10-31')
  }
  return line
}

function lines(text: string): string[] {
  return text.trim() === '' ? [] : text.replace(/\s+$/, '').split('\n')
}

function join(list: readonly string[]): string {
  return list.length === 0 ? '' : `${list.join('\n')}\n`
}

function factOf(line: string): string {
  return line.replace(DATED, '').replace(/^- /, '').replace(UNTIL, '').trim()
}

export function addMemoryEntry(
  text: string,
  entry: string,
): { text: string; added: boolean; replaced: boolean } {
  const list = lines(text)
  const fact = factOf(entry)
  const until = untilOf(entry)
  const same = list.filter((line) => !isStruckMemoryLine(line) && factOf(line) === fact)
  if (same.some((line) => untilOf(line) === until)) {
    return { text: join(list), added: false, replaced: false }
  }
  const old = new Set(same.filter((line) => LIVE.test(line)))
  return {
    text: join([...list.filter((line) => !old.has(line)), entry]),
    added: true,
    replaced: old.size > 0,
  }
}

function findLine(list: readonly string[], find: string): number {
  const needle = find.trim()
  if (needle === '') throw new MemoryRuleError('`find` is empty')
  const hits = list.flatMap((line, i) => (LIVE.test(line) && line.includes(needle) ? [i] : []))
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
): string {
  const list = lines(text)
  const index = findLine(list, find)
  list.splice(index, 1, `- ~~${list[index]!.slice(2)}~~ · superseded ${date}`, entry)
  return join(list)
}

export function removeMemoryEntry(text: string, find: string): { text: string; removed: string } {
  const list = lines(text)
  const index = findLine(list, find)
  const [removed] = list.splice(index, 1)
  return { text: join(list), removed: removed! }
}

const bytesOf = (text: string): number => new TextEncoder().encode(text).length

function overBudget(list: readonly string[]): boolean {
  return list.length > MEMORY_MAX_LINES || bytesOf(join(list)) > MEMORY_MAX_BYTES
}

export function fitMemoryBudget(
  text: string,
  keep: number | undefined,
  date: string,
): { text: string; moved: string[]; kept: number | undefined } {
  type Row = { line: string; kept: boolean }
  const rows: Row[] = lines(text).map((line, index) => ({ line, kept: index === keep }))
  const moved: string[] = []
  const movable = (row: Row): boolean => DATED.test(row.line) && !row.kept
  const passes = [
    (row: Row) => movable(row) && isStruckMemoryLine(row.line),
    (row: Row) => movable(row) && expired(row.line, date),
    movable,
  ]
  for (const pick of passes) {
    while (overBudget(rows.map((row) => row.line))) {
      const index = rows.findIndex(pick)
      if (index < 0) break
      moved.push(...rows.splice(index, 1).map((row) => row.line))
    }
  }
  const kept = rows.findIndex((row) => row.kept)
  return { text: join(rows.map((row) => row.line)), moved, kept: kept < 0 ? undefined : kept }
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

export function loadedMemory(text: string, date: string): { text: string; dropped: number } {
  const list = lines(text).filter((line) => !expired(line, date))
  let from = list.length
  let bytes = 0
  while (from > 0 && list.length - from < MEMORY_MAX_LINES) {
    bytes += bytesOf(list[from - 1]!) + 1
    if (bytes > MEMORY_MAX_BYTES) break
    from--
  }
  return { text: join(list.slice(from)), dropped: from }
}

const ARCHIVE_ASIDE = new RegExp(`^${MEMORY_ARCHIVE}-(\\d{4}-\\d{2}-\\d{2})(?:-\\d+)?$`, 'i')

export const memoryArchiveAside = (date: string, n: number): string =>
  n === 1 ? `${MEMORY_ARCHIVE}-${date}` : `${MEMORY_ARCHIVE}-${date}-${n}`

export const memoryArchiveAsideDate = (name: string): string | undefined =>
  ARCHIVE_ASIDE.exec(name)?.[1]

export function topicName(value: string): string {
  const name = value.trim().replace(/\.md$/i, '')
  if (
    name === '' ||
    name.length > 80 ||
    name.startsWith('.') ||
    name.toLowerCase() === MEMORY_ARCHIVE ||
    !/^[A-Za-z0-9 ._-]+$/.test(name)
  ) {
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim()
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
    const struck = isStruckMemoryLine(line)
    const date = DATED.exec(line)?.[1]
    const until = untilOf(line)
    const body = line.replace(/^[-*]\s+/, '')
    const fact = (
      struck ? body.replace(/^~~/, '').replace(/~~(?= · superseded \d{4}-\d{2}-\d{2}|$)/, '') : body
    )
      .replace(/^\d{4}-\d{2}-\d{2} · /, '')
      .replace(UNTIL, '')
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
    const clean = redactSecrets(fact).replace(/\s+/g, ' ').trim()
    if (clean === '') throw new MemoryRuleError('the fact is empty')
    list[index] = `${/^\s*[-*]\s+/.exec(old)?.[0] ?? '- '}${clean}`
  }
  return list.join('\n')
}
