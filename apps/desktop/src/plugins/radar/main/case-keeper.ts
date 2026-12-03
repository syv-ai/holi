/**
 * The case keeper (docs/features/radar.md, Cases): a Claude Code background
 * session that reads the cases whose items changed since it last read them
 * (a mail came or was answered, a meeting's minutes landed, a Dash task
 * moved), looks up what happened in the person's mail, calendar and vault,
 * and answers once with `holi radar keep`. Main writes its answer into each
 * case's file: whose turn it is and why, the steps done or added, the items
 * that belong to it, and a dated log line (`shared/case-keep.ts`).
 *
 * It may read and search, never write itself: no file edits, no web, no
 * subagents, and of Holi's commands only searching and reading mail and the
 * agenda. What it writes lands in the case's note, which the person reads,
 * and git keeps every earlier version. A place it names for a log line is
 * kept only when main can stand behind it (`shared/log-place.ts`).
 *
 * It runs when a case's items changed and the last run is a while ago; at
 * once for a case the person asks for, or one whose item a sweep closed (a
 * mail answered: whose turn it is moves then, not twenty minutes on).
 * Claude Code only, as the curator.
 */
import { CapabilityError, type JsonFileStore } from '../../../main/plugin-api'
import {
  candidatesFor,
  casePrint,
  KEEP_CASES,
  KEEP_SYSTEM,
  keepPrompt,
  parseKeep,
} from '../shared/case-keep'
import type { CaseChange, CaseView } from '../shared/cases'
import { placeFor } from '../shared/log-place'
import type { Item } from '../shared/rank'
import type { RadarState } from '../shared/signal'
import type { Launched, TriageStatus } from './triage'

const KEEP_ALLOW = [
  'Bash(holi radar keep:*)',
  'Bash(holi google search:*)',
  'Bash(holi google read:*)',
  'Bash(holi google agenda:*)',
  'Read',
  'Grep',
  'Glob',
]

const KEEP_DENY = [
  'Edit',
  'Write',
  'NotebookEdit',
  'Edit(//**)',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Task',
  'Monitor',
]

/** How long a run may look things up before it is stopped. */
const RUN_LIMIT_MS = 10 * 60_000

/** The least time between two runs it starts by itself. */
const RUN_GAP_MS = 20 * 60_000

/** How long after Holi opens the vault before it runs by itself, so every
 *  source has been read first. */
const SETTLE_MS = 5 * 60_000

export interface KeeperDeps {
  store: JsonFileStore<RadarState>
  /** The cases and every open item, as the window has them. */
  input(): Promise<{ cases: CaseView[]; items: Item[] }>
  /** Make `change` in the case file at `path`. */
  write(path: string, change: CaseChange): Promise<void>
  launch(args: {
    name: string
    prompt: string
    system: string
    allow: string[]
    deny: string[]
    model?: string
  }): Promise<Launched>
  stop(session: string): Promise<unknown>
  provider(): Promise<string>
  model(): Promise<string>
  now(): number
  changed(): void
  log(message: string): void
}

interface Due {
  c: CaseView
  candidates: Item[]
  print: string
}

interface Run {
  session: string
  due: Due[]
  /** When it started: what it writes is as of then. */
  started: number
  timer: ReturnType<typeof setTimeout>
  answered: boolean
}

const NO_ANSWER =
  'The last case update stopped without answering. If Claude Code’s sign-in expired, sign in again from Agents.'

export interface Keeper {
  /** Run if a case's items changed and the last run is a while ago; with a
   *  case's path, read that case now, or as soon as the run going ends. */
  kick(path?: string): void
  /** A run's answer (`holi radar keep`). */
  answer(session: string, json: string): Promise<{ kept: number }>
  turnEnded(session: string): void
  status(): TriageStatus
  dispose(): void
}

export function createKeeper(deps: KeeperDeps): Keeper {
  let run: Run | null = null
  let starting = false
  let status: TriageStatus = { state: 'idle' }
  let disposed = false
  const opened = deps.now()
  /** The cases asked for by path, read before anything else and at once. */
  const wanted = new Set<string>()

  const set = (s: TriageStatus) => {
    status = s
    deps.changed()
  }

  async function finish(r: Run): Promise<void> {
    if (run !== r) return
    run = null
    clearTimeout(r.timer)
    await deps.stop(r.session).catch(() => undefined)
    if (status.state === 'running')
      set(r.answered ? { state: 'idle' } : { state: 'failed', why: NO_ANSWER })
    if (wanted.size > 0) void start()
  }

  async function start(): Promise<void> {
    if (disposed || run !== null || starting) return
    const asked = wanted.size > 0
    if (!asked && deps.now() - opened < SETTLE_MS) return
    starting = true
    try {
      const state = await deps.store.read()
      const last = state.keptAt === undefined ? -Infinity : Date.parse(state.keptAt)
      if (!asked && deps.now() - last < RUN_GAP_MS) return
      const { cases, items } = await deps.input()
      const inCases = new Set(cases.flatMap((c) => c.items.map((l) => l.id)))
      const due = cases
        .filter((c) => !c.done && (!asked || wanted.has(c.path)))
        .map((c): Due => {
          const candidates = candidatesFor(c, items, inCases)
          return { c, candidates, print: casePrint(c, candidates) }
        })
        .filter((d) => asked || state.casePrints[d.c.path] !== d.print)
        .slice(0, KEEP_CASES)
      // What was asked for is read now, or was no open case to read.
      if (asked) {
        const taken = new Set(due.map((d) => d.c.path))
        const open = new Set(cases.filter((c) => !c.done).map((c) => c.path))
        for (const p of [...wanted]) if (taken.has(p) || !open.has(p)) wanted.delete(p)
      }
      if (due.length === 0) return
      if ((await deps.provider()) !== 'claude') {
        set({
          state: 'unavailable',
          why: 'Keeping cases current runs on Claude Code. Make it the vault’s agent in Settings.',
        })
        return
      }
      const model = (await deps.model()).trim()
      const started = deps.now()
      const res = await deps.launch({
        name: 'Radar · keep cases',
        system: KEEP_SYSTEM,
        prompt: keepPrompt(due, new Date(started).toISOString().slice(0, 10)),
        allow: KEEP_ALLOW,
        deny: KEEP_DENY,
        ...(model === '' ? {} : { model }),
      })
      if (!res.ok) {
        set({ state: 'failed', why: res.message })
        deps.log(`Radar case keeper could not start: ${res.message}`)
        return
      }
      const r: Run = {
        session: res.sessionId,
        due,
        started,
        timer: setTimeout(() => void finish(r), RUN_LIMIT_MS),
        answered: false,
      }
      run = r
      set({ state: 'running', count: due.length })
    } catch (e) {
      wanted.clear()
      set({ state: 'failed', why: e instanceof Error ? e.message : String(e) })
    } finally {
      starting = false
      // A case asked for while this one was starting, and nothing running.
      if (run === null && wanted.size > 0) void start()
    }
  }

  return {
    kick(path) {
      if (path !== undefined) wanted.add(path)
      void start()
    },
    status: () => status,
    async answer(session, json) {
      const r = run
      if (r === null || r.session !== session) {
        throw new CapabilityError('FORBIDDEN', 'only Radar’s own case keeper answers here')
      }
      const given = new Map(
        r.due.map((d) => [
          d.c.path,
          {
            ids: new Set([...d.c.open, ...d.candidates].map((i) => i.id)),
            linked: new Set(d.c.items.map((l) => l.id)),
          },
        ]),
      )
      let kept
      try {
        kept = parseKeep(json, given)
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      const at = new Date(r.started).toISOString()
      const today = new Date(deps.now()).toISOString().slice(0, 10)
      const failed: string[] = []
      for (const k of kept) {
        const d = r.due.find((x) => x.c.path === k.path)!
        const shown = [...d.c.open, ...d.candidates]
        const title = (id: string) => shown.find((i) => i.id === id)?.title ?? id
        const place = (at: string | undefined) =>
          at === undefined ? null : placeFor(at, shown, d.c.gone)
        try {
          await deps.write(k.path, {
            add: k.add.map((id) => ({ id, title: title(id) })),
            remove: k.remove,
            tick: k.tick,
            steps: k.steps,
            log: k.log.map((l) => {
              const p = place(l.at)
              return { date: l.date ?? today, text: l.text, ...(p === null ? {} : { place: p }) }
            }),
            placed: k.placed.flatMap((x) => {
              const p = place(x.at)
              return p === null ? [] : [{ line: x.line, place: p }]
            }),
            ...(k.ball === undefined ? {} : { ball: { ...k.ball, at } }),
          })
        } catch (e) {
          failed.push(`${k.path}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      // Every case it was given counts as read, answered for or not.
      await deps.store.update((s) => ({
        ...s,
        keptAt: at,
        casePrints: {
          ...s.casePrints,
          ...Object.fromEntries(r.due.map((d) => [d.c.path, d.print])),
        },
      }))
      r.answered = true
      void finish(r)
      deps.changed()
      if (failed.length > 0) {
        throw new CapabilityError('CONFLICT', `could not write ${failed.join('; ')}`)
      }
      return { kept: kept.length }
    },
    turnEnded(session) {
      if (run?.session === session) void finish(run)
    },
    dispose() {
      disposed = true
      if (run !== null) {
        clearTimeout(run.timer)
        void deps.stop(run.session).catch(() => undefined)
      }
      run = null
    },
  }
}
