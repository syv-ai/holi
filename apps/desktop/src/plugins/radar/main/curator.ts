/**
 * Radar's curator runs (docs/features/radar.md, The curator): a Claude Code
 * background session that reads the open items as a whole, looks things up
 * in the person's mail, calendar and vault, and answers once with
 * `holi radar curate`. Its placements apply at once; its suggestions wait for
 * the person (`shared/curate.ts`).
 *
 * It may read and search, never write: no file edits, no web, no subagents,
 * and of Holi's commands only searching and reading mail and the agenda. A
 * hostile mail it reads can at worst make a wrong suggestion, which the
 * person sees with its reason before anything closes.
 *
 * It runs when the items changed and the last run is a while ago, or when
 * the person asks. Claude Code only, as triage.
 */
import { CapabilityError, type JsonFileStore } from '../../../main/plugin-api'
import {
  CURATE_ITEMS,
  curatePrompt,
  CURATE_SYSTEM,
  latelyOf,
  parseCuration,
  settlesItself,
} from '../shared/curate'
import { applyCuration, declinedCaseLines } from '../shared/merge'
import type { RadarConfig } from '../shared/projects'
import type { Item } from '../shared/rank'
import { shortHash, type RadarState } from '../shared/signal'
import type { Launched, TriageStatus } from './triage'

const CURATE_ALLOW = [
  'Bash(holi radar curate:*)',
  'Bash(holi google search:*)',
  'Bash(holi google read:*)',
  'Bash(holi google agenda:*)',
  'Read',
  'Grep',
  'Glob',
]

const CURATE_DENY = [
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
const RUN_GAP_MS = 3 * 60 * 60_000

/** How long after Holi opens the vault before it runs by itself, so every
 *  source has been read first. */
const SETTLE_MS = 5 * 60_000

/** What it reads: the open items, the projects file, the projects the
 *  items already carry, and the cases already kept, by title. */
interface CuratorInput {
  items: Item[]
  config: RadarConfig
  known: string[]
  cases: string[]
}

export interface CuratorDeps {
  store: JsonFileStore<RadarState>
  input(): Promise<CuratorInput>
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
  /** Close items of Radar's own reading that later work settled
   *  (`Radar.overtaken`): through Radar, so the record of finished work has
   *  them. */
  overtaken(closes: { item: Item; reason: string; into?: string }[]): Promise<void>
  log(message: string): void
}

interface Run {
  session: string
  items: Item[]
  config: RadarConfig
  timer: ReturnType<typeof setTimeout>
  answered: boolean
}

/** A run that stopped without answering, in words: most often Claude Code
 *  is signed out, which only the person can fix. */
const NO_ANSWER =
  'The last tidy-up stopped without answering. If Claude Code’s sign-in expired, sign in again from Agents, then Tidy up now.'

export interface Curator {
  /** Run if the items changed since the last run and it is a while ago;
   *  with `now`, run at once. */
  kick(now?: boolean): void
  /** A run's answer (`holi radar curate`). */
  answer(session: string, json: string): Promise<{ assigned: number; suggested: number }>
  turnEnded(session: string): void
  status(): TriageStatus
  dispose(): void
}

/** What the items are, so a run starts only when they changed. */
const fingerprint = (items: readonly Item[]): string =>
  shortHash(
    items
      .map((i) => `${i.id}@${i.version}`)
      .sort()
      .join('|'),
  )

export function createCurator(deps: CuratorDeps): Curator {
  let run: Run | null = null
  let starting = false
  let lastStart = 0
  let lastPrint = ''
  let status: TriageStatus = { state: 'idle' }
  let disposed = false
  const opened = deps.now()

  const set = (s: TriageStatus) => {
    status = s
    deps.changed()
  }

  async function finish(r: Run): Promise<void> {
    if (run !== r) return
    run = null
    clearTimeout(r.timer)
    await deps.stop(r.session).catch(() => undefined)
    // Unanswered, the same items are worth another run.
    if (!r.answered) lastPrint = ''
    if (status.state === 'running')
      set(r.answered ? { state: 'idle' } : { state: 'failed', why: NO_ANSWER })
  }

  async function start(force: boolean): Promise<void> {
    if (disposed || run !== null || starting) return
    if (!force && deps.now() - opened < SETTLE_MS) return
    if (!force && deps.now() - lastStart < RUN_GAP_MS) return
    starting = true
    try {
      // The last run's answer counts too, from before Holi last started.
      const answered = (await deps.store.read()).curation.at
      if (!force && answered !== undefined && deps.now() - Date.parse(answered) < RUN_GAP_MS) {
        return
      }
      const { items, config, known, cases } = await deps.input()
      const print = fingerprint(items)
      if (items.length === 0 || (!force && print === lastPrint)) return
      if ((await deps.provider()) !== 'claude') {
        set({
          state: 'unavailable',
          why: 'Tidying up runs on Claude Code. Make it the vault’s agent in Settings.',
        })
        return
      }
      const given = items.slice(0, CURATE_ITEMS)
      const model = (await deps.model()).trim()
      const state = await deps.store.read()
      lastStart = deps.now()
      lastPrint = print
      const res = await deps.launch({
        name: 'Radar · tidy up',
        system: CURATE_SYSTEM,
        prompt: curatePrompt(
          given,
          config,
          known,
          new Date(deps.now()).toISOString().slice(0, 10),
          cases,
          state.closeNotes,
          latelyOf(state.progress, state.closed, deps.now()),
          declinedCaseLines(
            state.curation,
            (id) =>
              items.find((i) => i.id === id)?.title ?? state.closed.find((c) => c.id === id)?.title,
          ),
        ),
        allow: CURATE_ALLOW,
        deny: CURATE_DENY,
        ...(model === '' ? {} : { model }),
      })
      if (!res.ok) {
        lastPrint = ''
        set({ state: 'failed', why: res.message })
        deps.log(`Radar curator could not start: ${res.message}`)
        return
      }
      const r: Run = {
        session: res.sessionId,
        items: given,
        config,
        timer: setTimeout(() => void finish(r), RUN_LIMIT_MS),
        answered: false,
      }
      run = r
      set({ state: 'running', count: given.length })
    } catch (e) {
      set({ state: 'failed', why: e instanceof Error ? e.message : String(e) })
    } finally {
      starting = false
    }
  }

  return {
    kick: (now = false) => void start(now),
    status: () => status,
    async answer(session, json) {
      const r = run
      if (r === null || r.session !== session) {
        throw new CapabilityError('FORBIDDEN', 'only Radar’s own tidy-up run answers here')
      }
      let parsed
      try {
        parsed = parseCuration(json, new Set(r.items.map((i) => i.id)))
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      // What Radar read itself closes at once; the rest waits for a yes.
      const byId = new Map(r.items.map((i) => [i.id, i]))
      const settled = parsed.close.flatMap((c) => {
        const item = byId.get(c.item)
        return item !== undefined && settlesItself(item)
          ? [{ item, reason: c.reason, ...(c.into === undefined ? {} : { into: c.into }) }]
          : []
      })
      const asked = {
        ...parsed,
        close: parsed.close.filter((c) => !settled.some((s) => s.item.id === c.item)),
      }
      await deps.store.update((s) => applyCuration(s, asked, r.items, r.config, deps.now()))
      if (settled.length > 0) await deps.overtaken(settled)
      r.answered = true
      void finish(r)
      deps.changed()
      return {
        assigned: Object.keys(parsed.assign).length,
        suggested: parsed.projects.length + parsed.cases.length + parsed.close.length,
      }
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
