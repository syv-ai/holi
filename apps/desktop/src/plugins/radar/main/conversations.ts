/**
 * Conversations (docs/features/radar.md): where work stands, read from the
 * person's Claude Code sessions wherever they ran (a terminal, the desktop
 * app, Dash). Each transcript under `~/.claude/projects/` is read from where
 * the last reading stopped, once it has been quiet for a while, so a burst of
 * turns is one reading; a Claude Code background session (`shared/progress.ts`)
 * says what the work is, its next step and whose, and what the person waits
 * on, and answers with `holi radar progress`, the one command it may run.
 *
 * Live through the `Stop` hook (`heard-hook.ts`): its note says which
 * transcript moved, and the folder is watched. Complete through the sweep:
 * every five minutes, a transcript that grew since it was read is read
 * whether a note came or not (no hook, another machine's Holi, a lost note).
 *
 * Claude Code only, as triage: the answer comes back through `holi`.
 */
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CapabilityError, type JsonFileStore } from '../../../main/plugin-api'
import {
  OTHERS_MAX,
  othersOf,
  parseProgress,
  progressPrompt,
  progressSignals,
  PROGRESS_BATCH,
  PROGRESS_KEEP_MS,
  PROGRESS_SYSTEM,
  samePlace,
  turnsOf,
  type ConversationRead,
  type Progress,
  type Turn,
  type WentOn,
} from '../shared/progress'
import type { RadarState } from '../shared/signal'
import { githubRepo } from './collectors/sessions'
import { MINUTE, why, type Collector } from './collectors/types'
import type { HeardHook } from './heard-hook'
import type { Launched, TriageStatus } from './triage'

/** How long a transcript stays still before it is read: a burst of turns is
 *  one reading. */
const QUIET_MS = 90_000

/** How far back a transcript that grew is read at all. */
const SCAN_MS = 7 * 24 * 60 * MINUTE

/** The most of a transcript's end read at once. A conversation's last turns
 *  say where it stands; a first reading of a long one need not see it all. */
const TAIL_BYTES = 2 * 1024 * 1024

/** A line longer than this is a tool's output, passed over unparsed. */
const LONGEST_LINE = 512 * 1024

/** Conversations queued at most: the newest first, the rest on later sweeps. */
const QUEUE_MAX = 40

const RUN_LIMIT_MS = 5 * 60_000
const RUN_GAP_MS = 60_000
const FAILED_GAP_MS = 30 * 60_000
/** Runs a conversation may go unanswered in before it is passed over until
 *  it moves again. */
const TRIES = 3

const DENY = [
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

const NO_ANSWER =
  'The last reading of your conversations stopped without answering. If Claude Code’s sign-in expired, sign in again from Agents.'

export interface ConversationsDeps {
  store: JsonFileStore<RadarState>
  /** `~/.claude/projects`. */
  projectsDir: string
  hook: Pick<HeardHook, 'heard' | 'spool'>
  git(cwd: string, args: string[]): Promise<string>
  exists(path: string): Promise<boolean>
  /** Calls back when something lands in `dir`; returns the undo. */
  watch(dir: string, onChange: () => void): () => void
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
  /** Radar reads the source again: a reading landed, or the run's state
   *  changed, which the source's health shows. */
  swept(): void
  /** Readings found to be the same work: Radar closes the older's cards
   *  into the item the newer is on. */
  wentOn(links: readonly WentOn[]): Promise<void>
  log(message: string): void
}

interface Run {
  session: string
  batch: Map<string, ConversationRead>
  answered: Set<string>
  timer: ReturnType<typeof setTimeout>
}

/** A transcript's last turns, read when the person opens its card; none
 *  when it is gone. */
export async function lastTurns(file: string): Promise<Turn[]> {
  const read = await linesFrom(file, 0).catch(() => null)
  return read === null ? [] : turnsOf(read.lines).turns
}

/** The whole lines of a transcript from `from` (or its last stretch, when
 *  more has been added than is read at once), and where they end. */
async function linesFrom(
  file: string,
  from: number,
): Promise<{ lines: string[]; readTo: number } | null> {
  const handle = await open(file, 'r')
  try {
    const { size } = await handle.stat()
    if (size <= from) return null
    const start = Math.max(from, size - TAIL_BYTES)
    const buf = Buffer.alloc(size - start)
    await handle.read(buf, 0, buf.length, start)
    // Started mid-line when the start was cut: that line is passed over.
    const first = start > from ? buf.indexOf(0x0a) + 1 : 0
    const end = buf.lastIndexOf(0x0a)
    if (end < first) return null
    const lines: string[] = []
    let at = first
    while (at < end) {
      const stop = buf.indexOf(0x0a, at)
      if (stop - at <= LONGEST_LINE) lines.push(buf.toString('utf8', at, stop))
      at = stop + 1
    }
    return { lines, readTo: start + end + 1 }
  } finally {
    await handle.close()
  }
}

export function createConversations(deps: ConversationsDeps) {
  /** Transcripts to read once quiet, by file: when they last moved. */
  const pending = new Map<string, number>()
  const tries = new Map<string, number>()
  const repos = new Map<string, Promise<string | undefined>>()
  let heardUpTo = 0
  let run: Run | null = null
  let starting = false
  let last = 0
  let pausedUntil = 0
  let waiting: ReturnType<typeof setTimeout> | null = null
  let status: TriageStatus = { state: 'idle' }
  let disposed = false

  const set = (s: TriageStatus) => {
    const was = status.state
    status = s
    if (s.state !== was && (s.state !== 'running' || was === 'failed')) deps.swept()
  }

  const repoOf = (cwd: string): Promise<string | undefined> => {
    let r = repos.get(cwd)
    if (r === undefined) {
      r = deps.git(cwd, ['remote', 'get-url', 'origin']).then(
        (url) => githubRepo(url) ?? undefined,
        () => undefined,
      )
      repos.set(cwd, r)
    }
    return r
  }

  /** What the hook's notes say moved since they were last read. */
  async function hear(): Promise<void> {
    const { files, latest } = await deps.hook.heard(heardUpTo, deps.now())
    heardUpTo = latest
    for (const f of files) pending.set(f, Math.max(pending.get(f) ?? 0, deps.now()))
    if (files.length > 0) kick()
  }

  /** Queue every transcript that grew since it was read, newest first;
   *  the transcripts still in reach. */
  async function scan(state: RadarState, now: number): Promise<Set<string>> {
    const found: { file: string; mtime: number }[] = []
    const reach = new Set<string>()
    for (const dir of await readdir(deps.projectsDir).catch(() => [] as string[])) {
      const folder = join(deps.projectsDir, dir)
      for (const f of await readdir(folder).catch(() => [] as string[])) {
        if (!f.endsWith('.jsonl')) continue
        const file = join(folder, f)
        const info = await stat(file).catch(() => null)
        if (info === null || now - info.mtimeMs > SCAN_MS) continue
        reach.add(file)
        if (info.size > (state.progressRead[file] ?? 0)) found.push({ file, mtime: info.mtimeMs })
      }
    }
    found
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, QUEUE_MAX)
      .forEach(({ file, mtime }) => pending.set(file, Math.max(pending.get(file) ?? 0, mtime)))
    return reach
  }

  /** The conversations that have been quiet long enough, newest first. */
  async function due(now: number): Promise<{ ready: string[]; next: number }> {
    const ready: { file: string; at: number }[] = []
    let next = Infinity
    for (const [file, heard] of pending) {
      const info = await stat(file).catch(() => null)
      if (info === null) {
        pending.delete(file)
        continue
      }
      const moved = Math.max(heard, info.mtimeMs)
      if (now - moved >= QUIET_MS) ready.push({ file, at: moved })
      else next = Math.min(next, moved + QUIET_MS)
    }
    return { ready: ready.sort((a, b) => b.at - a.at).map((r) => r.file), next }
  }

  /** A transcript read past without a reading: nothing in it to say. */
  async function passOver(file: string, readTo: number): Promise<void> {
    pending.delete(file)
    await deps.store.update((s) => ({ ...s, progressRead: { ...s.progressRead, [file]: readTo } }))
  }

  async function batchOf(state: RadarState, files: readonly string[]): Promise<ConversationRead[]> {
    const before = new Map(Object.values(state.progress).map((p) => [p.file, p]))
    const now = deps.now()
    const batch: ConversationRead[] = []
    for (const file of files) {
      if (batch.length >= PROGRESS_BATCH) break
      const read = await linesFrom(file, state.progressRead[file] ?? 0).catch(() => null)
      if (read === null) {
        pending.delete(file)
        continue
      }
      const t = turnsOf(read.lines)
      const prior = before.get(file)
      const cwd = t.cwd ?? prior?.cwd
      const session = t.session ?? prior?.session
      // A conversation is the person's once they typed in it: a script's run
      // (`claude -p`) is only the agent talking.
      const theirs = prior !== undefined || t.turns.some((x) => x.who !== 'agent')
      if (cwd === undefined || session === undefined || t.at === undefined || !theirs) {
        await passOver(file, read.readTo)
        continue
      }
      const repo = (await repoOf(cwd)) ?? prior?.repo
      const branch = t.branch ?? prior?.branch
      const here = { cwd, ...(repo === undefined ? {} : { repo }) }
      const others = Object.values(state.progress)
        .filter(
          (p) =>
            p.session !== session &&
            p.into === undefined &&
            now - Date.parse(p.at) <= PROGRESS_KEEP_MS &&
            samePlace(p, here),
        )
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, OTHERS_MAX)
      batch.push({
        session,
        file,
        cwd,
        turns: t.turns,
        at: t.at,
        readTo: read.readTo,
        ...(repo === undefined ? {} : { repo }),
        ...(branch === undefined || branch === '' || branch === 'HEAD' ? {} : { branch }),
        ...(prior === undefined ? {} : { before: prior }),
        ...(others.length === 0 ? {} : { others }),
      })
    }
    return batch
  }

  async function finish(r: Run): Promise<void> {
    if (run !== r) return
    run = null
    clearTimeout(r.timer)
    const answeredAny = r.answered.size > 0
    for (const [key, c] of r.batch) {
      if (r.answered.has(key) || !answeredAny) continue
      const n = (tries.get(c.file) ?? 0) + 1
      tries.set(c.file, n)
      if (n >= TRIES) {
        tries.delete(c.file)
        await passOver(c.file, c.readTo)
      }
    }
    await deps.stop(r.session).catch(() => undefined)
    if (!answeredAny) {
      pausedUntil = deps.now() + FAILED_GAP_MS
      set({ state: 'failed', why: NO_ANSWER })
    } else if (status.state === 'running') set({ state: 'idle' })
    kick()
  }

  async function start(): Promise<void> {
    if (disposed || run !== null || starting) return
    starting = true
    try {
      const now = deps.now()
      const { ready } = await due(now)
      if (ready.length === 0) return
      if ((await deps.provider()) !== 'claude') {
        if (status.state !== 'unavailable') {
          set({
            state: 'unavailable',
            why: 'Conversations are read by Claude Code. Make it the vault’s agent in Settings.',
          })
        }
        return
      }
      const batch = await batchOf(await deps.store.read(), ready)
      if (batch.length === 0) {
        kick()
        return
      }
      const model = (await deps.model()).trim()
      last = now
      const res = await deps.launch({
        name: 'Radar · conversations',
        system: PROGRESS_SYSTEM,
        prompt: progressPrompt(batch, new Date(now).toISOString().slice(0, 10)),
        allow: ['Bash(holi radar progress:*)'],
        deny: DENY,
        ...(model === '' ? {} : { model }),
      })
      if (!res.ok) {
        pausedUntil = deps.now() + FAILED_GAP_MS
        set({ state: 'failed', why: res.message })
        deps.log(`Radar conversations could not start: ${res.message}`)
        return
      }
      for (const c of batch) pending.delete(c.file)
      const r: Run = {
        session: res.sessionId,
        batch: new Map(batch.map((c, i) => [`c${i + 1}`, c])),
        answered: new Set(),
        timer: setTimeout(() => void finish(r), RUN_LIMIT_MS),
      }
      run = r
      set({ state: 'running', count: batch.length })
    } catch (e) {
      set({ state: 'failed', why: why(e) })
    } finally {
      starting = false
    }
  }

  function kick(): void {
    if (disposed || run !== null || waiting !== null || pending.size === 0) return
    void due(deps.now()).then(({ ready, next }) => {
      if (disposed || run !== null || waiting !== null) return
      const now = deps.now()
      const quiet = ready.length > 0 ? now : next
      if (quiet === Infinity) return
      const wait = Math.max(0, quiet - now, last + RUN_GAP_MS - now, pausedUntil - now)
      waiting = setTimeout(() => {
        waiting = null
        void start()
      }, wait)
    })
  }

  let hearing: ReturnType<typeof setTimeout> | null = null
  const unwatch = deps.watch(deps.hook.spool, () => {
    if (hearing !== null) return
    hearing = setTimeout(() => {
      hearing = null
      void hear().catch((e) => deps.log(`Radar conversations: ${why(e)}`))
    }, 2_000)
  })

  const collector: Collector = {
    source: 'chats',
    everyMs: 5 * MINUTE,
    async sweep({ now }) {
      try {
        if (!(await deps.exists(deps.projectsDir))) {
          return { ok: false, off: 'No Claude Code sessions on this machine' }
        }
        await hear()
        const state = await deps.store.read()
        const reach = await scan(state, now)
        // Only the transcripts still in reach keep where they were read to.
        if (Object.keys(state.progressRead).some((f) => !reach.has(f))) {
          await deps.store.update((s) => ({
            ...s,
            progressRead: Object.fromEntries(
              Object.entries(s.progressRead).filter(([f]) => reach.has(f)),
            ),
          }))
        }
        kick()
        // The run's trouble is the source's: it shows in the strip, and what
        // was read before stands.
        if (status.state === 'unavailable') return { ok: false, off: status.why }
        if (status.state === 'failed') return { ok: false, error: status.why }
        return { ok: true, signals: progressSignals(state.progress, now) }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }

  return {
    collector,
    /** The run's answer (`holi radar progress`). */
    async answer(session: string, json: string): Promise<{ saved: number; left: number }> {
      const r = run
      if (r === null || r.session !== session) {
        throw new CapabilityError('FORBIDDEN', 'only Radar’s own conversations run says this')
      }
      let parsed
      try {
        parsed = parseProgress(json, new Set(r.batch.keys()))
      } catch (e) {
        throw new CapabilityError('BAD_REQUEST', (e as Error).message)
      }
      const now = deps.now()
      const read = new Date(now).toISOString()
      const batch = [...r.batch.values()]
      const links: WentOn[] = []
      await deps.store.update((s) => {
        links.length = 0
        const progress: Record<string, Progress> = Object.fromEntries(
          Object.entries(s.progress).filter(([, p]) => now - Date.parse(p.at) <= PROGRESS_KEEP_MS),
        )
        const progressRead = { ...s.progressRead }
        for (const v of parsed) {
          const c = r.batch.get(v.key)!
          r.answered.add(v.key)
          tries.delete(c.file)
          progressRead[c.file] = c.readTo
          progress[c.session] = {
            session: c.session,
            file: c.file,
            cwd: c.cwd,
            ...(c.repo === undefined ? {} : { repo: c.repo }),
            ...(c.branch === undefined ? {} : { branch: c.branch }),
            topic: v.topic,
            next: v.next,
            waiting: v.waiting,
            done: v.done,
            decisions: v.decisions,
            at: c.at,
            read,
          }
        }
        // What the run says is the same work: the older reading went on in
        // the newer, and its step is the newer's now.
        for (const v of parsed) {
          const c = r.batch.get(v.key)!
          const shown = othersOf(batch, Number(v.key.slice(1)) - 1)
          for (const key of v.same) {
            const other = shown.find((o) => o.key === key)
            const a = progress[c.session]
            const b = other === undefined ? undefined : progress[other.session]
            if (a === undefined || b === undefined) continue
            const [older, newer] = Date.parse(a.at) <= Date.parse(b.at) ? [a, b] : [b, a]
            if (older.into !== undefined || newer.into === older.session) continue
            progress[older.session] = { ...older, into: newer.session }
            links.push({ older, newer })
          }
        }
        return { ...s, progress, progressRead }
      })
      // Closed before the sweep drops the older's signals, so each close
      // carries why and where the work went on.
      if (links.length > 0) {
        await deps.wentOn(links).catch((e) => deps.log(`Radar conversations: ${why(e)}`))
      }
      deps.swept()
      const left = r.batch.size - r.answered.size
      if (left === 0) void finish(r)
      return { saved: parsed.length, left }
    },
    turnEnded(session: string): void {
      if (run?.session === session) void finish(run)
    },
    dispose(): void {
      disposed = true
      unwatch()
      if (hearing !== null) clearTimeout(hearing)
      if (waiting !== null) clearTimeout(waiting)
      if (run !== null) {
        clearTimeout(run.timer)
        void deps.stop(run.session).catch(() => undefined)
      }
      run = null
    },
  }
}

export type Conversations = ReturnType<typeof createConversations>
