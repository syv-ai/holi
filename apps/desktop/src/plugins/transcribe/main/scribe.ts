import type { AgentProviderId, RunPermissions } from '@holi/shared'
import { CapabilityError, type AgentRunStatus } from '../../../main/plugin-api'
import {
  lineAt,
  type MeetingProfile,
  type MeetingState,
  type ScribeState,
  type TopicField,
} from '../shared/meeting'
import {
  type BatchNotes,
  type GroupLine,
  type PersonTask,
  type ScribeReport,
  buildScribeSystemPrompt,
  firstMessage,
  formatBatch,
  groupsChangeMessage,
  SCRIBE_PROMPT_VERSION,
  tellMessage,
} from '../shared/scribe-prompt'

const SCRIBE_DENY = [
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
] as const

/** @public */
export const BATCH_TRANSCRIPT_S = 180
const FAILED_RETRY_MS = 45_000
const MESSAGE_RETRY_MS = [1000, 2000, 4000, 8000, 15_000] as const
const UNREACHABLE_RETRY_MS = 60_000
const LAUNCH_WAIT_MS = 60_000
const STATUS_POLL_MS = 1000

export type Launched = { ok: true; sessionId: string } | { ok: false; message: string }

/** @public */
export interface LaunchArgs {
  name: string
  prompt: string
  provider?: AgentProviderId
  tools?: 'none'
  keep?: boolean
  system?: string
  allow?: string[]
  permissions?: RunPermissions
  deny?: string[]
  model?: string
  mcpConfig?: string
}

export interface AgentCalls {
  runStatus(session: string): Promise<AgentRunStatus>
  launch(args: LaunchArgs): Promise<Launched>
  start(args: { name: string; prompt: string; provider: AgentProviderId }): Promise<Launched>
  message(session: string, text: string): Promise<unknown>
  reply(session: string): Promise<string | null>
  stop(session: string): Promise<unknown>
}

export interface ScribeNotes {
  corrections: Record<number, string>
  tasks?: PersonTask[]
  edits?: string[]
}

export function groupLines(meeting: MeetingState, final = false): GroupLine[] {
  return meeting.topics.map((t) => {
    const open = t.open && !final
    return {
      startIndex: t.lines[0] ?? 0,
      title: t.title,
      start: t.start,
      end: t.end,
      open,
      stale: t.stale === true || (!open && t.summary.length === 0),
      edited: t.edited ?? [],
      suggestions: t.suggestions.map(({ kind, title }) => ({ kind, title })),
    }
  })
}

function editsOf(meeting: MeetingState, ids: readonly string[]): NonNullable<BatchNotes['edits']> {
  return ids.flatMap((id) => {
    const t = meeting.topics.find((x) => x.id === id)
    if (t === undefined || (t.edited ?? []).length === 0) return []
    const fields: Partial<Record<TopicField, unknown>> = {}
    for (const f of t.edited ?? []) fields[f] = t[f]
    return [{ startIndex: t.lines[0] ?? 0, fields }]
  })
}

function transcriptDue(meeting: MeetingState): boolean {
  const fresh = meeting.segments.filter((s) => s.i > meeting.scribeCursor)
  const last = fresh.at(-1)
  if (last === undefined) return false
  const from = lineAt(meeting.segments, meeting.scribeCursor)?.end ?? fresh[0]!.start
  return last.end - from >= BATCH_TRANSCRIPT_S
}

export interface ScribeHost {
  get(
    id: string,
  ): { meeting: MeetingState; profile: MeetingProfile; notes: ScribeNotes } | undefined
  live(): MeetingState[]
  changed(id: string): void
}

export type TellKind = 'note' | 'minutes'

export interface Scribe {
  launch(meetingId: string): Promise<void>
  hearSessions(rows: unknown): void
  hearTurnEnd(sessionId: string): void
  feed(meetingId: string): void
  summarise(meetingId: string): void
  tell(meetingId: string, text: string, kind?: TellKind): Promise<void>
  finish(meetingId: string, deadline: number): Promise<void>
  through(meetingId: string): number
  end(meetingId: string, session: string | undefined): void
  dispose(): void
}

interface Runtime {
  retryAt: number
  now: boolean
  sending: boolean
  inflight: number | null
  timer: ReturnType<typeof setTimeout> | null
  statusTimer: ReturnType<typeof setTimeout> | null
  final: {
    sent: boolean
    sawWorking: boolean
    done: () => void
    timer?: ReturnType<typeof setTimeout>
  } | null
  report: ScribeReport
  refused: string[]
  waiting: Array<{ text: string; sent: (ok: boolean) => void }>
}

/** @public */
export function groupsInAnswer(text: string | null): unknown[] | null {
  if (text === null) return null
  const arrays: unknown[][] = []
  let depth = 0
  let start = -1
  let quoted = false
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (quoted) {
      if (c === '\\') k++
      else if (c === '"') quoted = false
    } else if (c === '"' && depth > 0) quoted = true
    else if (c === '[') {
      if (depth === 0) start = k
      depth++
    } else if (c === ']' && depth > 0) {
      depth--
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, k + 1))
          if (Array.isArray(parsed)) arrays.push(parsed)
        } catch {}
      }
    }
  }
  return arrays.length === 0 ? null : arrays.flat()
}

const errorCode = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export function createScribe(deps: {
  agent: AgentCalls
  host: ScribeHost
  log(level: 'info' | 'warn' | 'error', message: string): void
  now?: () => number
  provider: () => Promise<AgentProviderId>
  group(session: string, json: string): Promise<unknown>
}): Scribe {
  const now = deps.now ?? Date.now
  const runtimes = new Map<string, Runtime>()
  const launching = new Map<string, Promise<void>>()
  const over = new Set<string>()
  let disposed = false

  const rt = (id: string): Runtime => {
    let r = runtimes.get(id)
    if (r === undefined) {
      r = {
        retryAt: 0,
        now: false,
        sending: false,
        inflight: null,
        timer: null,
        statusTimer: null,
        final: null,
        report: 'bash',
        refused: [],
        waiting: [],
      }
      runtimes.set(id, r)
    }
    return r
  }

  const setState = (m: MeetingState, state: ScribeState): void => {
    if (m.scribeState === state) return
    m.scribeState = state
    deps.host.changed(m.id)
  }

  async function deliver(
    session: string,
    text: string,
    retries: readonly number[] = MESSAGE_RETRY_MS,
  ): Promise<true | false | 'unavailable'> {
    for (let attempt = 0; ; attempt++) {
      try {
        await deps.agent.message(session, text)
        return true
      } catch (err) {
        const wait = retries[attempt]
        const unavailable = errorCode(err) === 'UNAVAILABLE'
        if (!unavailable || wait === undefined || disposed) {
          deps.log('warn', `meeting: could not message session ${session}: ${String(err)}`)
          return unavailable ? 'unavailable' : false
        }
        await sleep(wait)
        if (disposed) return false
      }
    }
  }

  async function sendBatch(id: string, final = false): Promise<boolean> {
    const entry = deps.host.get(id)
    const r = rt(id)
    const session = entry?.meeting.scribeSessionId
    if (entry === undefined || session === undefined || r.sending) return false
    const { meeting, notes } = entry
    const fresh = meeting.segments.filter((s) => s.i > meeting.scribeCursor)
    const last = fresh.at(-1)?.i ?? meeting.scribeCursor
    const corrections = Object.entries(notes.corrections).map(([i, text]) => ({
      i: Number(i),
      text,
    }))
    const tasks = [...(notes.tasks ?? [])]
    const edited = [...(notes.edits ?? [])]
    const edits = editsOf(meeting, edited)
    const asked = r.now
    const refused = [...r.refused]
    const batch = formatBatch(fresh, {
      groups: groupLines(meeting, final),
      notes: {
        ...(corrections.length === 0 ? {} : { corrections }),
        ...(tasks.length === 0 ? {} : { tasks }),
        ...(edits.length === 0 ? {} : { edits }),
      },
      ...(asked ? { now: true } : {}),
      ...(final ? { final: true } : {}),
      report: r.report,
    })
    const text =
      refused.length === 0
        ? batch
        : `Holi could not write some groups of your last answer; answer them again, fixed:\n${refused.map((x) => `- ${x}`).join('\n')}\n\n${batch}`
    r.sending = true
    r.inflight = last
    let delivered = false
    try {
      const sent = await deliver(
        session,
        text,
        meeting.scribeUnreachable === true ? [] : MESSAGE_RETRY_MS,
      )
      if (sent === true) {
        delivered = true
        for (const c of corrections) {
          if (notes.corrections[c.i] === c.text) delete notes.corrections[c.i]
        }
        if (tasks.length > 0) {
          notes.tasks = (notes.tasks ?? []).filter((t) => !tasks.includes(t))
          if (notes.tasks.length === 0) delete notes.tasks
        }
        if (edited.length > 0) {
          notes.edits = (notes.edits ?? []).filter((t) => !edited.includes(t))
          if (notes.edits.length === 0) delete notes.edits
        }
        if (asked) r.now = false
        r.refused = r.refused.filter((x) => !refused.includes(x))
        meeting.scribeCursor = last
        reached(meeting)
        setState(meeting, 'working')
        deps.host.changed(id)
        return true
      }
      r.retryAt = now() + FAILED_RETRY_MS
      if (sent === 'unavailable' && meeting.scribeCursor < 0 && !disposed) {
        if (meeting.scribeUnreachable !== true) {
          meeting.scribeUnreachable = true
          deps.log(
            'warn',
            `meeting "${meeting.title}": the scribe takes no messages; its vault's skills need updating`,
          )
          deps.host.changed(id)
        }
        r.retryAt = now() + UNREACHABLE_RETRY_MS
      }
      if (r.timer === null && !final) {
        r.timer = setTimeout(
          () => {
            r.timer = null
            feed(id)
          },
          Math.max(0, r.retryAt - now()),
        )
      }
      return false
    } finally {
      r.sending = false
      r.inflight = null
      if (!delivered) void sendWaiting(id)
    }
  }

  async function sendWaiting(id: string): Promise<boolean> {
    const r = runtimes.get(id)
    while (r !== undefined && r.waiting.length > 0) {
      const next = r.waiting.shift()!
      const meeting = deps.host.get(id)?.meeting
      const session = meeting?.scribeSessionId
      const alive =
        meeting !== undefined &&
        session !== undefined &&
        meeting.scribeState !== 'gone' &&
        meeting.scribeState !== 'off'
      const ok = alive && (await deliver(session, next.text)) === true
      next.sent(ok)
      if (ok) {
        reached(meeting)
        setState(meeting, 'working')
        return true
      }
    }
    return false
  }

  const dropWaiting = (r: Runtime | undefined): void => {
    for (const w of r?.waiting.splice(0) ?? []) w.sent(false)
  }

  function reached(meeting: MeetingState): void {
    if (meeting.scribeUnreachable === undefined) return
    delete meeting.scribeUnreachable
    deps.host.changed(meeting.id)
  }

  async function observe(
    id: string,
  ): Promise<'unknown' | 'gone' | 'working' | 'idle' | 'needs-you'> {
    const meeting = deps.host.get(id)?.meeting
    const session = meeting?.scribeSessionId
    if (meeting === undefined || session === undefined) return 'unknown'
    try {
      const status = await deps.agent.runStatus(session)
      if (status.kind === 'unknown') return 'unknown'
      if (
        status.kind === 'gone' ||
        (status.kind === 'live' &&
          status.session.outcome !== undefined &&
          status.session.outcome !== 'completed')
      ) {
        setState(meeting, 'gone')
        dropWaiting(runtimes.get(id))
        settleFinal(id, 'gone', false)
        return 'gone'
      }
      if (status.kind === 'live') {
        const state = status.session.outcome === 'completed' ? 'idle' : status.session.state
        setState(meeting, state)
        settleFinal(id, state, false)
        return state
      }
    } catch {}
    return 'unknown'
  }

  function feed(id: string): void {
    const entry = deps.host.get(id)
    const r = rt(id)
    if (entry === undefined || disposed) return
    const { meeting } = entry
    if (meeting.phase === 'finishing') return tryFinal(id)
    if (meeting.phase !== 'recording' || r.sending || r.final !== null) return
    if (meeting.scribeState !== 'idle' || meeting.scribeSessionId === undefined) return
    if (now() < r.retryAt) return
    if (!r.now && !transcriptDue(meeting)) return
    void observe(id).then((state) => {
      if (state === 'idle') void sendBatch(id)
    })
  }

  function tryFinal(id: string): void {
    const entry = deps.host.get(id)
    const r = runtimes.get(id)
    const final = r?.final
    if (entry === undefined || r === undefined || final == null || final.sent || r.sending) return
    void observe(id).then((state) => {
      if (r.final !== final || final.sent) return
      if (state === 'gone') return final.done()
      if (state === 'unknown' || state === 'working' || state === 'needs-you') {
        final.timer = setTimeout(() => tryFinal(id), STATUS_POLL_MS)
        return
      }
      if (state !== 'idle') return
      final.sent = true
      void sendBatch(id, true).then((ok) => {
        if (!ok) final.done()
      })
    })
  }

  function settleFinal(id: string, state: ScribeState, turnEnded: boolean): void {
    const final = runtimes.get(id)?.final
    if (final == null || !final.sent) return
    if (state === 'working') final.sawWorking = true
    if (turnEnded || state === 'gone' || (final.sent && final.sawWorking && state === 'idle'))
      final.done()
  }

  function launchArgs(
    provider: AgentProviderId,
    meeting: MeetingState,
    profile: MeetingProfile,
  ): LaunchArgs | null {
    const name = `Meeting · ${meeting.title}`
    if (provider === 'claude') {
      return {
        name,
        system: buildScribeSystemPrompt(profile, meeting),
        prompt: firstMessage(),
        allow: ['Bash(holi meeting:*)'],
        deny: [...SCRIBE_DENY],
        permissions: 'unguarded',
        ...(profile.scribeModel === undefined ? {} : { model: profile.scribeModel }),
        ...(profile.mcpConfig === undefined ? {} : { mcpConfig: profile.mcpConfig }),
      }
    }
    if (provider === 'pi') {
      return {
        name,
        provider: 'pi',
        tools: 'none',
        keep: true,
        system: buildScribeSystemPrompt(profile, meeting, 'reply'),
        prompt: firstMessage('reply'),
      }
    }
    return null
  }

  async function launch(id: string): Promise<void> {
    const entry = deps.host.get(id)
    if (entry === undefined) return
    const { meeting, profile } = entry
    setState(meeting, 'starting')
    const chosen = await deps.provider().then(
      (provider) => ({ provider }),
      (err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }),
    )
    if (deps.host.get(id)?.meeting !== meeting || over.has(id) || disposed) return
    delete meeting.scribeRefused
    delete meeting.scribeUnsupported
    if ('refused' in chosen) {
      meeting.scribeRefused = chosen.refused
      deps.log('error', `meeting "${meeting.title}": no scribe: ${chosen.refused}`)
      setState(meeting, 'off')
      return
    }
    const { provider } = chosen
    const args = launchArgs(provider, meeting, profile)
    if (args === null) {
      meeting.scribeUnsupported = provider
      deps.log('info', `meeting "${meeting.title}": no scribe, ${provider} cannot run it`)
      setState(meeting, 'off')
      return
    }
    const r = rt(id)
    r.report = args.tools === 'none' ? 'reply' : 'bash'
    let res: Launched
    try {
      res = await deps.agent.launch(args)
    } catch (err) {
      res = { ok: false, message: String(err) }
    }
    if (!res.ok) {
      deps.log('error', `meeting "${meeting.title}": the scribe did not start: ${res.message}`)
      setState(meeting, 'gone')
      return
    }
    if (
      disposed ||
      over.has(id) ||
      runtimes.get(id) !== r ||
      deps.host.get(id)?.meeting !== meeting
    ) {
      void deps.agent.stop(res.sessionId).catch(() => {})
      return
    }
    meeting.scribeSessionId = res.sessionId
    deps.host.changed(id)
    deps.log(
      'info',
      `meeting "${meeting.title}": scribe ${res.sessionId} started (prompt ${SCRIBE_PROMPT_VERSION})`,
    )
    if (r.report === 'reply') {
      setState(meeting, 'working')
      const answer = await deps.agent.reply(res.sessionId).catch(() => null)
      if (answer !== null) scribe.hearTurnEnd(res.sessionId)
    }
  }

  async function answered(session: string, meeting: MeetingState): Promise<void> {
    const text = await deps.agent.reply(session).catch(() => null)
    const groups = groupsInAnswer(text)
    if (groups === null) {
      if (text !== null && text.trim() !== '' && text.trim().toLowerCase() !== 'ok') {
        deps.log('warn', `meeting "${meeting.title}": the scribe answered without groups`)
      }
      return
    }
    for (const group of groups) {
      try {
        await deps.group(session, JSON.stringify(group))
      } catch (err) {
        const at = (group as { startIndex?: unknown } | null)?.startIndex
        const why = err instanceof Error ? err.message : String(err)
        rt(meeting.id).refused.push(`[${typeof at === 'number' ? at : '?'}] ${why}`)
        deps.log('warn', `meeting "${meeting.title}": a group the scribe wrote: ${why}`)
      }
    }
  }

  const scribed = (sessionId: string): MeetingState | undefined =>
    deps.host.live().find((m) => m.scribeSessionId === sessionId)

  const scribe: Scribe = {
    launch(id) {
      const run = launch(id).finally(() => launching.delete(id))
      launching.set(id, run)
      return run
    },

    hearSessions(_rows) {
      for (const meeting of deps.host.live()) {
        if (meeting.scribeSessionId === undefined) continue
        void observe(meeting.id).then((state) => {
          if (state === 'idle' || state === 'gone') feed(meeting.id)
        })
      }
    },

    hearTurnEnd(sessionId) {
      const meeting = scribed(sessionId)
      if (meeting === undefined) return
      const r = rt(meeting.id)
      const recheck = async (): Promise<void> => {
        const state = await observe(meeting.id)
        if (state === 'unknown' || state === 'working' || state === 'needs-you') {
          r.statusTimer = setTimeout(() => {
            r.statusTimer = null
            void recheck()
          }, STATUS_POLL_MS)
          return
        }
        if (state !== 'idle') return
        if (r.report === 'reply') {
          await answered(sessionId, meeting).catch(() => {})
          await sendWaiting(meeting.id)
        }
        const confirmed = await observe(meeting.id)
        if (confirmed === 'idle') {
          settleFinal(meeting.id, 'idle', true)
          feed(meeting.id)
        } else if (confirmed === 'unknown' || confirmed === 'working') {
          r.statusTimer = setTimeout(() => {
            r.statusTimer = null
            void recheck()
          }, STATUS_POLL_MS)
        }
      }
      void recheck()
    },

    feed,

    summarise(id) {
      rt(id).now = true
      feed(id)
    },

    async tell(id, text, kind = 'note') {
      const meeting = deps.host.get(id)?.meeting
      const session = meeting?.scribeSessionId
      if (
        meeting === undefined ||
        session === undefined ||
        meeting.scribeState === 'gone' ||
        (meeting.phase !== 'recording' && meeting.phase !== 'finishing')
      ) {
        throw new CapabilityError('UNAVAILABLE', 'this meeting has no scribe running')
      }
      const r = rt(id)
      const report = r.report
      const message =
        kind === 'minutes' ? groupsChangeMessage(text, report) : tellMessage(text, report)
      if (report === 'reply' && (meeting.scribeState === 'working' || r.sending)) {
        if (!(await new Promise<boolean>((sent) => r.waiting.push({ text: message, sent })))) {
          throw new CapabilityError('UNAVAILABLE', 'the scribe did not take the message')
        }
        reached(meeting)
        setState(meeting, 'working')
        return
      }
      if ((await deliver(session, message)) !== true) {
        throw new CapabilityError('UNAVAILABLE', 'the scribe did not take the message')
      }
      reached(meeting)
      setState(meeting, 'working')
    },

    through(id) {
      const cursor = deps.host.get(id)?.meeting.scribeCursor ?? -1
      return Math.max(cursor, runtimes.get(id)?.inflight ?? -1)
    },

    async finish(id, deadline) {
      const pending = launching.get(id)
      if (pending !== undefined) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const wait = Math.min(LAUNCH_WAIT_MS, Math.max(0, deadline - now()))
        await Promise.race([
          pending,
          new Promise<void>((resolve) => (timer = setTimeout(resolve, wait))),
        ])
        clearTimeout(timer)
        over.add(id)
      }
      const meeting = deps.host.get(id)?.meeting
      if (
        meeting === undefined ||
        meeting.scribeSessionId === undefined ||
        meeting.scribeState === 'off'
      ) {
        return Promise.resolve()
      }
      const r = rt(id)
      const session = meeting.scribeSessionId
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => done(), Math.max(0, deadline - now()))
        const done = () => {
          clearTimeout(timer)
          if (r.final?.timer !== undefined) clearTimeout(r.final.timer)
          if (r.statusTimer !== null) clearTimeout(r.statusTimer)
          r.statusTimer = null
          if (r.final !== null) r.final = null
          resolve()
        }
        r.final = { sent: false, sawWorking: false, done }
        tryFinal(id)
      })
      dropWaiting(r)
      if (r.report === 'reply') void deps.agent.stop(session).catch(() => {})
    },

    end(id, session) {
      over.delete(id)
      const r = runtimes.get(id)
      if (r === undefined) return
      if (r.timer !== null) clearTimeout(r.timer)
      if (r.statusTimer !== null) clearTimeout(r.statusTimer)
      r.final?.done()
      dropWaiting(r)
      runtimes.delete(id)
      if (r.report === 'reply' && session !== undefined) {
        void deps.agent.stop(session).catch(() => {})
      }
    },

    dispose() {
      disposed = true
      for (const [id, r] of runtimes) {
        if (r.timer !== null) clearTimeout(r.timer)
        if (r.statusTimer !== null) clearTimeout(r.statusTimer)
        r.final?.done()
        dropWaiting(r)
        const session = deps.host.get(id)?.meeting.scribeSessionId
        if (r.report === 'reply' && session !== undefined) {
          void deps.agent.stop(session).catch(() => {})
        }
      }
      runtimes.clear()
      over.clear()
    },
  }
  return scribe
}
