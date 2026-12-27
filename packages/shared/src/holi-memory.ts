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

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,16384}?-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/dg

function redactPlain(
  text: string,
  offset: number,
  kept: (start: number, end: number) => boolean,
): string {
  let at = 0
  return text
    .split(MARKED)
    .map((part, index) => {
      const from = at
      at += part.length
      if (index % 2 === 1) return part
      return replaceSecrets(
        part,
        (secret, start) => {
          const original = text.slice(from + start, from + start + secret.length)
          return kept(offset + from + start, offset + from + start + secret.length)
            ? original
            : markOf(withoutHidden(original))
        },
        viewsOfHidden(part),
      )
    })
    .join('')
}

function redactKeyBlock(block: string): string {
  const begin = /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/
  const end = /-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/
  const parts = block.split(/(\r?\n)/)
  const first = parts.findIndex((part) => part.includes('-----BEGIN')) / 2
  const last = parts.findIndex((part) => part.includes('-----END')) / 2
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part
      const lineNumber = index / 2
      const prefix = /^(- (?:~~)?\d{4}-\d{2}-\d{2} · )/.exec(part)?.[0] ?? ''
      const body = part.slice(prefix.length)
      if (lineNumber === first) {
        const match = begin.exec(body)
        if (match !== null) {
          return (
            prefix + body.slice(0, match.index) + markOf(withoutHidden(body.slice(match.index)))
          )
        }
      }
      if (lineNumber === last) {
        const match = end.exec(body)
        if (match !== null) {
          const stop = match.index + match[0].length
          return prefix + markOf(withoutHidden(body.slice(0, stop))) + body.slice(stop)
        }
      }
      if (body !== '' && (prefix === '' || /^[A-Za-z0-9+/_=-]{20,}$/.test(body))) {
        return prefix + markOf(withoutHidden(body))
      }
      return part
    })
    .join('')
}

function redact(text: string, kept: (start: number, end: number) => boolean): string {
  let out = ''
  let offset = 0
  for (const match of text.matchAll(PRIVATE_KEY_BLOCK)) {
    const start = match.index!
    const block = match[0]
    const end = start + block.length
    out += redactPlain(text.slice(offset, start), offset, kept)
    out += kept(start, end) ? block : redactKeyBlock(block)
    offset = end
  }
  return out + redactPlain(text.slice(offset), offset, kept)
}

export function redactSecrets(text: string): string {
  return redact(text, () => false)
}

export function redactShownLines(text: string): string {
  const normalized = normalizeShownLineBreaks(text)
  return shownLines(redactSecrets(normalized))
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
  const result = redact(text, (start, end) => {
    for (let line = lineOf(start); line <= lineOf(end - 1); line++) {
      if (!onDisk[line]) return false
    }
    return true
  })
  if (result === text || withoutHidden(result) === result) return result
  const original = text.split('\n')
  return result
    .split('\n')
    .map((line, i) => (line === original[i] || !line.includes(MARK[0]) ? line : shownLines(line)))
    .join('\n')
}

function entryLine(fact: string, date: string, until?: string): string {
  const text = redactSecrets(fact.replace(/\s+/g, ' ').trim()).trim()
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
): { text: string; moved: string[]; kept: number | undefined; over: boolean } {
  type Row = { line: string; kept: boolean }
  const rows: Row[] = lines(text).map((line, index) => ({ line, kept: index === keep }))
  const moved: string[] = []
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
      moved.push(...linesOf(rows.splice(index, 1)))
    }
  }
  const at = rows.findIndex((row) => row.kept)
  if (at >= 0 && !loadsAt(linesOf(rows), at, date)) rows.push(...rows.splice(at, 1))
  const kept = rows.findIndex((row) => row.kept)
  return { text: join(linesOf(rows)), moved, kept: kept < 0 ? undefined : kept, over }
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
    const clean = redactSecrets(fact).replace(/\s+/g, ' ').trim()
    if (clean === '') throw new MemoryRuleError('the fact is empty')
    const until = untilOf(old.trim())
    list[index] =
      `${/^\s*[-*]\s+/.exec(old)?.[0] ?? '- '}${clean}${until === undefined ? '' : ` · until ${until}`}`
  }
  return list.join('\n')
}
