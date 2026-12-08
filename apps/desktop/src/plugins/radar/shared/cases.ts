/**
 * Cases (docs/features/radar.md, Cases): a larger piece of work that takes
 * many meetings, mails, tasks and agent runs over weeks, kept as one note in
 * the vault, `Radar/cases/<name>.md`, so it syncs and the person can read and
 * edit it like any other. Its frontmatter is Radar's (the items that belong
 * to it, and where the keeper last saw the ball); its body is the person's
 * as much as Radar's: what it is, what done means as a checklist, and a log.
 *
 * ```md
 * ---
 * case: open
 * project: Memoctopus
 * items:
 *   - id: mail:18c2…
 *     title: TaleTilTekst - login og rettighedsstyring
 * ball:
 *   on: them
 *   who: Brian
 *   from: me
 *   why: You sent the setup on 26 Nov; Brian checks it with Chris.
 *   since: 2026-11-26
 *   at: 2026-12-01T09:00:00.000Z
 * ---
 *
 * # Rollekatalog i Memoctopus
 *
 * What it is, in a few lines.
 *
 * ## Done when
 *
 * - [x] Login via Intra confirmed
 * - [ ] Roles mapped to the rollekatalog
 *
 * ## Log
 *
 * - 2026-11-24 · Brian → me: Asked whether login is only via Intra. · [Mail](mail:18c2…)
 * - 2026-11-26 · me → Brian: Sent the setup; he checks it with Chris.
 * ```
 *
 * A log line ends with where it took place, when the keeper could point to
 * it (`log-place.ts`).
 *
 * Whose turn it is (the ball) is worked out from rules first and the
 * keeper's reading second (`ballOf`). Pure and browser-safe.
 */
import { editYamlMapping, fileSlug, readYamlMapping } from '@holi/shared'
import { placeText, splitPlace, type LogPlace } from './log-place'
import { isBlocked, NEXT_SIZE, type Item, type RadarView } from './rank'
import { signalIdOf } from './signal'

export const CASES_FOLDER = 'Radar/cases'

export const isCasePath = (path: string): boolean =>
  path.startsWith(`${CASES_FOLDER}/`) && path.endsWith('.md')

/** Where a new case with this title is written. */
export const casePathFor = (title: string): string =>
  `${CASES_FOLDER}/${fileSlug(title, { fallback: 'case' })}.md`

/** Whose turn it is: mine, somebody else's (a person, or an agent at work),
 *  or nobody's (done, or nothing to go on). */
export type BallOn = 'me' | 'them' | 'none'

/** The ball as the keeper last read it, kept in the file: whose turn it is
 *  (`on`, and `who` when it is someone else's) and who passed it there
 *  (`from`: a name, or `me`). */
export interface KeptBall {
  on: BallOn
  who?: string
  from?: string
  why: string
  /** The date it went there, `YYYY-MM-DD`. */
  since?: string
  /** When the keeper wrote it, ISO. */
  at: string
}

interface CaseStep {
  text: string
  done: boolean
}

/** An item that belongs to the case: by id, and its title, so it reads in
 *  the file and still names it once it has closed. */
export interface CaseLink {
  id: string
  title: string
}

export interface CaseFile {
  path: string
  title: string
  project?: string
  done: boolean
  /** What it is, the lines under the title. */
  summary: string
  items: CaseLink[]
  ball?: KeptBall
  steps: CaseStep[]
  log: string[]
}

const DONE_WHEN = 'Done when'
const LOG = 'Log'
const BOX = /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/
const BULLET = /^\s*[-*+]\s+(.*)$/
const BALL_ON: readonly BallOn[] = ['me', 'them', 'none']

/** The frontmatter's YAML and the body, the body kept exactly as written. */
function split(text: string): { yaml: string; body: string } {
  const t = text.replace(/\r\n/g, '\n')
  if (!t.startsWith('---\n')) return { yaml: '', body: t }
  const end = t.indexOf('\n---', 3)
  if (end === -1) return { yaml: '', body: t }
  const after = t.indexOf('\n', end + 1)
  return { yaml: t.slice(4, end + 1), body: after === -1 ? '' : t.slice(after + 1) }
}

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined

function keptBall(v: unknown): KeptBall | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  const on = BALL_ON.find((b) => b === o['on'])
  const why = str(o['why'])
  // `yaml` reads an unquoted ISO instant as text, and a bare date too.
  const at = o['at'] instanceof Date ? o['at'].toISOString() : str(o['at'])
  if (on === undefined || why === undefined || at === undefined) return undefined
  const since = o['since'] instanceof Date ? o['since'].toISOString().slice(0, 10) : str(o['since'])
  const who = str(o['who'])
  const from = str(o['from'])
  return {
    on,
    why,
    at,
    ...(who === undefined ? {} : { who }),
    ...(from === undefined ? {} : { from }),
    ...(since === undefined ? {} : { since }),
  }
}

function links(v: unknown): CaseLink[] {
  if (!Array.isArray(v)) return []
  const out: CaseLink[] = []
  for (const x of v) {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>
    const id = typeof x === 'string' ? str(x) : str(o['id'])
    if (id === undefined || out.some((l) => l.id === id)) continue
    out.push({ id, title: str(o['title']) ?? id })
  }
  return out
}

/** Each `## ` section of the body by its heading, and the lines before the
 *  first. */
function sections(body: string): { head: string[]; by: Map<string, string[]> } {
  const head: string[] = []
  const by = new Map<string, string[]>()
  let at: string[] = head
  for (const line of body.split('\n')) {
    const h = /^##\s+(.+?)\s*$/.exec(line)
    if (h !== null) {
      at = []
      by.set(h[1]!.toLowerCase(), at)
      continue
    }
    at.push(line)
  }
  return { head, by }
}

/** A case file read; a field that is not there or wrong is left out. */
export function parseCase(path: string, text: string): CaseFile {
  const { yaml, body } = split(text)
  const fm = readYamlMapping(yaml) ?? {}
  const { head, by } = sections(body)
  const titleAt = head.findIndex((l) => /^#\s+\S/.test(l))
  const title =
    titleAt === -1
      ? path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
      : head[titleAt]!.replace(/^#\s+/, '').trim()
  const summary = head
    .slice(titleAt + 1)
    .join('\n')
    .trim()
  const steps = (by.get(DONE_WHEN.toLowerCase()) ?? []).flatMap((l) => {
    const m = BOX.exec(l)
    return m === null || m[2]!.trim() === '' ? [] : [{ text: m[2]!.trim(), done: m[1] !== ' ' }]
  })
  const log = (by.get(LOG.toLowerCase()) ?? []).flatMap((l) => {
    const m = BULLET.exec(l)
    return m === null || m[1]!.trim() === '' ? [] : [m[1]!.trim()]
  })
  const project = str(fm['project'])
  const ball = keptBall(fm['ball'])
  return {
    path,
    title,
    done: fm['case'] === 'done',
    summary,
    items: links(fm['items']),
    steps,
    log,
    ...(project === undefined ? {} : { project }),
    ...(ball === undefined ? {} : { ball }),
  }
}

/** A new case's file. */
export function newCaseText(c: {
  title: string
  project?: string
  summary: string
  items: readonly CaseLink[]
  steps: readonly string[]
  today: string
}): string {
  const yaml = editYamlMapping('', {
    case: 'open',
    project: c.project,
    items: c.items.map((i) => ({ id: i.id, title: i.title })),
  })
  return [
    '---',
    yaml.trimEnd(),
    '---',
    '',
    `# ${c.title}`,
    '',
    ...(c.summary === '' ? [] : [c.summary, '']),
    `## ${DONE_WHEN}`,
    '',
    ...(c.steps.length === 0 ? ['- [ ] '] : c.steps.map((s) => `- [ ] ${s}`)),
    '',
    `## ${LOG}`,
    '',
    `- ${c.today} · Case started from Radar's suggestion.`,
    '',
  ].join('\n')
}

/** What changes in a case: the keeper's reading, or the person's click. */
export interface CaseChange {
  add?: readonly CaseLink[]
  remove?: readonly string[]
  /** The ball as written, or null to take it out (an undone correction). */
  ball?: KeptBall | null
  /** Steps ticked or unticked, by their text. */
  tick?: readonly string[]
  untick?: readonly string[]
  /** Steps added to what done means. */
  steps?: readonly string[]
  /** Lines added to the log, each with its date (`YYYY-MM-DD`) and where
   *  it took place. */
  log?: readonly { date: string; text: string; place?: LogPlace }[]
  /** Places for lines already in the log that have none, by the line as
   *  written. */
  placed?: readonly { line: string; place: LogPlace }[]
  done?: boolean
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The lines of the section `name`, as [first line after its heading,
 *  end); null when the body has no such section. */
function range(lines: readonly string[], name: string): [number, number] | null {
  const start = lines.findIndex((l) => {
    const h = /^##\s+(.+?)\s*$/.exec(l)
    return h !== null && same(h[1]!, name)
  })
  if (start === -1) return null
  const next = lines.findIndex((l, i) => i > start && /^##\s+/.test(l))
  return [start + 1, next === -1 ? lines.length : next]
}

/** `lines` with `add` after the last non-blank line of section `name`, the
 *  section made at `before` (or the end) when missing. */
function addTo(lines: string[], name: string, add: readonly string[], before?: string): string[] {
  if (add.length === 0) return lines
  const r = range(lines, name)
  if (r === null) {
    const b = before === undefined ? null : range(lines, before)
    const at = b === null ? lines.length : b[0] - 1
    const tail = lines.slice(0, at)
    while (tail.length > 0 && tail[tail.length - 1]!.trim() === '') tail.pop()
    return [...tail, '', `## ${name}`, '', ...add, '', ...lines.slice(at)]
  }
  let last = r[1] - 1
  while (last >= r[0] && lines[last]!.trim() === '') last--
  const at = last < r[0] ? r[0] : last + 1
  const pad = last < r[0] && lines[r[0]]?.trim() !== '' ? [''] : []
  const out = [...lines.slice(0, at), ...pad, ...add, ...lines.slice(at)]
  // One blank line before the next heading.
  const end = at + pad.length + add.length
  if (end < out.length && out[end]!.trim() !== '') out.splice(end, 0, '')
  return out
}

/** The case file with `change` made, everything else (comments, the
 *  person's own lines) as it was. */
export function editCase(text: string, change: CaseChange): string {
  const { yaml, body } = split(text)
  const before = readYamlMapping(yaml) ?? {}
  const fm: Record<string, unknown> = {}
  if (change.done !== undefined) fm['case'] = change.done ? 'done' : 'open'
  if (change.add !== undefined || change.remove !== undefined) {
    const gone = new Set(change.remove ?? [])
    const kept = links(before['items']).filter((l) => !gone.has(l.id))
    for (const l of change.add ?? []) if (!kept.some((k) => k.id === l.id)) kept.push(l)
    fm['items'] = kept.map((l) => ({ id: l.id, title: l.title }))
  }
  // `undefined` takes the key out (`editYamlMapping`).
  if (change.ball !== undefined) fm['ball'] = change.ball === null ? undefined : { ...change.ball }
  const nextYaml = Object.keys(fm).length === 0 ? yaml : editYamlMapping(yaml, fm)

  let lines = body.split('\n')
  const flip = (texts: readonly string[] | undefined, to: boolean) => {
    if (texts === undefined || texts.length === 0) return
    const r = range(lines, DONE_WHEN)
    if (r === null) return
    for (let i = r[0]; i < r[1]; i++) {
      const m = BOX.exec(lines[i]!)
      if (m !== null && texts.some((t) => same(t, m[2]!))) {
        lines[i] = lines[i]!.replace(/\[( |x|X)\]/, to ? '[x]' : '[ ]')
      }
    }
  }
  flip(change.tick, true)
  flip(change.untick, false)
  const known = parseCase('', body).steps
  const fresh = (change.steps ?? []).filter((s) => !known.some((k) => same(k.text, s)))
  lines = addTo(
    lines,
    DONE_WHEN,
    fresh.map((s) => `- [ ] ${s}`),
    LOG,
  )
  const placed = change.placed ?? []
  const log = range(lines, LOG)
  if (log !== null && placed.length > 0) {
    for (let i = log[0]; i < log[1]; i++) {
      const m = BULLET.exec(lines[i]!)
      if (m === null) continue
      const line = m[1]!.trim()
      const p = placed.find((x) => x.line.trim() === line)
      if (p !== undefined && splitPlace(line).place === undefined) {
        lines[i] = `${lines[i]!.trimEnd()}${placeText(p.place)}`
      }
    }
  }
  lines = addTo(
    lines,
    LOG,
    (change.log ?? []).map(
      (l) => `- ${l.date} · ${l.text}${l.place === undefined ? '' : placeText(l.place)}`,
    ),
  )
  return `---\n${nextYaml.trimEnd()}\n---\n${lines.join('\n')}`
}

/** One line of a case's log. The keeper writes a pass of the ball as
 *  `<from> → <to>: <what>` (`me` for the person), so the log reads as where
 *  the ball has been; any other line is just what happened. Either may end
 *  with where it took place. */
export interface LogLine {
  date?: string
  from?: string
  to?: string
  text: string
  place?: LogPlace
}

export function logLine(line: string): LogLine {
  const d = /^(\d{4}-\d{2}-\d{2})\s+·\s+(.*)$/.exec(line)
  const date = d?.[1]
  const { text: rest, place } = splitPlace(d?.[2] ?? line)
  const h = /^(.+?)\s+(?:→|->)\s+(.+?):\s+(.+)$/.exec(rest)
  return {
    ...(date === undefined ? {} : { date }),
    ...(h === null ? { text: rest } : { from: h[1]!, to: h[2]!, text: h[3]! }),
    ...(place === undefined ? {} : { place }),
  }
}

/** Whose turn it is, and how Radar knows: from an open item (`rule`), from
 *  the keeper's reading (`keeper`), or not at all.
 *  @public exported for its test */
export interface Ball {
  on: BallOn
  who?: string
  /** Who passed it here: a name, or `me`. */
  from?: string
  why: string
  since?: string
  by: 'rule' | 'keeper' | 'unknown'
}

/** Whether an open item waits on me. Something I wait for (a reply, a
 *  review, an agent at work) is somebody else's turn, and what cannot move
 *  before another item is nobody's yet. */
export const waitsOnMe = (i: Item): boolean =>
  !isBlocked(i) &&
  i.stance !== 'waiting' &&
  !(i.dash !== undefined && (i.dash.state === 'working' || i.dash.state === 'starting'))

/** Where the person's own agents work: their conversations, sessions and
 *  Dash tasks move all day, and that alone moves no ball. */
const AGENT_SOURCES: ReadonlySet<Item['source']> = new Set(['chats', 'sessions', 'dash'])

/**
 * Whose turn it is in a case. The keeper read it after everything linked last
 * changed: its reading (it has read the mails and minutes). An agent of the
 * person's at work is no such change: the keeper reads that at its next run,
 * and the rules would only guess meanwhile. Else the rules, on the open items,
 * most pressing first: one that waits on me puts the ball with me, else one I
 * wait on puts it with them. A case done is nobody's.
 * @public exported for its test
 */
export function ballOf(
  c: CaseFile,
  open: readonly Item[],
  closed: readonly { at: string }[],
): Ball {
  if (c.done) return { on: 'none', why: 'Done', by: 'rule' }
  const latest = Math.max(
    -Infinity,
    ...open.filter((i) => !AGENT_SOURCES.has(i.source)).map((i) => Date.parse(i.at)),
    ...closed.map((x) => Date.parse(x.at)),
  )
  const kept = c.ball
  if (kept !== undefined && Date.parse(kept.at) >= latest) {
    return {
      on: kept.on,
      why: kept.why,
      by: 'keeper',
      ...(kept.who === undefined ? {} : { who: kept.who }),
      ...(kept.from === undefined ? {} : { from: kept.from }),
      ...(kept.since === undefined ? {} : { since: kept.since }),
    }
  }
  const mine = open.find(waitsOnMe)
  if (mine !== undefined) {
    return {
      on: 'me',
      why: `${mine.title}: ${mine.reason}`,
      since: mine.at.slice(0, 10),
      by: 'rule',
      ...(mine.who === undefined ? {} : { from: mine.who }),
    }
  }
  const theirs = open.find((i) => !isBlocked(i))
  if (theirs !== undefined) {
    const who = theirs.who ?? (theirs.dash !== undefined ? 'An agent in Dash' : undefined)
    return {
      on: 'them',
      why: `${theirs.title}: ${theirs.reason}`,
      since: theirs.at.slice(0, 10),
      by: 'rule',
      from: 'me',
      ...(who === undefined ? {} : { who }),
    }
  }
  return {
    on: 'none',
    why:
      kept === undefined
        ? 'Nothing linked is open, and the keeper has not read it yet.'
        : 'Something linked changed since the keeper last read it.',
    by: 'unknown',
  }
}

/** A case as the window draws it. */
export interface CaseView extends CaseFile {
  /** Whose turn it is now (`ballOf`). */
  turn: Ball
  /** When something in it last happened: an open item moved, one closed, or
   *  a line in its log. */
  updated?: string
  progress: { done: number; total: number }
  /** Its open items, in Radar's order. */
  open: Item[]
  /** Its items that are no longer open. */
  gone: CaseLink[]
}

/** A strand of a case: the item that can move now, and what comes after
 *  it, nearest first. */
export interface Thread {
  front: Item
  then: Item[]
}

/** How many of `open` wait for `id`, directly or through another of them. */
function unlockCount(open: readonly Item[], id: string): number {
  const reached = new Set<string>([id])
  for (let grew = true; grew;) {
    grew = false
    for (const i of open) {
      if (reached.has(i.id) || !(i.after ?? []).some((a) => reached.has(a.id))) continue
      reached.add(i.id)
      grew = true
    }
  }
  return reached.size - 1
}

/**
 * A case's open items as its strands (docs/features/radar.md, After): each
 * item that can move now with everything in the case that waits for it,
 * directly or through another, and `held`, what waits for something outside
 * the case. An item that waits for two strands stands under the first. The
 * strand whose front unlocks the most of the case comes first, then Radar's
 * order: of two steps free to take, the one a chain waits for goes before
 * the one nothing waits for.
 */
export function threadsOf(open: readonly Item[]): { threads: Thread[]; held: Item[] } {
  const free = open.filter((i) => !isBlocked(i))
  const unlocks = new Map(free.map((i) => [i.id, unlockCount(open, i.id)]))
  const threads = free
    .sort((a, b) => unlocks.get(b.id)! - unlocks.get(a.id)!)
    .map((front): Thread => ({ front, then: [] }))
  const placed = new Map(threads.map((t) => [t.front.id, t]))
  let left = open.filter(isBlocked)
  for (let grew = true; grew && left.length > 0;) {
    grew = false
    const next: Item[] = []
    for (const i of left) {
      const t = (i.after ?? []).map((a) => placed.get(a.id)).find((x) => x !== undefined)
      if (t === undefined) {
        next.push(i)
        continue
      }
      t.then.push(i)
      placed.set(i.id, t)
      grew = true
    }
    left = next
  }
  return { threads, held: left }
}

const ORDER: Readonly<Record<BallOn, number>> = { me: 0, them: 1, none: 2 }

/** The cases with their open items and their ball: open cases first, those
 *  that wait on me first among them. An item links by its own id or its
 *  message's. */
export function caseViews(
  files: readonly CaseFile[],
  items: readonly Item[],
  closed: readonly { id: string; at: string }[],
): CaseView[] {
  return files
    .map((c): CaseView => {
      const ids = new Set(c.items.map((l) => l.id))
      const open = items.filter((i) => ids.has(i.id) || ids.has(i.signalId))
      const openIds = new Set(open.flatMap((i) => [i.id, i.signalId]))
      const gone = c.items.filter((l) => !openIds.has(l.id))
      // What closed is a whole message when its asks went with it.
      const goneIds = new Set(gone.flatMap((l) => [l.id, signalIdOf(l.id)]))
      const projects = open.flatMap((i) => (i.project === undefined ? [] : [i.project]))
      const project = c.project ?? projects[0]
      const went = closed.filter((x) => goneIds.has(x.id))
      const updated = Math.max(
        -Infinity,
        ...open.map((i) => Date.parse(i.at)),
        ...went.map((x) => Date.parse(x.at)),
        ...c.log.flatMap((l) => {
          const date = logLine(l).date
          return date === undefined ? [] : [Date.parse(`${date}T12:00:00Z`)]
        }),
      )
      return {
        ...c,
        ...(project === undefined ? {} : { project }),
        turn: ballOf(c, open, went),
        ...(Number.isFinite(updated) ? { updated: new Date(updated).toISOString() } : {}),
        progress: { done: c.steps.filter((s) => s.done).length, total: c.steps.length },
        open,
        gone,
      }
    })
    .sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        ORDER[a.turn.on] - ORDER[b.turn.on] ||
        a.title.localeCompare(b.title),
    )
}

/**
 * Next up's case fronts (docs/features/radar.md, Next up): in every open case
 * whose turn is mine, the step that can move now and waits on me comes right
 * after Now, before the rest of Next, whatever its tier. A case knows whose
 * turn it is where an item alone does not (a reply owed with no due date
 * would sit among the leftovers), so its front is taken out of Next, Later or
 * the agent asks and put there, once, saying which case it moves. Next grows
 * to hold every front; what no longer fits goes first in Later.
 */
export function withCaseFronts(view: RadarView, cases: readonly CaseView[]): RadarView {
  const movable = new Set([...view.next, ...view.later, ...view.agentAsks].map((i) => i.id))
  const fronts = new Map<string, Item>()
  for (const c of cases) {
    if (c.done || c.turn.on !== 'me') continue
    const from =
      c.turn.from === undefined || c.turn.from === 'me' ? '' : `: ${c.turn.from} is waiting`
    for (const { front } of threadsOf(c.open).threads) {
      if (!movable.has(front.id) || fronts.has(front.id) || !waitsOnMe(front)) continue
      const { stale: _s, agentAsk: _a, ...item } = front
      fronts.set(front.id, { ...item, reason: `Your turn in ${c.title}${from}` })
    }
  }
  if (fronts.size === 0) return view
  const out = (list: readonly Item[]): Item[] => list.filter((i) => !fronts.has(i.id))
  const queue = [...fronts.values(), ...out(view.next)]
  const size = Math.max(NEXT_SIZE, fronts.size)
  return {
    ...view,
    next: queue.slice(0, size),
    later: [...queue.slice(size), ...out(view.later)],
    agentAsks: out(view.agentAsks),
  }
}
