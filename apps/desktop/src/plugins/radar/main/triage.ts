/**
 * Radar's triage runs (docs/features/radar.md, Triage): a Claude Code
 * background session that reads a batch of fenced messages and answers with
 * `holi radar verdict`, the only command it is allowed. It has no file,
 * shell or web tools, so a hostile mail can at worst mis-sort itself. One
 * run at a time; a batch the run did not answer counts a try, and a message
 * with no tries left shows as unread rather than waiting forever.
 *
 * Claude Code only: the verdict comes back through `holi`, which a Codex job
 * cannot reach, and Pi has no allow list to hold it to the one command. On
 * another agent triage says so, and the messages show after the grace in
 * `rank.ts`, unread.
 */
import { CapabilityError } from '../../../main/plugin-api'
import { applyVerdict, countTries, freshTries, triageQueue } from '../shared/merge'
import { TRIAGE_TRIES } from '../shared/rank'
import type { RadarState, Signal } from '../shared/signal'
import { parseVerdicts, TRIAGE_BATCH, TRIAGE_SYSTEM, triagePrompt } from '../shared/triage'
import type { JsonFileStore } from '../../../main/plugin-api'

/** What the run may never use, whatever the vault's own rules allow: a
 *  deny beats an allow in every scope (the meeting scribe's list, with the
 *  shell denied by default since the run needs none of it). */
const TRIAGE_DENY = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  'NotebookEdit',
  'Read(//**)',
  'Edit(//**)',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task',
  'Monitor',
]

/** How long a run may take before its batch counts a try and it is stopped. */
const RUN_LIMIT_MS = 5 * 60_000

/** The least time between two runs, so a burst of messages is one batch. */
const RUN_GAP_MS = 60_000

/** How long triage waits after a run that answered nothing before it starts
 *  another by itself: such a run is Claude Code failing (signed out, most
 *  often), and starting one a minute would only fail a minute. */
const FAILED_GAP_MS = 30 * 60_000

/** A run that answered nothing, in words: the person can fix the usual cause. */
const NO_ANSWER =
  'The last triage run stopped without reading anything. If Claude Code’s sign-in expired, sign in again from Agents, then click here.'

export type Launched = { ok: true; sessionId: string } | { ok: false; message: string }

export interface TriageDeps {
  store: JsonFileStore<RadarState>
  launch(args: {
    name: string
    prompt: string
    system: string
    allow: string[]
    deny: string[]
    model?: string
  }): Promise<Launched>
  stop(session: string): Promise<unknown>
  /** The vault's agent. */
  provider(): Promise<string>
  model(): Promise<string>
  now(): number
  changed(): void
  log(message: string): void
}

/** Where triage stands, for the source strip. */
export type TriageStatus =
  | { state: 'idle' }
  | { state: 'running'; count: number }
  | { state: 'unavailable'; why: string }
  | { state: 'failed'; why: string }

interface Run {
  session: string
  /** The batch by key (`m1`): the signal and the version it was given. */
  batch: Map<string, { id: string; version: string }>
  answered: Set<string>
  timer: ReturnType<typeof setTimeout>
}

export interface Triage {
  /** Read what waits, if nothing is running. */
  kick(): void
  /** Give every message triage gave up on fresh tries, and read now. */
  retry(): Promise<void>
  /** A run's answer (`holi radar verdict`). */
  verdict(session: string, json: string): Promise<{ saved: number; left: number }>
  /** A session's turn ended. */
  turnEnded(session: string): void
  status(): TriageStatus
  dispose(): void
}

export function createTriage(deps: TriageDeps): Triage {
  let run: Run | null = null
  let starting = false
  let last = 0
  /** No run starts by itself before this, after one that answered nothing. */
  let pausedUntil = 0
  let status: TriageStatus = { state: 'idle' }
  let waiting: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const set = (s: TriageStatus) => {
    status = s
    deps.changed()
  }

  async function finish(r: Run): Promise<void> {
    if (run !== r) return
    run = null
    clearTimeout(r.timer)
    // A try counts against a message only when the run read others: one that
    // answered nothing failed as a whole, and its messages wait for the next.
    const answeredAny = r.answered.size > 0
    const unanswered = [...r.batch.entries()]
      .filter(([key]) => !r.answered.has(key))
      .map(([, s]) => `${s.id}@${s.version}`)
    if (answeredAny && unanswered.length > 0) {
      await deps.store.update((s) => countTries(s, unanswered))
    }
    await deps.stop(r.session).catch(() => undefined)
    if (!answeredAny) {
      pausedUntil = deps.now() + FAILED_GAP_MS
      set({ state: 'failed', why: NO_ANSWER })
    } else if (status.state === 'running') set({ state: 'idle' })
    else deps.changed()
    kick()
  }

  async function start(): Promise<void> {
    if (disposed || run !== null || starting) return
    starting = true
    try {
      const queue: Signal[] = triageQueue(await deps.store.read(), TRIAGE_TRIES).sort(
        (a, b) => Date.parse(b.at) - Date.parse(a.at),
      )
      if (queue.length === 0) {
        if (status.state === 'failed' || status.state === 'unavailable') set({ state: 'idle' })
        return
      }
      const provider = await deps.provider()
      if (provider !== 'claude') {
        if (status.state !== 'unavailable') {
          set({
            state: 'unavailable',
            why: 'Triage runs on Claude Code. Make it the vault’s agent in Settings to have mail, messages and meetings read.',
          })
        }
        return
      }
      const batch = queue.slice(0, TRIAGE_BATCH)
      const today = new Date(deps.now()).toISOString().slice(0, 10)
      const model = (await deps.model()).trim()
      last = deps.now()
      const res = await deps.launch({
        name: 'Radar · triage',
        system: TRIAGE_SYSTEM,
        prompt: triagePrompt(batch, today),
        allow: ['Bash(holi radar verdict:*)'],
        deny: TRIAGE_DENY,
        ...(model === '' ? {} : { model }),
      })
      if (!res.ok) {
        // Claude Code would not start: no message's fault, so none is charged.
        pausedUntil = deps.now() + FAILED_GAP_MS
        set({ state: 'failed', why: res.message })
        deps.log(`Radar triage could not start: ${res.message}`)
        return
      }
      const r: Run = {
        session: res.sessionId,
        batch: new Map(batch.map((s, i) => [`m${i + 1}`, { id: s.id, version: s.version }])),
        answered: new Set(),
        timer: setTimeout(() => void finish(r), RUN_LIMIT_MS),
      }
      run = r
      set({ state: 'running', count: batch.length })
    } catch (e) {
      set({ state: 'failed', why: e instanceof Error ? e.message : String(e) })
    } finally {
      starting = false
    }
  }

  function kick(): void {
    if (disposed || run !== null || waiting !== null) return
    const wait = Math.max(0, last + RUN_GAP_MS - deps.now(), pausedUntil - deps.now())
    waiting = setTimeout(() => {
      waiting = null
      void start()
    }, wait)
  }

  return {
    kick,
    async retry() {
      await deps.store.update(freshTries)
      pausedUntil = 0
      last = 0
      if (waiting !== null) clearTimeout(waiting)
      waiting = null
      deps.changed()
      kick()
    },
    status: () => status,
    async verdict(session, json) {
      const r = run
      if (r === null || r.session !== session) {
        throw new CapabilityError('FORBIDDEN', 'only Radar’s own triage run gives verdicts')
      }
      let parsed
      try {
        parsed = parseVerdicts(json, new Set(r.batch.keys()))
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      const at = new Date(deps.now()).toISOString()
      await deps.store.update((state) =>
        parsed.reduce((s, v) => {
          const target = r.batch.get(v.key)!
          r.answered.add(v.key)
          return applyVerdict(s, target.id, {
            version: target.version,
            asks: v.asks,
            ...(v.owed.length === 0 ? {} : { owed: v.owed }),
            at,
            ...(v.reason === undefined ? {} : { reason: v.reason }),
          })
        }, state),
      )
      deps.changed()
      const left = r.batch.size - r.answered.size
      if (left === 0) void finish(r)
      return { saved: parsed.length, left }
    },
    turnEnded(session) {
      if (run?.session === session) void finish(run)
    },
    dispose() {
      disposed = true
      if (waiting !== null) clearTimeout(waiting)
      if (run !== null) {
        clearTimeout(run.timer)
        void deps.stop(run.session).catch(() => undefined)
      }
      run = null
    },
  }
}
