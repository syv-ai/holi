/**
 * How Radar's state changes (docs/features/radar.md): a sweep replaces what
 * one source said, a verdict lands, the person says something about an item.
 * Pure: main reads the state, applies one of these and writes it back.
 */
import { casePathFor } from './cases'
import type { Curation as CuratorAnswer } from './curate'
import type { RadarConfig } from './projects'
import type { Item } from './rank'
import type {
  Closed,
  DeclinedCase,
  NextMeeting,
  Proposal,
  Override,
  PastMeeting,
  RadarState,
  Signal,
  SourceId,
  Verdict,
  WaitFor,
} from './signal'
import { signalIdOf } from './signal'

/** How long the person's word on an item outlives the item, in case it
 *  comes back (a pull request reopened). */
const OVERRIDE_KEEP_MS = 30 * 24 * 60 * 60_000

/** How long what closed is remembered: the week review looks back a week. */
const CLOSED_KEEP_MS = 30 * 24 * 60 * 60_000

/** What went between two sweeps of a source: closed, unless it was a
 *  message that asked nothing. */
function closedBetween(
  before: readonly Signal[],
  after: readonly Signal[],
  state: RadarState,
  at: string,
): Closed[] {
  const still = new Set(after.map((s) => s.id))
  // Closed already since it last changed (by the person, or an earlier
  // sweep): counted then. A thread answered, written to again and answered
  // again closes again.
  const counted = (s: Signal) =>
    state.closed.some((c) => c.id === s.id && !(Date.parse(c.at) < Date.parse(s.at)))
  return before
    .filter((s) => !still.has(s.id) && !counted(s))
    .filter((s) => s.kind !== 'message' || (state.verdicts[s.id]?.asks.length ?? 0) > 0)
    .map((s) => ({ id: s.id, title: s.title, source: s.source, at }))
}

const keepClosed = (list: readonly Closed[], now: number): Closed[] =>
  list.filter((c) => now - Date.parse(c.at) < CLOSED_KEEP_MS).slice(-500)

/** What a source's sweep answered. */
export type SweepResult =
  | {
      ok: true
      signals: Signal[]
      cursor?: string
      /** The calendar's: the next meeting I am in, or null for none. */
      nextMeeting?: NextMeeting | null
      /** The calendar's: the meetings of the week behind. */
      meetings?: PastMeeting[]
    }
  /** Not set up here: nothing to say, and not a failure. */
  | { ok: false; off: string }
  | { ok: false; error: string }

/** Drop what belongs to signals no source reports any more. */
function prune(state: RadarState, now: number): RadarState {
  const live = new Map<string, Signal>()
  for (const s of Object.values(state.signals).flat()) live.set(s.id, s)
  const verdicts = Object.fromEntries(Object.entries(state.verdicts).filter(([id]) => live.has(id)))
  const triageTries = Object.fromEntries(
    Object.entries(state.triageTries).filter(([key]) => {
      const at = key.lastIndexOf('@')
      return live.get(key.slice(0, at))?.version === key.slice(at + 1)
    }),
  )
  // The person's word on an item outlives it a month, in case it comes back.
  const kept = (id: string, at: string): boolean =>
    live.has(signalIdOf(id)) || now - Date.parse(at) < OVERRIDE_KEEP_MS
  const overrides = Object.fromEntries(
    Object.entries(state.overrides).filter(([id, o]) => kept(id, o.at)),
  )
  const corrections = Object.fromEntries(
    Object.entries(state.corrections).filter(([id, c]) => kept(id, c.at)),
  )
  // A question about no one item stands until it is answered.
  const asks = state.asks.filter((a) => a.itemId === undefined || kept(a.itemId, a.at))
  // A step outlives its item as the person's word does: it may come back.
  const workflows = Object.fromEntries(
    Object.entries(state.workflows).filter(([id, w]) =>
      kept(id, w.history.at(-1)?.at ?? w.steered?.at ?? new Date(0).toISOString()),
    ),
  )
  return { ...state, verdicts, triageTries, overrides, corrections, asks, workflows }
}

/** A message's text is kept only until triage has read that version. */
/** Triage has read this signal as it stands: its version, the way it was read. */
const readAsIs = (s: Signal, v: Verdict | undefined): boolean =>
  v?.version === s.version && v.read === s.read

function dropRead(signals: Signal[], verdicts: Record<string, Verdict>): Signal[] {
  return signals.map((s) => {
    if (s.text === undefined || !readAsIs(s, verdicts[s.id])) return s
    const { text: _text, ...rest } = s
    return rest
  })
}

export function applySweep(
  state: RadarState,
  source: SourceId,
  result: SweepResult,
  now: number,
): RadarState {
  const at = new Date(now).toISOString()
  if (!result.ok) {
    if ('off' in result) {
      const { [source]: _gone, ...signals } = state.signals
      return prune(
        {
          ...state,
          ...(source === 'calendar' ? { nextMeeting: null } : {}),
          signals,
          health: { ...state.health, [source]: { off: result.off, tried: at } },
        },
        now,
      )
    }
    const before = state.health[source] ?? {}
    return {
      ...state,
      health: {
        ...state.health,
        [source]: {
          ...(before.ok === undefined ? {} : { ok: before.ok }),
          tried: at,
          error: result.error,
        },
      },
    }
  }
  const cursors =
    result.cursor === undefined ? state.cursors : { ...state.cursors, [source]: result.cursor }
  const fresh = closedBetween(state.signals[source] ?? [], result.signals, state, at)
  const again = new Set(fresh.map((c) => c.id))
  // A close again replaces Radar's own earlier one; the person's stays.
  const closed = keepClosed(
    [...state.closed.filter((c) => !again.has(c.id) || broughtBack(c)), ...fresh],
    now,
  )
  return prune(
    {
      ...state,
      closed,
      ...(result.nextMeeting === undefined ? {} : { nextMeeting: result.nextMeeting }),
      ...(result.meetings === undefined ? {} : { meetings: result.meetings }),
      cursors,
      signals: { ...state.signals, [source]: dropRead(result.signals, state.verdicts) },
      health: { ...state.health, [source]: { ok: at, tried: at } },
    },
    now,
  )
}

/** Triage's verdict on one signal, for the version it read. */
export function applyVerdict(state: RadarState, id: string, verdict: Verdict): RadarState {
  const signal = Object.values(state.signals)
    .flat()
    .find((s) => s.id === id)
  if (signal === undefined || signal.version !== verdict.version) return state
  const read = signal.read === undefined ? {} : { read: signal.read }
  const verdicts = { ...state.verdicts, [id]: { ...verdict, ...read } }
  const signals = Object.fromEntries(
    Object.entries(state.signals).map(([source, list]) => [source, dropRead(list ?? [], verdicts)]),
  ) as RadarState['signals']
  return { ...state, verdicts, signals }
}

/** One more try at triage for these signal versions, unanswered. */
export function countTries(state: RadarState, keys: readonly string[]): RadarState {
  const triageTries = { ...state.triageTries }
  for (const key of keys) triageTries[key] = (triageTries[key] ?? 0) + 1
  return { ...state, triageTries }
}

/** Every message triage gave up on gets its tries back, for the person's
 *  "read them again". */
export function freshTries(state: RadarState): RadarState {
  return { ...state, triageTries: {} }
}

export type OverrideChange =
  | {
      kind: 'done'
      version: string
      title?: string
      source?: Signal['source']
      /** Why, when the person said yes to the curator's suggestion, or
       *  later work settled it. */
      reason?: string
      /** Radar closes it itself: later work settled it, going on as
       *  `into` when that is given. */
      settled?: { into?: string }
      /** The Dash task left open on merged work's branch (`Closed.task`). */
      task?: string
    }
  | { kind: 'snooze'; until: string }
  /** Snoozed until something happens rather than until a time. */
  | { kind: 'wait'; on: WaitFor }
  /** Back now from a snooze of either kind. */
  | { kind: 'wake' }
  | { kind: 'drop' }
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'restore' }

/** A close the person can undo: theirs, or Radar's own. */
export const broughtBack = (c: Closed): boolean => c.byPerson === true || c.byRadar === true

export function applyOverride(
  state: RadarState,
  itemId: string,
  change: OverrideChange,
  now: number,
): RadarState {
  const at = new Date(now).toISOString()
  const before: Override = state.overrides[itemId] ?? { at }
  let closed = state.closed
  let next: Override | null
  switch (change.kind) {
    case 'done':
      next = { ...before, doneVersion: change.version, at }
      if (change.title !== undefined && change.source !== undefined) {
        closed = keepClosed(
          [
            ...closed,
            {
              id: itemId,
              title: change.title,
              source: change.source,
              at,
              ...(change.settled === undefined
                ? { byPerson: true as const }
                : {
                    byRadar: true as const,
                    ...(change.settled.into === undefined ? {} : { into: change.settled.into }),
                  }),
              ...(change.reason === undefined ? {} : { reason: change.reason }),
              ...(change.task === undefined ? {} : { task: change.task }),
            },
          ],
          now,
        )
      }
      break
    case 'snooze': {
      const { waitFor: _w, woke: _k, ...rest } = before
      next = { ...rest, snoozedUntil: change.until, at }
      break
    }
    case 'wait': {
      const { snoozedUntil: _s, woke: _k, ...rest } = before
      next = { ...rest, waitFor: change.on, at }
      break
    }
    case 'wake': {
      const { snoozedUntil: _s, waitFor: _w, woke: _k, ...rest } = before
      next = { ...rest, at }
      break
    }
    case 'drop':
      next = { ...before, dropped: true, at }
      break
    case 'pin': {
      const { pinned: _p, ...rest } = before
      next = change.pinned ? { ...rest, pinned: true, at } : { ...rest, at }
      break
    }
    case 'restore':
      next = null
      // Back on the list: it did not get done.
      closed = closed.filter((c) => !(c.id === itemId && broughtBack(c)))
      break
  }
  const { [itemId]: _old, ...others } = state.overrides
  return { ...state, closed, overrides: next === null ? others : { ...others, [itemId]: next } }
}

/** The signals triage still has to read: a message whose version has no
 *  verdict, and which has tries left. */
export function triageQueue(state: RadarState, maxTries: number): Signal[] {
  return Object.values(state.signals)
    .flat()
    .filter(
      (s) =>
        s.kind === 'message' &&
        s.text !== undefined &&
        !readAsIs(s, state.verdicts[s.id]) &&
        (state.triageTries[`${s.id}@${s.version}`] ?? 0) < maxTries,
    )
}

/** The most suggestions kept waiting at once. */
const PROPOSALS_KEPT = 30
const DECLINED_KEPT = 500
const DECLINED_CASES_KEPT = 100

/** Whether half or more of `items` come from the messages, conversations
 *  and tasks `of` comes from. An item's asks are read again under new
 *  numbers, so its message is what counts. */
function mostlyOf(items: readonly string[], of: readonly string[]): boolean {
  const theirs = new Set(of.map(signalIdOf))
  return items.filter((id) => theirs.has(signalIdOf(id))).length * 2 >= items.length
}

/** Whether two suggested cases are the same work under two titles: either
 *  is mostly made of the other's. */
export const sameWork = (a: readonly string[], b: readonly string[]): boolean =>
  mostlyOf(a, b) || mostlyOf(b, a)

/** A suggested case's item ids; none for another suggestion. */
export const caseIds = (p: Proposal): string[] =>
  p.kind === 'case' ? p.items.map((i) => i.id) : []

/** Whether a suggested case is one the person said no to under another
 *  title: mostly made of one they declined. */
const declinedAgain = (items: readonly string[], declinedCases: readonly DeclinedCase[]): boolean =>
  declinedCases.some((d) => mostlyOf(items, d.items))

/** The cases the person said no to, as the curator is told them: by title,
 *  and with what they were made of when Radar kept that. */
export function declinedCaseLines(
  curation: RadarState['curation'],
  titleOf: (id: string) => string | undefined,
): string[] {
  const withItems = new Set(curation.declinedCases.map((d) => `case:${casePathFor(d.title)}`))
  const bare = curation.declined
    .filter((k) => k.startsWith('case:') && !withItems.has(k))
    .map((k) =>
      k
        .replace(/^case:.*\//, '')
        .replace(/\.md$/, '')
        .replace(/-/g, ' '),
    )
  return [
    ...bare,
    ...curation.declinedCases.map((d) => {
      const titles = d.items.flatMap((id) => {
        const t = titleOf(id)
        return t === undefined ? [] : [t]
      })
      return titles.length === 0 ? d.title : `${d.title} (${titles.join('; ')})`
    }),
  ]
}

/**
 * The curator's answer, over the items it was given: their projects replace
 * what it said of them before, and its suggestions join those still waiting,
 * leaving out what the person declined and projects the file already names.
 */
export function applyCuration(
  state: RadarState,
  answer: CuratorAnswer,
  items: readonly Item[],
  config: RadarConfig,
  now: number,
): RadarState {
  const at = new Date(now).toISOString()
  const given = new Set(items.map((i) => i.id))
  const byId = new Map(items.map((i) => [i.id, i]))
  const declined = new Set(state.curation.declined)
  const named = new Set(config.projects.map((p) => p.name.toLowerCase()))
  // What this answer closes is no part of a case it suggests.
  const closing = new Set(answer.close.map((c) => c.item))
  const assign = Object.fromEntries(
    Object.entries(state.curation.assign).filter(([id]) => !given.has(id)),
  )
  Object.assign(assign, answer.assign)
  // The order it gave the items it read replaces what it said of them.
  const after = Object.fromEntries(
    Object.entries(state.curation.after).filter(([id]) => !given.has(id)),
  )
  Object.assign(after, answer.after ?? {})
  const fresh: Proposal[] = [
    ...answer.projects.map((p): Proposal => ({
      kind: 'project',
      key: `project:${p.name.toLowerCase()}`,
      name: p.name,
      repos: p.repos,
      mail: p.mail,
      keywords: p.keywords,
      reason: p.reason,
      at,
    })),
    ...answer.cases.flatMap((c): Proposal[] => {
      const ids = c.items.filter((id) => !closing.has(id))
      if (ids.length < 2 || declinedAgain(ids, state.curation.declinedCases)) return []
      return [
        {
          kind: 'case',
          key: `case:${casePathFor(c.title)}`,
          title: c.title,
          items: ids.map((id) => ({ id, title: byId.get(id)?.title ?? id })),
          steps: c.steps,
          summary: c.summary,
          reason: c.reason,
          at,
          ...(c.project === undefined ? {} : { project: c.project }),
        },
      ]
    }),
    ...answer.close.flatMap((c): Proposal[] => {
      const item = byId.get(c.item)
      return item === undefined
        ? []
        : [
            {
              kind: 'close',
              key: `close:${item.id}@${item.version}`,
              id: item.id,
              version: item.version,
              title: item.title,
              source: item.source,
              reason: c.reason,
              at,
            },
          ]
    }),
  ]
    .filter(
      (p) => !declined.has(p.key) && !(p.kind === 'project' && named.has(p.name.toLowerCase())),
    )
    // One case for one piece of work, however many titles the answer gave it.
    .filter(
      (p, n, all) =>
        p.kind !== 'case' ||
        !all.slice(0, n).some((q) => q.kind === 'case' && sameWork(caseIds(p), caseIds(q))),
    )
  const keys = new Set(fresh.map((p) => p.key))
  const freshCases = fresh.filter((p) => p.kind === 'case').map(caseIds)
  // A case suggested anew replaces a waiting one for the same work.
  const waiting = state.curation.proposals.filter(
    (p) =>
      !keys.has(p.key) &&
      !(p.kind === 'case' && freshCases.some((ids) => sameWork(caseIds(p), ids))),
  )
  const proposals = [...waiting, ...fresh].slice(-PROPOSALS_KEPT)
  return { ...state, curation: { ...state.curation, at, assign, after, proposals } }
}

/** A suggestion answered: gone from the list, and if declined, never made
 *  again; a case declined, not under another title either. */
export function answerProposal(state: RadarState, key: string, declined: boolean): RadarState {
  const p = state.curation.proposals.find((x) => x.key === key)
  return {
    ...state,
    curation: {
      ...state.curation,
      // A case answered takes the waiting ones for the same work with it.
      proposals: state.curation.proposals.filter(
        (x) =>
          x.key !== key &&
          !(p?.kind === 'case' && x.kind === 'case' && sameWork(caseIds(x), caseIds(p))),
      ),
      declined: declined
        ? [...state.curation.declined.filter((k) => k !== key), key].slice(-DECLINED_KEPT)
        : state.curation.declined,
      declinedCases:
        declined && p?.kind === 'case'
          ? [
              ...state.curation.declinedCases.filter((d) => d.title !== p.title),
              { title: p.title, items: p.items.map((i) => i.id) },
            ].slice(-DECLINED_CASES_KEPT)
          : state.curation.declinedCases,
    },
  }
}

/** The person put an item in a project ('' for none): it stays there
 *  whatever the projects file or the curator say. */
export function applyPlacement(state: RadarState, itemId: string, project: string): RadarState {
  return { ...state, placed: { ...state.placed, [itemId]: project } }
}

/** The person said what an item waits for: those items and no others
 *  (none: it waits for nothing), whatever its source or the curator say.
 *  `null` takes their word back, so Radar's reading stands again. */
export function applyAfter(state: RadarState, itemId: string, on: string[] | null): RadarState {
  const { [itemId]: _had, ...rest } = state.linked
  return { ...state, linked: on === null ? rest : { ...rest, [itemId]: on } }
}
