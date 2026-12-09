/**
 * Radar in one vault (docs/features/radar.md): every source swept on its own
 * clock and its answer merged into the state, triage started when messages
 * wait, attention read from the session transcripts, the focus block and the
 * day's plan, the ranked view and the week sent to the window on every
 * change, and the notices: the morning's first three, something urgent
 * handed to me, and a focus block's end.
 *
 * Radar suggests and explains; the person decides. Nothing here picks what
 * to work on, starts a block or ends one by itself: a block that runs out
 * asks how it went.
 *
 * No `electron` import: this runs under plain Node in the tests.
 */
import { randomUUID } from 'node:crypto'
import type { JsonFileStore } from '../../../main/plugin-api'
import {
  answerProposal,
  applyOverride,
  applyAfter,
  applyPlacement,
  applySweep,
  broughtBack,
  caseIds,
  sameWork,
  type OverrideChange,
} from '../shared/merge'
import { caseViews, withCaseFronts, type CaseFile, type CaseView } from '../shared/cases'
import { finishedCloses } from '../shared/progress'
import { EMPTY_CONFIG, projectOf, type RadarConfig } from '../shared/projects'
import { rank, viewItems, withWakes, type Item, type RadarView } from '../shared/rank'
import { flowStateOf, handedOff, type Evidence, type WorkflowState } from '../shared/workflow'
import {
  ACTIONS_KEPT,
  blockedText,
  blockerOf,
  printOf,
  receiptOf,
  receiptsOf,
  restorePrint,
  type Action,
  type Ask,
  type ItemPrint,
  type Receipt,
} from '../shared/receipts'
import { review, type Review } from '../shared/review'
import {
  signalIdOf,
  SOURCE_LABELS,
  type AttentionEvent,
  type Closed,
  type Correction,
  type DayPlan,
  type Focus,
  type FocusOutcome,
  type Proposal,
  type RadarState,
  type SourceHealth,
  type SourceId,
} from '../shared/signal'
import {
  closedLine,
  CLOSE_NOTES_KEPT,
  newCloses,
  notedLine,
  type CloseNote,
  type CloseWhy,
  type DoneLine,
} from '../shared/done-log'
import { mergeAttention } from './attention'
import type { Collector } from './collectors/types'
import type { Writing } from './task-writer'
import type { Triage, TriageStatus } from './triage'
import type { Flows } from './workflows'

/** How many sweeps a source may miss before it reads as stale. */
const STALE_AFTER = 3

/** How often attention is read. */
const ATTENTION_EVERY_MS = 2 * 60_000

/** A focus block's length when the person names none. */
const FOCUS_MINUTES = 50

const WEEK_MS = 7 * 24 * 60 * 60_000

/** The most closed items the window lists. */
const CLOSED_SHOWN = 30

/** How long before the next meeting a block ends by default. */
const MEETING_MARGIN_MS = 5 * 60_000

/** A source's place in the strip. */
export type SourceState = 'ok' | 'off' | 'failing' | 'stale' | 'pending'

export interface SourceRow {
  id: SourceId
  label: string
  state: SourceState
  health: SourceHealth
  sweeping: boolean
}

/** The focus block as the window shows it. */
export interface FocusView extends Focus {
  /** Its time is up and it waits for how it went. */
  over: boolean
  /** Urgent items that arrived since it started. */
  arrived: Item[]
}

/** What the window draws. */
export interface RadarPayload {
  view: RadarView
  sources: SourceRow[]
  triage: TriageStatus
  review: Review
  focus: FocusView | null
  /** Today's plan, as items, in the person's order; an item that went is
   *  left out. Null before a plan is made today. */
  today: Item[] | null
  /** What is wrong with `Radar/radar.yaml`. */
  configWarnings: string[]
  /** The person's own limit on projects at once (0: none). */
  projectLimit: number
  /** Open items a project may hold before it shows as too many (0: no
   *  limit). */
  projectItems: number
  /** The curator's suggestions that still apply, oldest first. */
  proposals: Proposal[]
  curator: TriageStatus & { at?: string }
  /** What closed in the last week, newest first. */
  closed: Closed[]
  /** The projects the projects file names, with or without open items. */
  projectNames: string[]
  /** Notes an agent is writing into tasks now. */
  writing: Writing[]
  /** The cases in `Radar/cases/`, those waiting on me first. */
  cases: CaseView[]
  /** The run that keeps the cases' ball and log current (`case-keeper.ts`). */
  keeper: TriageStatus & { at?: string }
}

export interface RadarDeps {
  store: JsonFileStore<RadarState>
  collectors: readonly Collector[]
  triage: Triage
  /** The curator, which runs when the items changed (`curator.ts`). */
  curator?: { kick(): void; status(): TriageStatus }
  /** The case keeper, which runs when a case's items changed; with a
   *  case's path, at once. */
  keeper?: { kick(path?: string): void; status(): TriageStatus }
  /** The case files, read fresh. */
  cases?(): Promise<CaseFile[]>
  now(): number
  emit(payload: RadarPayload): void
  notify(notice: { title: string; body: string }): void
  /** The hour after which the morning notice goes; below 0 for never. */
  morningHour(): Promise<number>
  /** The projects and people file, read fresh. */
  config?(): Promise<RadarConfig>
  projectLimit?(): Promise<number>
  projectItems?(): Promise<number>
  /** Reads the prompts written since (`attention.ts`). */
  attention?: {
    read(
      read: Readonly<Record<string, number>>,
      now: number,
    ): Promise<{
      events: AttentionEvent[]
      read: Record<string, number>
      more: boolean
      shipped: boolean
    }>
  }
  /** Notes being written into tasks (`task-writer.ts`). */
  writing?(): Writing[]
  /** Close an item as Done does, where it lives (`radar.done`): for an
   *  item whose Dash task was archived. */
  done?(itemId: string, reason: string): Promise<void>
  /** Adds lines to the vault's record of finished work (`shared/done-log.ts`). */
  logDone?(lines: DoneLine[]): Promise<void>
  /** The workflows: what Radar sees of each item's work, and its steps
   *  moved on after each sweep (`workflows.ts`). */
  flows?: Flows
  log(message: string): void
}

interface StartFocus {
  itemId?: string
  title?: string
  minutes?: number
}

export interface Radar {
  start(): void
  /** Sweep one source now, or all of them. */
  sweep(source?: SourceId): Promise<void>
  payload(): Promise<RadarPayload>
  override(itemId: string, change: OverrideChange): Promise<RadarPayload>
  startFocus(args: StartFocus): Promise<RadarPayload>
  endFocus(outcome: FocusOutcome, minutes?: number): Promise<RadarPayload>
  plan(ids: readonly string[]): Promise<RadarPayload>
  /** The person moved an item to a project ('' for none). */
  place(itemId: string, project: string): Promise<RadarPayload>
  /** The person's word on what an item waits for (`applyAfter`). */
  after(itemId: string, on: string[] | null): Promise<RadarPayload>
  /** A suggestion answered: gone, and if declined, not made again. */
  settle(key: string, declined: boolean): Promise<RadarPayload>
  /** Radar started a Dash task for an item, or sent it to one: the item
   *  shows its state, a guessed workflow is confirmed, and a hold on
   *  Radar's own starts is let go (`handedOff`). */
  linkDash(itemId: string, task: string): Promise<RadarPayload>
  /** Its Dash task is the item's no longer: the work went elsewhere. */
  unlinkDash(itemId: string): Promise<RadarPayload>
  /** What the person said as they closed an item (Close with a note): kept
   *  for the tidy-up and written into the record of finished work. */
  noteClose(item: Item, said: { why?: CloseWhy; note?: string }): Promise<void>
  /** Close items of Radar's own reading that later work settled (the
   *  tidy-up), each with its evidence and the item it goes on as. */
  overtaken(closes: readonly { item: Item; reason: string; into?: string }[]): Promise<RadarPayload>
  /** What an item is in Radar's own state now, to put back on undo; with
   *  its workflow step for a change to that. */
  print(itemId: string, keep?: { workflow?: boolean }): Promise<ItemPrint>
  /** The workflow step an item is at, as stored, and what Radar sees of
   *  its work now. */
  workflowOf(item: Item): Promise<{ state: WorkflowState | undefined; evidence: Evidence }>
  /** Change an item's workflow step: null takes it back to its default.
   *  `change` sees every item's workflow as stored, and may throw to write
   *  nothing (a step already started by an earlier click). */
  setWorkflow(
    itemId: string,
    change: (
      was: WorkflowState | undefined,
      all: Readonly<Record<string, WorkflowState>>,
    ) => WorkflowState | null,
  ): Promise<RadarPayload>
  /** Work Radar saw merged, closed as Radar's own close (reason Merged, the
   *  record saying by Radar), its Dash task `task` archived first when
   *  given; a receipt by Radar undoes both. `left` is the Dash task on the
   *  work's branch that stays open, the person's own session, kept on the
   *  record so closing it can be offered. Throws, nothing closed, when
   *  Dash refused. */
  finishFlow(
    item: Item,
    task: string | undefined,
    archive: (task: string) => Promise<void>,
    left?: string,
  ): Promise<void>
  /** Move every item's step on now, as after a sweep. */
  flowPass(): Promise<void>
  /** An item's title as Radar would show it, snoozed or not. */
  titleOf(itemId: string): Promise<string | undefined>
  /** The person's correction of an item, or null to take it back. */
  correct(itemId: string, correction: Correction | null): Promise<RadarPayload>
  /** Keep a receipt of a change (docs/features/radar.md, Receipts). */
  record(action: Omit<Action, 'id' | 'at'>): Promise<Receipt>
  /** The newest receipts, newest first, each saying when a later change
   *  blocks its undo (`blockedBy`). */
  receipts(limit: number): Promise<Receipt[]>
  action(id: string): Promise<Action | undefined>
  /** Why an action cannot be undone before a later one is, or undefined. */
  blockedBy(id: string): Promise<string | undefined>
  /** Put the item of an action back as it was before it, and mark the
   *  action undone. What it changed outside the state the caller undoes. */
  undo(id: string): Promise<RadarPayload>
  /** A question for the person, open until answered. */
  ask(ask: Omit<Ask, 'id' | 'at'>): Promise<Ask>
  answered(id: string): Promise<RadarPayload>
  /** Something outside a sweep changed (a verdict, triage's state). */
  changed(): void
  dispose(): void
}

/** A short id for a receipt or a question. */
const shortId = (): string => randomUUID().slice(0, 8)

/** The local date, `YYYY-MM-DD`. */
const localDate = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A source's state from its health: not tried yet, off, failing, stale
 *  or fine.
 *  @public kept for its test. */
export function stateOf(
  health: SourceHealth | undefined,
  everyMs: number,
  now: number,
): SourceState {
  if (health === undefined || health.tried === undefined) return 'pending'
  if (health.off !== undefined) return 'off'
  if (health.ok === undefined) return 'failing'
  if (now - Date.parse(health.ok) > STALE_AFTER * everyMs) return 'stale'
  return health.error === undefined ? 'ok' : 'failing'
}

/** Whether an item is something someone handed me that cannot wait. */
const handedUrgent = (i: Item): boolean =>
  i.tier === 1 && (i.source === 'discord' || i.source === 'mail' || i.kind === 'task')

const allItems = viewItems

export function createRadar(deps: RadarDeps): Radar {
  const timers = new Map<SourceId, ReturnType<typeof setTimeout>>()
  const running = new Set<SourceId>()
  let attentionTimer: ReturnType<typeof setTimeout> | null = null
  let focusTimer: { key: string; timer: ReturnType<typeof setTimeout> } | null = null
  let disposed = false
  let emitting: Promise<void> | null = null
  let again = false
  /** Items already told about, so a notice is never repeated. */
  let told: Set<string> | null = null

  const byId = new Map(deps.collectors.map((c) => [c.source, c]))
  const config = async (): Promise<RadarConfig> =>
    deps.config === undefined ? EMPTY_CONFIG : deps.config().catch(() => EMPTY_CONFIG)

  /** The ranked view, each item with its workflow step. */
  function ranking(state: RadarState, now: number, cfg: RadarConfig): RadarView {
    const plain = rank(state, now, cfg)
    if (deps.flows === undefined) return plain
    return rank(state, now, cfg, deps.flows.flows(allItems(plain), state))
  }

  async function payloadOf(state: RadarState): Promise<RadarPayload> {
    const now = deps.now()
    const cfg = await config()
    const ranked = ranking(state, now, cfg)
    const items = allItems(ranked)
    const byItem = new Map(items.map((i) => [i.id, i]))
    const files = deps.cases === undefined ? [] : await deps.cases()
    const cases = caseViews(files, items, state.closed)
    // A case knows whose turn it is where its items alone do not.
    const view = withCaseFronts(ranked, cases)
    const kept = new Set(files.map((f) => `case:${f.path}`))
    const inCases = new Set(files.flatMap((f) => f.items.map((l) => l.id)))
    const focus: FocusView | null =
      state.focus === null
        ? null
        : {
            ...state.focus,
            over: Date.parse(state.focus.until) <= now,
            arrived: view.now.filter(
              (i) => handedUrgent(i) && Date.parse(i.at) >= Date.parse(state.focus!.started),
            ),
          }
    const today =
      state.today?.date === localDate(now)
        ? state.today.ids.flatMap((id) => {
            const item = byItem.get(id)
            return item === undefined ? [] : [item]
          })
        : null
    return {
      view,
      sources: deps.collectors.map((c) => ({
        id: c.source,
        label: SOURCE_LABELS[c.source],
        state: stateOf(state.health[c.source], c.everyMs, now),
        health: state.health[c.source] ?? {},
        sweeping: running.has(c.source),
      })),
      triage: deps.triage.status(),
      curator: {
        ...(deps.curator?.status() ?? { state: 'idle' }),
        ...(state.curation.at === undefined ? {} : { at: state.curation.at }),
      },
      proposals: [
        ...state.curation.proposals
          .flatMap((p): Proposal[] => {
            if (p.kind === 'close') return byItem.get(p.id)?.version === p.version ? [p] : []
            if (p.kind === 'project')
              return cfg.projects.some((c) => c.name.toLowerCase() === p.name.toLowerCase())
                ? []
                : [p]
            if (kept.has(p.key)) return []
            // A suggested case holds only what is still open and in no case;
            // with less than two of those left it is no case.
            const left = p.items.filter((l) => byItem.has(l.id) && !inCases.has(l.id))
            return left.length < 2 ? [] : [{ ...p, items: left }]
          })
          // Two waiting cases for the same work show as the newer one.
          .filter(
            (p, n, all) =>
              p.kind !== 'case' ||
              !all.slice(n + 1).some((q) => q.kind === 'case' && sameWork(caseIds(p), caseIds(q))),
          ),
        // A Dash task its conversation says is finished, unless declined.
        ...finishedCloses(state, items).filter(
          (p) =>
            !state.curation.declined.includes(p.key) &&
            !state.curation.proposals.some((q) => q.key === p.key),
        ),
      ],
      cases,
      keeper: {
        ...(deps.keeper?.status() ?? { state: 'idle' }),
        ...(state.keptAt === undefined ? {} : { at: state.keptAt }),
      },
      closed: state.closed
        .filter((c) => now - Date.parse(c.at) < WEEK_MS)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, CLOSED_SHOWN),
      projectNames: cfg.projects.map((p) => p.name),
      writing: deps.writing?.() ?? [],
      review: review(state, cfg, now),
      focus,
      today,
      configWarnings: cfg.warnings,
      projectLimit: deps.projectLimit === undefined ? 0 : await deps.projectLimit(),
      projectItems: deps.projectItems === undefined ? 0 : await deps.projectItems(),
    }
  }

  /** The focus block's end, told once when its time is up. */
  function watchFocus(state: RadarState): void {
    const f = state.focus
    const key = f === null ? '' : `${f.started}|${f.until}`
    if (focusTimer?.key === key) return
    if (focusTimer !== null) clearTimeout(focusTimer.timer)
    focusTimer = null
    if (f === null) return
    const left = Date.parse(f.until) - deps.now()
    if (left <= 0) return
    focusTimer = {
      key,
      timer: setTimeout(() => {
        deps.notify({ title: 'Focus block over', body: `${f.title}: how did it go?` })
        changed()
      }, left),
    }
  }

  async function notices(state: RadarState, payload: RadarPayload): Promise<void> {
    const { view } = payload
    const now = deps.now()
    const urgent = view.now.filter(handedUrgent)
    if (told === null) {
      // What was there before Holi started is not news.
      told = new Set(urgent.map((i) => i.id))
    } else {
      for (const i of urgent) {
        if (told.has(i.id)) continue
        told.add(i.id)
        deps.notify({ title: `Urgent: ${i.title}`, body: i.reason })
      }
    }
    if (state.focus !== null) return
    const hour = await deps.morningHour()
    const today = localDate(now)
    if (hour < 0 || new Date(now).getHours() < hour || state.morningSent === today) return
    if (view.now.length === 0 && view.next.length === 0) return
    await deps.store.update((s) => ({ ...s, morningSent: today }))
    const first = (view.now.length > 0 ? view.now : view.next).slice(0, 3)
    deps.notify({
      title: payload.today === null ? 'Plan your day' : 'First up today',
      body: `${payload.today === null ? 'Radar suggests: ' : ''}${first.map((i) => i.title).join(' · ')}`,
    })
  }

  /** Send the window the state as it is, one send at a time. */
  function changed(): void {
    if (disposed) return
    if (emitting !== null) {
      again = true
      return
    }
    emitting = (async () => {
      try {
        const state = await deps.store.read()
        const payload = await payloadOf(state)
        deps.emit(payload)
        watchFocus(state)
        await notices(state, payload)
      } catch (e) {
        deps.log(`Radar could not update: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        emitting = null
        if (again) {
          again = false
          changed()
        }
      }
    })()
  }

  async function sweepOne(c: Collector): Promise<void> {
    if (running.has(c.source) || disposed) return
    running.add(c.source)
    const t = timers.get(c.source)
    if (t !== undefined) clearTimeout(t)
    changed()
    try {
      const before = await deps.store.read()
      const result = await c.sweep({
        previous: before.signals[c.source] ?? [],
        now: deps.now(),
        ...(before.cursors[c.source] === undefined ? {} : { cursor: before.cursors[c.source] }),
      })
      if (disposed) return
      if (!result.ok && 'error' in result) {
        deps.log(`Radar: ${SOURCE_LABELS[c.source]}: ${result.error}`)
      }
      const closes = await logged((s) => applySweep(s, c.source, result, deps.now()))
      if (c.source === 'dash' && result.ok) await closeArchived()
      deps.triage.kick()
      deps.curator?.kick()
      deps.keeper?.kick()
      await rereadCases(closes)
    } catch (e) {
      deps.log(`Radar: ${SOURCE_LABELS[c.source]}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      running.delete(c.source)
      if (!disposed)
        timers.set(
          c.source,
          setTimeout(() => void sweepOne(c), c.everyMs),
        )
      changed()
    }
    await flowPass()
  }

  /** Every item's workflow step moved on as far as what Radar sees takes
   *  it, and what it starts itself started (`workflows.ts`). */
  async function flowPass(): Promise<void> {
    if (deps.flows === undefined || disposed) return
    try {
      const state = await deps.store.read()
      if (await deps.flows.pass(allItems(rank(state, deps.now(), await config())))) changed()
    } catch (e) {
      deps.log(`Radar: workflows: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** An item whose Dash task was archived in Dash is done here too: closed
   *  as Done closes it, once per task. */
  async function closeArchived(): Promise<void> {
    if (deps.done === undefined) return
    const state = await deps.store.read()
    const gone = allItems(rank(state, deps.now(), await config())).filter(
      (i) => i.dash?.state === 'finished' && state.dashLinks[i.id]?.closed === undefined,
    )
    for (const item of gone) {
      try {
        await deps.done(item.id, 'Its Dash task was archived')
      } catch (e) {
        deps.log(
          `Radar: could not close ${item.title}: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
      const at = new Date(deps.now()).toISOString()
      // Marked tried either way, so a close that failed is not tried on
      // every sweep; the item still says Done in Dash for the person.
      await deps.store.update((s) => {
        const link = s.dashLinks[item.id]
        return link === undefined
          ? s
          : { ...s, dashLinks: { ...s.dashLinks, [item.id]: { ...link, closed: at } } }
      })
    }
  }

  async function readAttention(): Promise<void> {
    const reader = deps.attention
    if (reader === undefined || disposed) return
    let more = false
    try {
      const before = await deps.store.read()
      const now = deps.now()
      const pass = await reader.read(before.attentionRead, now)
      const { events, read } = pass
      more = pass.more
      // A merge, close or push in a session: GitHub and the branches now.
      if (pass.shipped) {
        for (const id of ['github', 'sessions'] as const) {
          const c = byId.get(id)
          if (c !== undefined) void sweepOne(c)
        }
      }
      await deps.store.update((s) => ({
        ...s,
        attention: mergeAttention(s.attention, events, now),
        attentionRead: read,
      }))
      if (events.length > 0) changed()
    } catch (e) {
      deps.log(`Radar: attention: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      // A first read goes in passes, a second apart.
      if (!disposed) {
        attentionTimer = setTimeout(() => void readAttention(), more ? 1_000 : ATTENTION_EVERY_MS)
      }
    }
  }

  /** Change the state, and add what the change closed, or brought back, to
   *  the record of finished work. Before the change the items are still
   *  there, so each line says what its item was. A snooze the change woke
   *  (the item it waited for closed, the person it waited for wrote) is
   *  marked woken in the same write. */
  async function logged(change: (s: RadarState) => RadarState): Promise<Closed[]> {
    let before: RadarState | undefined
    const after = await deps.store.update((s) => {
      before = s
      return withWakes(change(s), deps.now())
    })
    if (before === undefined) return []
    const was = before
    const closes = newCloses(was.closed, after.closed)
    if (deps.logDone === undefined) return closes
    const reopened = was.closed.filter(
      (c) => broughtBack(c) && !after.closed.some((a) => a.id === c.id && a.at === c.at),
    )
    // What a month's pruning drops is not brought back: only a person's
    // close that went while its override did.
    const back = reopened.filter(
      (c) => was.overrides[c.id] !== undefined && after.overrides[c.id] === undefined,
    )
    if (closes.length === 0 && back.length === 0) return closes
    const items = closes.length === 0 ? [] : allItems(rank(was, deps.now(), await config()))
    const at = new Date(deps.now()).toISOString()
    const lines: DoneLine[] = [
      ...closes.map((c) =>
        closedLine(
          c,
          items.find((i) => i.id === c.id),
        ),
      ),
      ...back.map((c): DoneLine => ({
        event: 'reopened',
        at,
        id: c.id,
        title: c.title,
        source: c.source,
      })),
    ]
    await deps.logDone(lines).catch((e: unknown) => {
      deps.log(`Radar: the record of finished work: ${e instanceof Error ? e.message : String(e)}`)
    })
    return closes
  }

  /** A case one of whose items a sweep closed is read again now: a mail I
   *  answered moves whose turn it is, and the keeper's earlier reading no
   *  longer holds (docs/features/radar.md, Cases). */
  async function rereadCases(closes: readonly Closed[]): Promise<void> {
    if (closes.length === 0 || deps.keeper === undefined || deps.cases === undefined) return
    const ids = new Set(closes.map((c) => c.id))
    const files = await deps.cases().catch(() => [])
    for (const f of files) {
      if (!f.done && f.items.some((l) => ids.has(l.id) || ids.has(signalIdOf(l.id))))
        deps.keeper.kick(f.path)
    }
  }

  async function update(change: (s: RadarState) => RadarState): Promise<RadarPayload> {
    await logged(change)
    changed()
    return payloadOf(await deps.store.read())
  }

  async function record(action: Omit<Action, 'id' | 'at'>): Promise<Receipt> {
    const kept: Action = { ...action, id: shortId(), at: new Date(deps.now()).toISOString() }
    await deps.store.update((s) => ({ ...s, actions: [...s.actions, kept].slice(-ACTIONS_KEPT) }))
    changed()
    return receiptOf(kept)
  }

  return {
    start() {
      // Spread the first sweeps, so opening a vault is not ten requests at once.
      deps.collectors.forEach((c, n) => {
        timers.set(
          c.source,
          setTimeout(() => void sweepOne(c), 1_000 + n * 1_500),
        )
      })
      attentionTimer = setTimeout(() => void readAttention(), 500)
      changed()
    },
    async sweep(source) {
      const list =
        source === undefined ? deps.collectors : [byId.get(source)].filter((c) => c !== undefined)
      await Promise.all(list.map((c) => sweepOne(c)))
    },
    payload: async () => payloadOf(await deps.store.read()),
    override: (itemId, change) => update((s) => applyOverride(s, itemId, change, deps.now())),
    async startFocus({ itemId, title, minutes }) {
      const state = await deps.store.read()
      const now = deps.now()
      const cfg = await config()
      const item =
        itemId === undefined
          ? undefined
          : allItems(rank(state, now, cfg)).find((i) => i.id === itemId)
      const name = item?.title ?? title?.trim()
      if (name === undefined || name === '') throw new Error('say what the block is for')
      let until = now + (minutes ?? FOCUS_MINUTES) * 60_000
      const meeting = state.nextMeeting === null ? null : Date.parse(state.nextMeeting.start)
      // A block the person did not size stops short of the next meeting.
      if (
        minutes === undefined &&
        meeting !== null &&
        meeting - MEETING_MARGIN_MS > now + 10 * 60_000
      ) {
        until = Math.min(until, meeting - MEETING_MARGIN_MS)
      }
      const project = item?.project ?? projectOf(cfg, { title: name }) ?? undefined
      const focus: Focus = {
        title: name,
        started: new Date(now).toISOString(),
        until: new Date(until).toISOString(),
        ...(item === undefined ? {} : { itemId: item.id }),
        ...(project === undefined ? {} : { project }),
      }
      return update((s) => ({ ...s, focus }))
    },
    async endFocus(outcome, minutes) {
      const now = deps.now()
      if (outcome === 'continue') {
        return update((s) =>
          s.focus === null
            ? s
            : {
                ...s,
                focus: {
                  ...s.focus,
                  until: new Date(
                    Math.max(now, Date.parse(s.focus.until)) + (minutes ?? 25) * 60_000,
                  ).toISOString(),
                },
              },
        )
      }
      return update((s) => {
        if (s.focus === null) return s
        // Stopped early, it ends now; answered after it ran out, at its end.
        const end = Math.min(now, Date.parse(s.focus.until))
        return {
          ...s,
          focus: null,
          focusLog: [
            ...s.focusLog.filter((f) => now - Date.parse(f.end) < 30 * 24 * 60 * 60_000),
            {
              title: s.focus.title,
              start: s.focus.started,
              end: new Date(end).toISOString(),
              outcome,
              ...(s.focus.project === undefined ? {} : { project: s.focus.project }),
            },
          ],
        }
      })
    },
    place: (itemId, project) => update((s) => applyPlacement(s, itemId, project)),
    after: (itemId, on) => update((s) => applyAfter(s, itemId, on)),
    settle: (key, declined) => update((s) => answerProposal(s, key, declined)),
    linkDash: (itemId, task) =>
      update((s) => {
        // Sent from Radar: a guessed workflow is the person's now, and what
        // was held is theirs to have go on.
        const w = s.workflows[itemId]
        const sent = w === undefined ? undefined : handedOff(w, deps.now())
        return {
          ...s,
          dashLinks: { ...s.dashLinks, [itemId]: { task, at: new Date(deps.now()).toISOString() } },
          ...(sent === undefined || sent === w
            ? {}
            : { workflows: { ...s.workflows, [itemId]: sent } }),
        }
      }),
    unlinkDash: (itemId) =>
      update((s) => {
        const { [itemId]: _gone, ...dashLinks } = s.dashLinks
        return { ...s, dashLinks }
      }),
    overtaken: (closes) =>
      update((s) =>
        closes.reduce(
          (state, c) =>
            applyOverride(
              state,
              c.item.id,
              {
                kind: 'done',
                version: c.item.version,
                title: c.item.title,
                source: c.item.source,
                reason: c.reason,
                settled: c.into === undefined ? {} : { into: c.into },
              },
              deps.now(),
            ),
          s,
        ),
      ),
    async noteClose(item, said) {
      const note: CloseNote = {
        id: item.id,
        title: item.title,
        source: item.source,
        kind: item.kind,
        at: new Date(deps.now()).toISOString(),
        ...(item.project === undefined ? {} : { project: item.project }),
        ...(said.why === undefined ? {} : { why: said.why }),
        ...(said.note === undefined ? {} : { note: said.note }),
      }
      await deps.store.update((s) => ({
        ...s,
        closeNotes: [note, ...s.closeNotes].slice(0, CLOSE_NOTES_KEPT),
      }))
      await deps.logDone?.([notedLine(note, item)]).catch((e: unknown) => {
        deps.log(
          `Radar: the record of finished work: ${e instanceof Error ? e.message : String(e)}`,
        )
      })
    },
    print: async (itemId, keep) => printOf(await deps.store.read(), itemId, keep),
    async workflowOf(item) {
      const state = await deps.store.read()
      return {
        state: flowStateOf(item, state.workflows[item.id]),
        evidence: deps.flows === undefined ? {} : deps.flows.evidence(item, state),
      }
    },
    setWorkflow: (itemId, change) =>
      update((s) => {
        const { [itemId]: was, ...rest } = s.workflows
        const next = change(was, s.workflows)
        return { ...s, workflows: next === null ? rest : { ...rest, [itemId]: next } }
      }),
    flowPass,
    async titleOf(itemId) {
      const state = await deps.store.read()
      // Unsnoozed for the look: a snoozed item is not in the view.
      const { [itemId]: _o, ...overrides } = state.overrides
      const items = allItems(rank({ ...state, overrides }, deps.now(), await config()))
      return items.find((i) => i.id === itemId)?.title
    },
    correct: (itemId, correction) =>
      update((s) => {
        const { [itemId]: _old, ...rest } = s.corrections
        return { ...s, corrections: correction === null ? rest : { ...rest, [itemId]: correction } }
      }),
    record,
    async finishFlow(item, task, archive, left) {
      const print = printOf(await deps.store.read(), item.id)
      const at = new Date(deps.now()).toISOString()
      const markLink = (closed: string | undefined) => (s: RadarState) => {
        const link = s.dashLinks[item.id]
        if (link === undefined) return s
        const { closed: _was, ...rest } = link
        return {
          ...s,
          dashLinks: {
            ...s.dashLinks,
            [item.id]: closed === undefined ? rest : { ...rest, closed },
          },
        }
      }
      if (task !== undefined) {
        // Marked first, so the task gone from Dash is not read as the
        // person archiving it there (`closeArchived`).
        const was = (await deps.store.read()).dashLinks[item.id]?.closed
        await deps.store.update(markLink(at))
        try {
          await archive(task)
        } catch (e) {
          await deps.store.update(markLink(was))
          throw e
        }
      }
      await logged((s) =>
        applyOverride(
          s,
          item.id,
          {
            kind: 'done',
            version: item.version,
            title: item.title,
            source: item.source,
            reason: 'Merged',
            settled: {},
            ...(left === undefined ? {} : { task: left }),
          },
          deps.now(),
        ),
      )
      await record({
        by: 'radar',
        verb: 'done',
        text: `Closed “${item.title}”: its pull request merged`,
        itemId: item.id,
        undoable: true,
        print,
        ...(task === undefined
          ? {}
          : { file: { kind: 'dash-restore' as const, itemId: item.id, task } }),
      })
    },
    receipts: async (limit) => receiptsOf((await deps.store.read()).actions, limit),
    action: async (id) => (await deps.store.read()).actions.find((a) => a.id === id),
    async blockedBy(id) {
      const later = blockerOf((await deps.store.read()).actions, id)
      return later === undefined ? undefined : blockedText(later)
    },
    undo: (id) =>
      update((s) => {
        const action = s.actions.find((a) => a.id === id)
        if (action === undefined || action.undone === true) return s
        const back = action.print === undefined ? s : restorePrint(s, action.print)
        return {
          ...back,
          actions: s.actions.map((a) => (a.id === id ? { ...a, undone: true } : a)),
        }
      }),
    async ask(question) {
      const kept: Ask = { ...question, id: shortId(), at: new Date(deps.now()).toISOString() }
      await deps.store.update((s) => ({ ...s, asks: [...s.asks, kept] }))
      changed()
      return kept
    },
    answered: (id) => update((s) => ({ ...s, asks: s.asks.filter((a) => a.id !== id) })),
    plan(ids) {
      const plan: DayPlan = { date: localDate(deps.now()), ids: [...new Set(ids)] }
      return update((s) => ({ ...s, today: plan }))
    },
    changed,
    dispose() {
      disposed = true
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      if (attentionTimer !== null) clearTimeout(attentionTimer)
      if (focusTimer !== null) clearTimeout(focusTimer.timer)
      deps.triage.dispose()
    },
  }
}
