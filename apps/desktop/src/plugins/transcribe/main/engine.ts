import { isLocalOnlyPath, localDate, type AgentProviderId } from '@holi/shared'
import { randomBytes } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { CapabilityError } from '../../../main/plugin-api'
import type {
  Card,
  ChunkInfo,
  MeetingBlock,
  MeetingProfile,
  MeetingState,
  MeetingSummary,
  Segment,
  SendTarget,
  SpeechService,
  Topic,
  TopicField,
} from '../shared/meeting'
import { tidyJoins } from '../shared/joins'
import { clock } from '../shared/scribe-prompt'
import { keyRefused, transcribe, type Fetch } from './asr'
import { buildBrief, cardSpec } from './build'
import { applyPatch, requote, taskCard, type CardPatch, type TaskRequest } from './cards'
import { renderMinutes } from './minutes'
import {
  lineAt,
  MEETING_SUFFIX,
  MINUTES_FILES,
  speakerName,
  TRANSCRIPT_FILE,
} from '../shared/meeting'
import { DEFAULT_ASR_MODEL, DEFAULT_PROFILE, type Profiles } from './profiles'
import { relatedWindows, type Related } from './related'
import { isSyv } from './speech-service'
import {
  createScribe,
  type AgentCalls,
  type Scribe,
  type ScribeNotes,
  type TellKind,
} from './scribe'
import { stitch, type ChunkSegment } from './stitcher'
import {
  applyGroup,
  closeTopics,
  editTopic,
  extendTopics,
  joinTopic,
  mergeTopic,
  separateTopic,
  parseGroup,
  splitTopic,
  type TopicPatch,
} from './topics'
import { transcribeChunk, type ChunkVad } from './vad'
import { parseWav, wavSeconds, type Pcm } from './wav'

const UPLOAD_RETRY_MS = [1000, 3000, 9000, 27_000] as const
const SERVICE_RETRY_MS = 10_000
const CONCURRENCY = 2
const FINISH_MS = 3 * 60_000
const EMIT_MS = 250
const PERSIST_MS = 500
const FILES_MS = 2000
const LEGACY_NO_KEY = "SYV_API_KEY is not set in the vault's .env.local"
const NO_KEY = 'no speech key is set'
const LOST = 'never reached Holi'
const BAD_KEY = 'the speech key was refused'
const BLOCK_ERROR: Record<MeetingBlock, string> = {
  'no-key': NO_KEY,
  'bad-key': BAD_KEY,
  'no-service': 'the chosen speech service cannot be read',
}

const blockedFailure = (c: ChunkInfo): boolean =>
  (c.state === 'failed' || c.state === 'queued') &&
  (c.reason === 'no-key' ||
    c.reason === 'bad-key' ||
    c.reason === 'no-service' ||
    savedKeyFailure(c.error))

const savedKeyFailure = (error: string | undefined): boolean =>
  error !== undefined &&
  (error === LEGACY_NO_KEY ||
    error === NO_KEY ||
    error === BAD_KEY ||
    /^transcription failed: 40[13]\b/.test(error))

const MAX_CHUNK_BYTES = 16 * 1024 * 1024
const GONE_MS = 5000

const REMOVED = '.removed'
const REMOVED_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const NOT_RECORDED = 'Not recorded yet: open this meeting and press Record.'
const PLACEHOLDER_HEAD = '---\nmeeting: not recorded\n---\n'
const CLONE_FILE = '.holi/meetings.local.json'
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const MARK = /^---\nmeeting: ([0-9a-f]{12})\n---\n/

interface Stored {
  version: 1
  remote: string
  meeting: MeetingState
  profile: MeetingProfile
  next: number
  pending: Record<number, ChunkSegment[]>
  notes?: ScribeNotes
  marked?: true
  clone?: string
}

interface Live {
  stored: Stored
  received: Map<number, number>
  skip: Set<number>
  revived: Set<number>
  persistTimer: ReturnType<typeof setTimeout> | null
  filesTimer: ReturnType<typeof setTimeout> | null
  emitTimer: ReturnType<typeof setTimeout> | null
  lastEmit: number
  written: Map<string, string>
  inflight: Set<number>
  flushed: Array<() => void>
  parked: Set<number>
  rescued: boolean
  fresh: boolean
}

interface TaskCalls {
  createTask(args: { title: string; folder: string; description: string }): Promise<{
    path: string
  }>
  updateTask(args: { path: string; description: string }): Promise<void>
}

interface HoliCalls {
  sendToHoli(args: { holi: string; path: string }): Promise<{ sessionId: string }>
}

interface SendOptions {
  context?: string
  target?: SendTarget
}

export interface MeetingsDeps {
  dir: string
  remote: string
  root: string
  profiles: Pick<Profiles, 'get' | 'list'>
  fetch: Fetch
  apiKey(service: SpeechService): Promise<string | null>
  service(): Promise<SpeechService | null>
  writeFile(rel: string, text: string, guard?: () => Promise<boolean>): Promise<boolean | void>
  folderExists(rel: string): Promise<boolean>
  removeFiles(
    rels: readonly string[],
    folder: string,
    guard?: () => Promise<boolean>,
  ): Promise<boolean | void>
  readHead(rel: string): Promise<string | null>
  folders(): readonly string[]
  emit(name: 'meeting' | 'meetings' | 'meeting-removed', payload: unknown): void
  agent: AgentCalls & TaskCalls & HoliCalls
  provider(): Promise<AgentProviderId>
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void
  now?: () => number
  vad?: ChunkVad
}

export interface Meetings {
  load(): Promise<void>
  start(args: { title?: string; profileId?: string; folder?: string; path?: string }): Promise<{
    meetingId: string
  }>
  prepare(args: { folder: string; title: string }): Promise<{ path: string }>
  chunk(args: {
    meetingId: string
    n: number
    start: number
    duration: number
    audio: Uint8Array
  }): Promise<void>
  lose(args: { meetingId: string; n: number; start: number; duration: number }): Promise<void>
  stop(meetingId: string): Promise<void>
  drain(ms: number): Promise<void>
  get(meetingId: string): Promise<MeetingState>
  list(): MeetingSummary[]
  rename(meetingId: string, title: string): Promise<MeetingSummary>
  remove(meetingId: string): Promise<void>
  follow(): Promise<void>
  patchCard(meetingId: string, cardId: string, patch: CardPatch): Promise<Card>
  build(
    meetingId: string,
    cardId: string,
    opts?: SendOptions,
  ): Promise<{ sessionId: string; card: Card }>
  tell(meetingId: string, text: string, kind?: TellKind): Promise<void>
  summarise(meetingId: string): Promise<void>
  restartScribe(meetingId: string): Promise<void>
  createTask(meetingId: string, req: TaskRequest): Promise<Card>
  related(meetingId: string, query: string, exclude: readonly number[]): Promise<Related[]>
  splitGroup(meetingId: string, i: number): Promise<Topic[]>
  mergeGroup(meetingId: string, groupId: string): Promise<Topic[]>
  joinGroup(meetingId: string, groupId: string, into: string): Promise<Topic[]>
  separateGroup(meetingId: string, groupId: string): Promise<Topic[]>
  editGroup(meetingId: string, groupId: string, patch: TopicPatch): Promise<Topic>
  editSegment(meetingId: string, i: number, text: string): Promise<Segment>
  replaceText(
    meetingId: string,
    find: string,
    replacement: string,
    all: boolean,
  ): Promise<Segment[]>
  exportMinutes(meetingId: string, out: string): Promise<{ path: string; vaultPath: string | null }>
  scribing(session: string): { meeting: MeetingState; profile: MeetingProfile }
  group(session: string, json: string): Promise<{ topic: Topic; kept: TopicField[] }>
  scribe: Scribe
  wake(): void
  dispose(): Promise<void>
}

const pad = (n: number) => String(n).padStart(2, '0')
const DEFAULT_PARENT = 'Meetings'
export const MAX_TITLE = 120

function meetingTitle(title: string): string {
  return Array.from(title.replace(/\s+/g, ' ').trim()).slice(0, MAX_TITLE).join('')
}

function folderTitle(title: string, remaining: number): string {
  const cleaned = Array.from(
    title
      .replace(/\p{Cf}/gu, '')
      .replace(/[/\\:*?"<>|\p{Cc}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+|\.+$/g, ''),
  )
    .slice(0, 80)
    .filter((character) => {
      remaining -= Buffer.byteLength(character)
      return remaining >= 0
    })
    .join('')
    .trim()
  return cleaned === '' ? 'Meeting' : cleaned
}

const summaryOf = (m: MeetingState): MeetingSummary => ({
  id: m.id,
  title: m.title,
  startedAt: m.startedAt,
  phase: m.phase,
  cards: m.cards.length,
  folder: m.folder,
})

const minutesFile = (folder: string, profile: MeetingProfile): string =>
  `${folder}/${profile.shareMinutes ? MINUTES_FILES.shared : MINUTES_FILES.local}`

function normalTopic(t: Topic): Topic {
  const old = t as Omit<Topic, 'summary'> & { summary: unknown }
  const summary = Array.isArray(old.summary)
    ? (old.summary as string[])
    : typeof old.summary === 'string' && old.summary !== ''
      ? [old.summary]
      : []
  return {
    ...t,
    summary,
    open: t.open === true,
    decisions: t.decisions ?? [],
    questions: t.questions ?? [],
    suggestions: t.suggestions ?? [],
  }
}

function transcriptMarkdown(m: MeetingState): string {
  const lines = [
    '---',
    `meeting: ${m.id}`,
    '---',
    '',
    `# ${m.title}`,
    '',
    `Transcript of the meeting on ${localDate(new Date(m.startedAt))}, transcribed automatically: words can be misheard.`,
  ]
  let speaker: string | null = null
  const topicAt = new Map(m.topics.map((t) => [t.lines[0], t]))
  for (const s of m.segments) {
    const topic = topicAt.get(s.i)
    if (topic !== undefined) {
      const name = topic.title !== '' ? topic.title : topic.open ? 'Now' : 'Untitled'
      lines.push('', `## ${name} · ${clock(topic.start)}`)
      speaker = null
    }
    if (s.speaker !== speaker) {
      lines.push('', `**${speakerName(s.speaker)}** · ${clock(s.start)}`, '')
      speaker = s.speaker
      lines.push(s.text)
    } else {
      lines[lines.length - 1] += ` ${s.text}`
    }
  }
  return `${lines.join('\n')}\n`
}

export function createMeetings(deps: MeetingsDeps): Meetings {
  const now = deps.now ?? Date.now
  const live = new Map<string, Live>()
  const summaries = new Map<string, MeetingSummary>()
  const queue: Array<{ id: string; n: number }> = []
  let active = 0
  let disposed = false
  let lastList = ''
  let badKey: string | null = null
  let keyEpoch = 0
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()

  const dirOf = (id: string) => join(deps.dir, id)

  async function purgeRemoved(): Promise<void> {
    const dir = join(deps.dir, REMOVED)
    const cutoff = now() - REMOVED_DAYS * DAY_MS
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const at = Number(/^[0-9a-f]{12}-(\d+)$/.exec(name)?.[1])
      if (Number.isFinite(at) && at < cutoff) {
        await rm(join(dir, name), { recursive: true, force: true, maxRetries: 3 }).catch(
          (err: unknown) => deps.log('warn', `meetings: could not erase ${name}: ${String(err)}`),
        )
      }
    }
  }
  const wavOf = (id: string, n: number) => join(dirOf(id), `chunk-${n}.wav`)

  const scribe = createScribe({
    agent: deps.agent,
    log: deps.log,
    now,
    provider: deps.provider,
    group: (session, json) => api.group(session, json),
    host: {
      get: (id) => {
        const l = live.get(id)
        return l === undefined
          ? undefined
          : { meeting: l.stored.meeting, profile: l.stored.profile, notes: notesOf(l) }
      },
      live: () =>
        [...live.values()]
          .filter((l) => !l.rescued)
          .map((l) => l.stored.meeting)
          .filter((m) => m.phase === 'recording' || m.phase === 'finishing'),
      changed: (id) => changed(id),
    },
  })

  const notesOf = (l: Live): ScribeNotes => (l.stored.notes ??= { corrections: {} })

  const away = new Set<string>()
  let cloneId: string | null = null
  const cloneOf = new Map<string, string | undefined>()
  const missing = new Map<string, number>()
  let followTimer: ReturnType<typeof setTimeout> | null = null
  let serviceTimer: ReturnType<typeof setTimeout> | null = null
  let following: Promise<void> = Promise.resolve()

  const summarize = (m: MeetingState): MeetingSummary =>
    away.has(m.id) ? { ...summaryOf(m), away: true } : summaryOf(m)

  type Mark = { kind: 'meeting'; id: string } | { kind: 'absent' | 'placeholder' | 'unmarked' }

  async function markAt(folder: string): Promise<Mark> {
    const head = await deps.readHead(`${folder}/${TRANSCRIPT_FILE}`).catch(() => null)
    if (head === null) return { kind: 'absent' }
    const id = MARK.exec(head)?.[1]
    if (id !== undefined) return { kind: 'meeting', id }
    const placeholder = head.startsWith(PLACEHOLDER_HEAD) || head.includes(NOT_RECORDED)
    return { kind: placeholder ? 'placeholder' : 'unmarked' }
  }

  async function mayWrite(l: Live, adopt = false): Promise<boolean> {
    const mark = await markAt(l.stored.meeting.folder)
    if (mark.kind === 'meeting') return mark.id === l.stored.meeting.id
    if (adopt) return mark.kind === 'absent'
    if (l.stored.marked === true) return false
    if (mark.kind === 'unmarked') return !l.fresh
    return l.fresh
  }

  function followAfter(ms: number): void {
    if (followTimer !== null || disposed) return
    followTimer = setTimeout(() => {
      followTimer = null
      void follow()
    }, ms)
  }
  const followSoon = () => followAfter(250)

  function follow(): Promise<void> {
    const run = following.then(followNow, followNow)
    following = run.catch((err: unknown) =>
      deps.log('error', `meeting: could not follow the vault: ${String(err)}`),
    )
    return run
  }

  function setAway(id: string, on: boolean): void {
    if (away.has(id) === on) return
    if (on) away.add(id)
    else away.delete(id)
    const s = summaries.get(id)
    if (s !== undefined) {
      const { away: _was, ...rest } = s
      summaries.set(id, on ? { ...rest, away: true } : rest)
    }
    emitList()
  }

  async function followNow(): Promise<void> {
    if (disposed) return
    let marked: Map<string, string[]> | null = null
    const markedFolders = async (): Promise<Map<string, string[]>> => {
      if (marked !== null) return marked
      const found = new Map<string, string[]>()
      for (const dir of deps.folders()) {
        const mark = await markAt(dir)
        if (mark.kind === 'meeting') found.set(mark.id, [...(found.get(mark.id) ?? []), dir])
      }
      marked = found
      return found
    }
    for (const [id, summary] of [...summaries]) {
      if (deleted.has(id) || disposed) continue
      const l = live.get(id)
      if (l?.fresh === true) continue
      const mark = await markAt(summary.folder)
      if (mark.kind === 'meeting' && mark.id === id) {
        missing.delete(id)
        setAway(id, false)
        await noteClone(id)
        continue
      }
      const candidates = (await markedFolders()).get(id) ?? []
      const moved =
        candidates.find((dir) => dir.endsWith(MEETING_SUFFIX)) ??
        (summary.folder.endsWith(MEETING_SUFFIX) || (await deps.folderExists(summary.folder))
          ? undefined
          : candidates.find((dir) => parentOf(dir) === parentOf(summary.folder)))
      if (moved !== undefined) {
        await relocate(id, moved)
        continue
      }
      const stored = l?.stored ?? (await readStored(id))
      if (stored === null) continue
      if (stored.marked !== true) {
        if (mark.kind === 'unmarked') {
          setAway(id, false)
          await writeFiles(await open(id))
        } else setAway(id, true)
        continue
      }
      const since = missing.get(id)
      if (since === undefined) {
        missing.set(id, now())
        followAfter(GONE_MS)
      } else if (now() - since >= GONE_MS) {
        if (await deps.folderExists(summary.folder)) {
          if (mark.kind === 'absent') await adopt(id)
          else setAway(id, true)
        } else if (
          (cloneId !== null && cloneOf.get(id) === cloneId) ||
          sharesFiles(stored.meeting)
        ) {
          await gone(id)
        } else await adopt(id)
      } else {
        followAfter(GONE_MS - (now() - since))
      }
    }
  }

  async function relocate(id: string, to: string): Promise<void> {
    const l = await open(id)
    const m = l.stored.meeting
    const from = m.folder
    const moved = (p: string): string =>
      p === from || p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p
    m.folder = to
    if (m.minutesPath !== undefined) m.minutesPath = moved(m.minutesPath)
    m.cards = m.cards.map((c) =>
      c.taskPath === undefined ? c : { ...c, taskPath: moved(c.taskPath) },
    )
    l.written = new Map()
    missing.delete(id)
    away.delete(id)
    deps.log('info', `meeting "${m.title}": its folder is now ${to}`)
    changed(id)
    if ((await markAt(from)).kind === 'absent' && (await deps.folderExists(from))) {
      const left = [TRANSCRIPT_FILE, MINUTES_FILES.local, MINUTES_FILES.shared]
      await deps
        .removeFiles(
          left.map((name) => `${from}/${name}`),
          from,
          async () => (await markAt(from)).kind === 'absent',
        )
        .catch(() => {})
    }
  }

  async function adopt(id: string): Promise<void> {
    missing.delete(id)
    const l = await open(id)
    l.written = new Map()
    deps.log('info', `meeting "${l.stored.meeting.title}": its transcript is written again`)
    await writeFiles(l, true)
  }

  const sharesFiles = (m: MeetingState): boolean =>
    [m.minutes.trim() === '' ? undefined : m.minutesPath, ...m.cards.map((c) => c.taskPath)].some(
      (path) => path !== undefined && path.startsWith(`${m.folder}/`) && !isLocalOnlyPath(path),
    )

  async function noteClone(id: string): Promise<void> {
    if (cloneId === null || cloneOf.get(id) === cloneId) return
    cloneOf.set(id, cloneId)
    const l = live.get(id)
    if (l !== undefined) {
      l.stored.clone = cloneId
      persistSoon(l)
      return
    }
    const stored = await readStored(id)
    if (stored === null || deleted.has(id)) return
    stored.clone = cloneId
    await persistStored(stored).catch(() => {})
  }

  async function loadClone(): Promise<string | null> {
    const text = await deps.readHead(CLONE_FILE).catch(() => null)
    try {
      const clone = (JSON.parse(text ?? '') as { clone?: unknown }).clone
      if (typeof clone === 'string' && /^[0-9a-f]{12}$/.test(clone)) return clone
    } catch {}
    const clone = randomBytes(6).toString('hex')
    try {
      await deps.writeFile(CLONE_FILE, `${JSON.stringify({ clone })}\n`)
      return clone
    } catch (err) {
      deps.log('warn', `meetings: could not write ${CLONE_FILE}: ${String(err)}`)
      return clone
    }
  }

  async function gone(id: string): Promise<void> {
    const l = live.get(id)
    const title = l?.stored.meeting.title ?? summaries.get(id)?.title ?? id
    const phase = l?.stored.meeting.phase ?? summaries.get(id)?.phase
    if (phase === 'recording' || phase === 'finishing') {
      deps.emit('meeting-removed', { meetingId: id })
    }
    await forget(id, true)
    deps.log(
      'info',
      `meeting "${title}": its folder was deleted, so the meeting was too (kept aside for ${REMOVED_DAYS} days)`,
    )
  }

  async function forget(id: string, keep = false): Promise<void> {
    const l = live.get(id)
    if (l !== undefined) {
      for (const timer of [l.persistTimer, l.filesTimer, l.emitTimer]) {
        if (timer !== null) clearTimeout(timer)
      }
    }
    deleted.add(id)
    scribe.end(id, l?.stored.meeting.scribeSessionId)
    live.delete(id)
    summaries.delete(id)
    missing.delete(id)
    away.delete(id)
    await saving.get(id)?.catch(() => {})
    const kept =
      keep &&
      (await mkdir(join(deps.dir, REMOVED), { recursive: true })
        .then(() => rename(dirOf(id), join(deps.dir, REMOVED, `${id}-${now()}`)))
        .then(
          () => true,
          () => false,
        ))
    if (!kept) await rm(dirOf(id), { recursive: true, force: true, maxRetries: 3 })
    emitList()
  }

  const scribeListens = (l: Live): boolean => {
    const m = l.stored.meeting
    return (
      !l.rescued &&
      m.scribeSessionId !== undefined &&
      (m.phase === 'recording' || m.phase === 'finishing')
    )
  }

  const stopped: Array<() => void> = []

  const deleted = new Set<string>()
  const saving = new Map<string, Promise<void>>()

  async function persist(l: Live): Promise<void> {
    if (l.persistTimer !== null) clearTimeout(l.persistTimer)
    l.persistTimer = null
    await persistStored(l.stored)
  }

  async function persistStored(stored: Stored): Promise<void> {
    const id = stored.meeting.id
    if (deleted.has(id)) return
    const clone = cloneOf.get(id)
    if (clone !== undefined) stored.clone = clone
    const save = (async () => {
      await saving.get(id)?.catch(() => {})
      if (deleted.has(id)) return
      await mkdir(dirOf(id), { recursive: true })
      const path = join(dirOf(id), 'state.json')
      const tmp = `${path}.${randomBytes(3).toString('hex')}.tmp`
      await writeFile(tmp, JSON.stringify(stored), 'utf8')
      await rename(tmp, path)
    })()
    saving.set(id, save)
    try {
      await save
    } finally {
      if (saving.get(id) === save) saving.delete(id)
    }
  }

  const persistSoon = (l: Live) => {
    if (l.persistTimer !== null || disposed) return
    l.persistTimer = setTimeout(() => {
      l.persistTimer = null
      void persist(l).catch((err: unknown) =>
        deps.log('error', `meeting: could not save ${l.stored.meeting.id}: ${String(err)}`),
      )
    }, PERSIST_MS)
  }

  async function writeFiles(l: Live, adopt = false): Promise<void> {
    if (l.filesTimer !== null) clearTimeout(l.filesTimer)
    l.filesTimer = null
    if (deleted.has(l.stored.meeting.id)) return
    const { meeting, profile } = l.stored
    const own = () => mayWrite(l, adopt)
    if (!(await own())) {
      followSoon()
      return
    }
    const files: Array<[string, string]> = [
      [`${meeting.folder}/${TRANSCRIPT_FILE}`, transcriptMarkdown(meeting)],
    ]
    if (meeting.minutes.trim() !== '') {
      files.push([minutesFile(meeting.folder, profile), `${meeting.minutes.trimEnd()}\n`])
    }
    for (const [rel, text] of files) {
      if (l.written.get(rel) === text) continue
      try {
        const guard = rel.endsWith(`/${TRANSCRIPT_FILE}`) ? own : () => mayWrite(l)
        if ((await deps.writeFile(rel, text, guard)) === false) {
          followSoon()
          return
        }
        l.written.set(rel, text)
        if (rel.endsWith(`/${TRANSCRIPT_FILE}`) && l.stored.marked !== true) {
          l.stored.marked = true
          l.fresh = false
          persistSoon(l)
        }
        if (rel.endsWith(`/${TRANSCRIPT_FILE}`)) await noteClone(l.stored.meeting.id)
      } catch (err) {
        deps.log('error', `meeting: could not write ${rel}: ${String(err)}`)
      }
    }
  }

  const filesSoon = (l: Live) => {
    if (l.filesTimer !== null || disposed) return
    l.filesTimer = setTimeout(() => {
      l.filesTimer = null
      void writeFiles(l)
    }, FILES_MS)
  }

  function emitList(): void {
    const list = [...summaries.values()].sort((a, b) => b.startedAt - a.startedAt)
    const text = JSON.stringify(list)
    if (text === lastList) return
    lastList = text
    deps.emit('meetings', list)
  }

  function emitMeeting(l: Live): void {
    if (l.emitTimer !== null) return
    const wait = l.lastEmit + EMIT_MS - now()
    const send = () => {
      l.emitTimer = null
      l.lastEmit = now()
      deps.emit('meeting', l.stored.meeting)
    }
    if (wait <= 0) send()
    else l.emitTimer = setTimeout(send, wait)
  }

  function changed(id: string): void {
    const l = live.get(id)
    if (l === undefined || disposed || deleted.has(id)) return
    const m = l.stored.meeting
    m.topics = tidyJoins(m.topics)
    if (m.topics.length > 0) m.minutes = renderMinutes(m, l.stored.profile.language)
    summaries.set(id, summarize(m))
    persistSoon(l)
    filesSoon(l)
    emitMeeting(l)
    emitList()
  }

  function liveOf(stored: Stored): Live {
    return {
      stored,
      received: new Map(),
      skip: new Set(),
      revived: new Set(),
      persistTimer: null,
      filesTimer: null,
      emitTimer: null,
      lastEmit: 0,
      written: new Map(),
      inflight: new Set(),
      flushed: [],
      parked: new Set(),
      rescued: false,
      fresh: false,
    }
  }

  async function readStored(id: string): Promise<Stored | null> {
    const text = await readFile(join(dirOf(id), 'state.json'), 'utf8').catch(() => null)
    if (text === null) return null
    try {
      const stored = JSON.parse(text) as Stored
      if (stored.version !== 1 || stored.remote !== deps.remote) return null
      stored.meeting.minutesPath ??= minutesFile(stored.meeting.folder, stored.profile)
      stored.meeting.topics = (stored.meeting.topics ?? []).map(normalTopic)
      return stored
    } catch {
      return null
    }
  }

  const defaultTitle = (at: number): string => {
    const d = new Date(at)
    return `Meeting ${pad(d.getHours())}.${pad(d.getMinutes())}`
  }

  async function freeFolder(parent: string, name: string, at: number) {
    const day = localDate(new Date(at))
    const candidate = (counter: string) => {
      const suffix = counter + MEETING_SUFFIX
      const title = folderTitle(name, 255 - Buffer.byteLength(day + ' ' + suffix))
      return `${parent === '' ? '' : `${parent}/`}${day} ${title}${suffix}`
    }
    let counter = ''
    let folder = candidate(counter)
    const taken = new Set([...summaries.values()].map((s) => s.folder))
    for (let k = 2; taken.has(folder) || (await exists(join(deps.root, folder))); k++) {
      counter = ` (${k})`
      folder = candidate(counter)
    }
    return { folder, counter }
  }

  const loading = new Map<string, Promise<Live>>()

  function open(id: string): Promise<Live> {
    const known = live.get(id)
    if (known !== undefined) return Promise.resolve(known)
    const pending = loading.get(id)
    if (pending !== undefined) return pending
    if (!/^[0-9a-f]{12}$/.test(id) || !summaries.has(id)) {
      return Promise.reject(new CapabilityError('NOT_FOUND', `no meeting ${id}`))
    }
    const load = (async () => {
      const stored = await readStored(id)
      if (stored === null || deleted.has(id)) {
        throw new CapabilityError('NOT_FOUND', `no meeting ${id}`)
      }
      const l = live.get(id) ?? liveOf(stored)
      live.set(id, l)
      return l
    })().finally(() => loading.delete(id))
    loading.set(id, load)
    return load
  }

  function enqueue(id: string, n: number): void {
    if (queue.some((q) => q.id === id && q.n === n)) return
    queue.push({ id, n })
    pump()
  }

  function pump(): void {
    while (!disposed && active < CONCURRENCY && queue.length > 0) {
      const job = queue.shift()!
      active++
      live.get(job.id)?.inflight.add(job.n)
      void upload(job.id, job.n).finally(() => {
        active--
        live.get(job.id)?.inflight.delete(job.n)
        settled(job.id)
        pump()
      })
    }
  }

  function settled(id: string): void {
    const l = live.get(id)
    if (l === undefined) return
    const busy =
      l.inflight.size > 0 ||
      l.stored.meeting.chunks.some((c) => c.state === 'queued' || c.state === 'uploading')
    if (busy) return
    for (const resolve of l.flushed.splice(0)) resolve()
  }

  function retryLater(id: string, n: number, ms: number): void {
    const timer = setTimeout(() => {
      retryTimers.delete(timer)
      enqueue(id, n)
    }, ms)
    retryTimers.add(timer)
  }

  const staleEpoch = Symbol('stale service epoch')

  async function upload(id: string, n: number): Promise<void> {
    const l = live.get(id)
    const chunk = l?.stored.meeting.chunks.find((c) => c.n === n)
    if (l === undefined || chunk === undefined || chunk.state === 'done') return
    const { meeting, profile } = l.stored
    const epoch = keyEpoch
    const stale = () => epoch !== keyEpoch
    const requeue = () => {
      chunk.state = 'queued'
      chunk.tries = 0
      delete chunk.error
      changed(id)
      enqueue(id, n)
    }
    const service = await deps.service().catch((err: unknown) => {
      if (stale()) return null
      throw err
    })
    if (disposed) return
    if (stale()) {
      requeue()
      return
    }
    if (service === null) {
      park(l, chunk, 'no-service')
      awaitService()
      return
    }
    const apiKey = await deps.apiKey(service).catch(() => null)
    if (disposed) return
    if (stale()) {
      requeue()
      return
    }
    const missing = isSyv(service) && (apiKey === null || apiKey === '')
    if (missing || (apiKey !== null && apiKey === badKey)) {
      park(l, chunk, missing ? 'no-key' : 'bad-key')
      return
    }
    chunk.state = 'uploading'
    chunk.tries++
    changed(id)
    let pcm: Pcm
    try {
      pcm = parseWav(new Uint8Array(await readFile(wavOf(id, n))))
      if (stale()) {
        requeue()
        return
      }
    } catch (err) {
      chunk.state = 'failed'
      chunk.error = err instanceof Error ? err.message : String(err)
      l.skip.add(n)
      restitch(l, false)
      changed(id)
      return
    }
    try {
      const ask = (wav: Uint8Array) => {
        if (stale()) throw staleEpoch
        return transcribe(deps.fetch, {
          service,
          wav,
          apiKey,
          model: isSyv(service) ? (profile.asrModel ?? DEFAULT_ASR_MODEL) : (service.model ?? ''),
          language: profile.language,
          diarize: profile.roomDiarize === true,
          vocab: profile.glossary.map((g) => g.term),
          duration: chunk.duration,
        })
      }
      const roomDiarize = profile.roomDiarize === true
      const segments = await transcribeChunk({ pcm, chunk, roomDiarize, vad: deps.vad, ask })
      if (disposed) return
      if (stale()) {
        requeue()
        return
      }
      l.stored.pending[n] = segments
      chunk.state = 'done'
      delete chunk.error
      const received = l.received.get(n)
      if (received !== undefined) chunk.latencyMs = now() - received
      restitch(l, false)
      await persist(l)
      if (!profile.keepAudio) await rm(wavOf(id, n), { force: true })
      changed(id)
      if (!l.rescued) scribe.feed(id)
      release()
      for (const c of meeting.chunks) {
        if (c.state === 'failed' && !l.skip.has(c.n) && !l.revived.has(c.n)) {
          l.revived.add(c.n)
          c.state = 'queued'
          c.tries = 0
          enqueue(id, c.n)
        }
      }
    } catch (err) {
      if (disposed) return
      if (err === staleEpoch || stale()) {
        requeue()
        return
      }
      if (keyRefused(err)) {
        badKey = apiKey
        park(l, chunk, 'bad-key')
        return
      }
      chunk.error = err instanceof Error ? err.message : String(err)
      const wait = UPLOAD_RETRY_MS[chunk.tries - 1]
      if (wait === undefined) {
        chunk.state = 'failed'
        deps.log('warn', `meeting "${meeting.title}": chunk ${n} failed: ${chunk.error}`)
        if (meeting.phase === 'finishing') {
          l.skip.add(n)
          restitch(l, false)
        }
      } else {
        chunk.state = 'queued'
        retryLater(id, n, wait)
      }
      changed(id)
    }
  }

  function park(l: Live, chunk: ChunkInfo, why: MeetingBlock): void {
    chunk.state = 'queued'
    chunk.tries = 0
    chunk.error = BLOCK_ERROR[why]
    chunk.reason = why
    l.parked.add(chunk.n)
    l.stored.meeting.blocked = why
    changed(l.stored.meeting.id)
  }

  function awaitService(): void {
    if (serviceTimer !== null || disposed) return
    serviceTimer = setTimeout(() => {
      serviceTimer = null
      void deps.service().then((service) => {
        if (disposed) return
        if (service === null) awaitService()
        else release()
      })
    }, SERVICE_RETRY_MS)
  }

  function release(): void {
    for (const l of live.values()) {
      const { meeting } = l.stored
      if (l.parked.size === 0 && meeting.blocked === undefined) continue
      const parked = [...l.parked].sort((a, b) => a - b)
      l.parked.clear()
      delete meeting.blocked
      for (const n of parked) {
        const c = meeting.chunks.find((x) => x.n === n)
        if (c?.state !== 'queued') continue
        delete c.error
        delete c.reason
        enqueue(meeting.id, n)
      }
      changed(meeting.id)
    }
  }

  function restitch(l: Live, final: boolean): void {
    const { meeting } = l.stored
    const result = stitch(
      { segments: meeting.segments, next: l.stored.next, pending: l.stored.pending },
      { skip: l.skip, final },
    )
    meeting.segments = result.state.segments
    meeting.topics = extendTopics(meeting.topics, meeting.segments)
    l.stored.next = result.state.next
    l.stored.pending = result.state.pending
    for (const { segment: s, reason } of result.dropped) {
      const text = s.text.length > 80 ? `${s.text.slice(0, 80)}…` : s.text
      deps.log(
        'debug',
        `meeting ${meeting.id}: dropped ${s.speaker} at ${s.start.toFixed(1)}s (${reason}): ${JSON.stringify(text)}`,
      )
    }
  }

  async function finish(id: string): Promise<void> {
    const l = live.get(id)
    if (l === undefined) return
    const { meeting } = l.stored
    for (const c of meeting.chunks) {
      if (c.state === 'failed' && !l.rescued && c.reason !== 'lost') {
        c.state = 'queued'
        c.tries = 0
        enqueue(id, c.n)
      }
    }
    await new Promise<void>((resolve) => {
      l.flushed.push(resolve)
      settled(id)
    })
    if (disposed) return
    for (const c of meeting.chunks) if (c.state === 'failed') l.skip.add(c.n)
    restitch(l, true)
    changed(id)
    await writeFiles(l)
    const deadline = now() + FINISH_MS
    if (!l.rescued) await scribe.finish(id, deadline)
    if (disposed) return
    meeting.topics = closeTopics(meeting.topics)
    meeting.phase =
      meeting.chunks.length > 0 && meeting.chunks.every((c) => c.state === 'failed')
        ? 'failed'
        : 'done'
    changed(id)
    await persist(l)
    await writeFiles(l)
  }

  function scribing(session: string): { meeting: MeetingState; profile: MeetingProfile } {
    for (const l of live.values()) {
      const m = l.stored.meeting
      if (m.scribeSessionId === session && (m.phase === 'recording' || m.phase === 'finishing')) {
        return { meeting: m, profile: l.stored.profile }
      }
    }
    throw new CapabilityError(
      'FORBIDDEN',
      'only the scribe of a meeting that is running may do this',
      'this command is for the meeting scribe session Holi started; do not retry',
    )
  }

  const specOf = (l: Live, card: Card, context?: string) => {
    const { meeting, profile } = l.stored
    const group = meeting.topics.find((t) => t.id === card.from?.topicId)
    return {
      meetingTitle: meeting.title,
      startedAt: meeting.startedAt,
      minutesPath: minutesFile(meeting.folder, profile),
      ...(context === undefined ? {} : { context }),
      ...(group === undefined || group.title === ''
        ? {}
        : {
            group: {
              title: group.title,
              summary: group.summary,
              start: group.start,
              end: group.end,
            },
          }),
    }
  }

  async function ensureTask(l: Live, card: Card, context?: string): Promise<string> {
    if (card.taskPath !== undefined) return card.taskPath
    const { path } = await deps.agent.createTask({
      title: card.title,
      folder: l.stored.meeting.folder,
      description: cardSpec(card, specOf(l, card, context)),
    })
    return path
  }

  async function sendableTask(l: Live, card: Card, context?: string): Promise<string> {
    if (card.taskPath === undefined) return ensureTask(l, card, context)
    try {
      await deps.agent.updateTask({
        path: card.taskPath,
        description: cardSpec(card, specOf(l, card, context)),
      })
    } catch (err) {
      deps.log('warn', `meeting: could not update the task ${card.taskPath}: ${String(err)}`)
      throw new CapabilityError(
        'UNAVAILABLE',
        `the task’s file could not be updated, so nothing was sent: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
    return card.taskPath
  }

  const sentSuggestions = (meeting: MeetingState): Set<string> =>
    new Set(
      meeting.cards.flatMap((c) =>
        c.from?.suggestionId === undefined ? [] : [c.from.suggestionId],
      ),
    )

  const topicOf = (meeting: MeetingState, groupId: string): number => {
    const at = meeting.topics.findIndex((t) => t.id === groupId)
    if (at < 0) throw new CapabilityError('NOT_FOUND', `no group ${groupId}`)
    return at
  }

  const cardOf = (l: Live, cardId: string): number => {
    const at = l.stored.meeting.cards.findIndex((c) => c.id === cardId)
    if (at < 0) throw new CapabilityError('NOT_FOUND', `no card ${cardId}`)
    return at
  }

  function correct(l: Live, at: number, text: string): Segment {
    const { meeting } = l.stored
    const seg = meeting.segments[at]!
    const edited: Segment = { ...seg, text, edited: true }
    meeting.segments[at] = edited
    requote(meeting, seg.i, now())
    if (scribeListens(l) && seg.i <= scribe.through(meeting.id)) {
      notesOf(l).corrections[seg.i] = text
      scribe.feed(meeting.id)
    }
    return edited
  }

  async function runOnAgent(
    name: string,
    prompt: string,
    profile: MeetingProfile,
  ): Promise<string> {
    const provider = await deps.provider()
    const res =
      provider === 'claude'
        ? await deps.agent.launch({
            name,
            prompt,
            permissions: 'guarded',
            ...(profile.buildModel === undefined ? {} : { model: profile.buildModel }),
            ...(profile.mcpConfig === undefined ? {} : { mcpConfig: profile.mcpConfig }),
          })
        : provider === 'pi'
          ? await deps.agent.launch({ name, prompt, provider })
          : await deps.agent.start({ name, prompt, provider })
    if (!res.ok) throw new CapabilityError('UNAVAILABLE', res.message)
    return res.sessionId
  }

  const sends = new Set<string>()

  async function send(
    meetingId: string,
    cardId: string,
    opts: SendOptions,
  ): Promise<{ sessionId: string; card: Card }> {
    const l = await open(meetingId)
    const { meeting, profile } = l.stored
    const at = cardOf(l, cardId)
    const before = meeting.cards[at]!
    if (before.status === 'building' && before.buildSessionId !== undefined) {
      throw new CapabilityError('CONFLICT', 'this card was sent already')
    }
    const { context } = opts
    const target: SendTarget = opts.target ?? { kind: 'agent' }
    const taskPath = await sendableTask(l, before, context)
    const card: Card = { ...meeting.cards[at]!, taskPath }
    meeting.cards[at] = card
    changed(meetingId)
    let sessionId: string
    if (target.kind === 'holi') {
      ;({ sessionId } = await deps.agent.sendToHoli({ holi: target.id, path: taskPath }))
    } else {
      sessionId = await runOnAgent(
        `${card.kind === 'action' ? 'Action' : 'Build'} · ${card.title}`,
        buildBrief(card, { ...specOf(l, card, context), taskPath, profile }),
        profile,
      )
    }
    const building: Card = {
      ...meeting.cards[at]!,
      status: 'building',
      buildSessionId: sessionId,
      target,
      updatedAt: now(),
    }
    meeting.cards[at] = building
    changed(meetingId)
    return { sessionId, card: building }
  }

  const api: Meetings = {
    async load() {
      await mkdir(deps.dir, { recursive: true })
      await purgeRemoved()
      cloneId = await loadClone()
      const ids = (await readdir(deps.dir).catch(() => [] as string[])).filter((id) =>
        /^[0-9a-f]{12}$/.test(id),
      )
      for (const id of ids) {
        const stored = await readStored(id)
        if (stored === null) continue
        summaries.set(id, summarize(stored.meeting))
        cloneOf.set(id, stored.clone)
        const m = stored.meeting
        if (m.phase === 'recording' || m.phase === 'finishing') {
          const l = liveOf(stored)
          live.set(id, l)
          await recover(l)
        } else {
          await rescue(stored)
        }
      }
      emitList()
    },

    async prepare({ folder: parent, title }) {
      const name = meetingTitle(title)
      const { folder: path, counter } = await freeFolder(
        parent,
        name === '' ? defaultTitle(now()) : name,
        now(),
      )
      await deps.writeFile(
        `${path}/${TRANSCRIPT_FILE}`,
        `${PLACEHOLDER_HEAD}# ${name === '' ? 'Meeting' : name}${counter}\n\n${NOT_RECORDED}\n`,
      )
      return { path }
    },

    async start({ title, profileId, folder: parent = DEFAULT_PARENT, path }) {
      const profile =
        profileId === undefined
          ? ((await deps.profiles.list())[0] ?? DEFAULT_PROFILE)
          : await deps.profiles.get(profileId)
      const at = now()
      const name = meetingTitle(title ?? '') || defaultTitle(at)
      const there = path === undefined ? null : (await markAt(path)).kind
      if (there === 'meeting') {
        throw new CapabilityError('CONFLICT', 'that folder has a meeting already')
      }
      if (there === 'unmarked') {
        throw new CapabilityError('CONFLICT', 'that folder holds a transcript of its own')
      }
      const folder = path ?? (await freeFolder(parent, name, at)).folder
      const id = randomBytes(6).toString('hex')
      const meeting: MeetingState = {
        id,
        title: name,
        profileId: profile.id,
        startedAt: at,
        phase: 'recording',
        segments: [],
        minutes: '',
        cards: [],
        topics: [],
        scribeState: 'off',
        scribeCursor: -1,
        chunks: [],
        folder,
        minutesPath: minutesFile(folder, profile),
      }
      const l = liveOf({ version: 1, remote: deps.remote, meeting, profile, next: 0, pending: {} })
      l.fresh = true
      live.set(id, l)
      await persist(l)
      await writeFiles(l)
      changed(id)
      void scribe.launch(id)
      return { meetingId: id }
    },

    async chunk({ meetingId, n, start, duration, audio }) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      if (meeting.chunks.some((c) => c.n === n)) return
      if (meeting.phase !== 'recording') {
        throw new CapabilityError('CONFLICT', 'this meeting is not recording')
      }
      if (audio.byteLength > MAX_CHUNK_BYTES) {
        throw new CapabilityError('BAD_REQUEST', 'the chunk is too large')
      }
      await mkdir(dirOf(meetingId), { recursive: true })
      await writeFile(wavOf(meetingId, n), audio)
      l.received.set(n, now())
      const info: ChunkInfo = { n, start, duration, state: 'queued', tries: 0 }
      meeting.chunks.push(info)
      meeting.chunks.sort((a, b) => a.n - b.n)
      await persist(l)
      changed(meetingId)
      enqueue(meetingId, n)
    },

    async lose({ meetingId, n, start, duration }) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      if (meeting.chunks.some((c) => c.n === n)) return
      if (meeting.phase !== 'recording' && meeting.phase !== 'finishing') return
      meeting.chunks.push({
        n,
        start,
        duration,
        state: 'failed',
        tries: 0,
        error: LOST,
        reason: 'lost',
      })
      meeting.chunks.sort((a, b) => a.n - b.n)
      l.skip.add(n)
      restitch(l, false)
      deps.log('warn', `meeting "${meeting.title}": chunk ${n} never reached Holi`)
      changed(meetingId)
      await persist(l)
      if (!l.rescued) scribe.feed(meetingId)
      settled(meetingId)
    },

    async stop(meetingId) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      if (meeting.phase !== 'recording') return
      meeting.phase = 'finishing'
      meeting.endedAt = now()
      for (const resolve of stopped.splice(0)) resolve()
      changed(meetingId)
      await persist(l)
      void finish(meetingId).catch((err: unknown) =>
        deps.log('error', `meeting "${meeting.title}": could not finish: ${String(err)}`),
      )
    },

    async drain(ms) {
      const recording = () => [...live.values()].some((l) => l.stored.meeting.phase === 'recording')
      if (!recording()) return
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))
      const quiet = (async () => {
        while (recording()) await new Promise<void>((resolve) => stopped.push(resolve))
      })()
      await Promise.race([late, quiet])
      clearTimeout(timer)
      for (const resolve of stopped.splice(0)) resolve()
    },

    get: async (meetingId) => (await open(meetingId)).stored.meeting,

    list: () => [...summaries.values()].sort((a, b) => b.startedAt - a.startedAt),

    async rename(meetingId, title) {
      const l = await open(meetingId)
      const name = meetingTitle(title)
      if (name === '') throw new CapabilityError('BAD_REQUEST', 'a meeting needs a title')
      l.stored.meeting.title = name
      changed(meetingId)
      return summarize(l.stored.meeting)
    },

    async remove(meetingId) {
      const l = await open(meetingId)
      const m = l.stored.meeting
      if (m.phase === 'recording' || m.phase === 'finishing') {
        throw new CapabilityError('CONFLICT', 'stop the meeting before deleting it')
      }
      await forget(meetingId)
      const files = new Set([
        `${m.folder}/${TRANSCRIPT_FILE}`,
        `${m.folder}/${MINUTES_FILES.local}`,
        `${m.folder}/${MINUTES_FILES.shared}`,
      ])
      try {
        const own = () => mayWrite(l)
        if ((await deps.removeFiles([...files], m.folder, own)) === false) {
          deps.log('info', `meeting "${m.title}": its folder is no longer its own, so kept`)
        }
      } catch (err) {
        deps.log('warn', `meeting "${m.title}": could not remove its files: ${String(err)}`)
      }
    },

    async patchCard(meetingId, cardId, patch) {
      const l = await open(meetingId)
      const cards = l.stored.meeting.cards
      const at = cardOf(l, cardId)
      let card = applyPatch(cards[at]!, patch, now())
      if (patch.status === 'accepted' && card.taskPath === undefined) {
        card = { ...card, taskPath: await ensureTask(l, card) }
      }
      cards[at] = card
      changed(meetingId)
      return card
    },

    async build(meetingId, cardId, opts = {}) {
      const key = `${meetingId}/${cardId}`
      if (sends.has(key)) throw new CapabilityError('CONFLICT', 'this card is being sent')
      sends.add(key)
      try {
        return await send(meetingId, cardId, opts)
      } finally {
        sends.delete(key)
      }
    },

    async editSegment(meetingId, i, text) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      const seg = lineAt(meeting.segments, i)
      if (seg === undefined) throw new CapabilityError('NOT_FOUND', `no line ${i} in this meeting`)
      if (seg.text === text) return seg
      const edited = correct(l, i, text)
      changed(meetingId)
      await writeFiles(l)
      return edited
    },

    async replaceText(meetingId, find, replacement, all) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      const pattern = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), all ? 'gi' : 'i')
      const edited: Segment[] = []
      for (let at = 0; at < meeting.segments.length; at++) {
        const seg = meeting.segments[at]!
        if (!pattern.test(seg.text)) continue
        pattern.lastIndex = 0
        const text = seg.text
          .replace(pattern, () => replacement)
          .replace(/\s+/g, ' ')
          .trim()
        if (text === '' || text === seg.text) continue
        edited.push(correct(l, at, text))
        if (!all) break
      }
      if (edited.length > 0) {
        changed(meetingId)
        await writeFiles(l)
      }
      return edited
    },

    async exportMinutes(meetingId, out) {
      const { meeting } = (await open(meetingId)).stored
      if (!isAbsolute(out) || !/\.md$/i.test(out)) {
        throw new CapabilityError('BAD_REQUEST', 'the minutes go to an absolute path ending in .md')
      }
      if (await isSymlink(out)) throw new CapabilityError('BAD_REQUEST', `${out} is a symlink`)
      const date = localDate(new Date(meeting.startedAt))
      const text = meeting.minutes.startsWith('# ')
        ? `${meeting.minutes.trim()}\n`
        : `# ${meeting.title}\n\n${date}\n\n${meeting.minutes.trim()}\n`
      const within = (root: string): string | null => {
        const rel = relative(root, out)
        return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null
      }
      const rel = within(deps.root) ?? within(await realpath(deps.root).catch(() => deps.root))
      if (rel !== null) {
        const vaultPath = rel.split(sep).join('/')
        await deps.writeFile(vaultPath, text)
        return { path: out, vaultPath }
      }
      await mkdir(dirname(out), { recursive: true })
      await writeFile(out, text, 'utf8')
      return { path: out, vaultPath: null }
    },

    async tell(meetingId, text, kind) {
      await open(meetingId)
      await scribe.tell(meetingId, text, kind)
    },

    async restartScribe(meetingId) {
      const l = await open(meetingId)
      const m = l.stored.meeting
      if (m.phase !== 'recording') {
        throw new CapabilityError('CONFLICT', 'this meeting is not recording')
      }
      if (m.scribeState !== 'gone' && m.scribeState !== 'off') {
        throw new CapabilityError('CONFLICT', 'the assistant is running')
      }
      delete m.scribeSessionId
      delete m.scribeUnreachable
      m.scribeCursor = -1
      changed(meetingId)
      await scribe.launch(meetingId)
    },

    async summarise(meetingId) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      if (
        !scribeListens(l) ||
        meeting.phase !== 'recording' ||
        meeting.scribeState === 'gone' ||
        meeting.scribeState === 'off'
      ) {
        throw new CapabilityError('UNAVAILABLE', 'this meeting has no scribe running')
      }
      scribe.summarise(meetingId)
    },

    async createTask(meetingId, req) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      if (req.cardId !== undefined && sends.has(`${meetingId}/${req.cardId}`)) {
        throw new CapabilityError('CONFLICT', 'this task is being sent')
      }
      const card = taskCard(meeting, req, now())
      if (scribeListens(l) && req.cardId === undefined) {
        const notes = notesOf(l)
        notes.tasks = [
          ...(notes.tasks ?? []),
          { id: card.id, title: card.title, start: card.range!.start, end: card.range!.end },
        ]
        scribe.feed(meetingId)
      }
      changed(meetingId)
      return card
    },

    async related(meetingId, query, exclude) {
      const { meeting } = (await open(meetingId)).stored
      return relatedWindows(meeting.segments, query, new Set(exclude))
    },

    async splitGroup(meetingId, i) {
      const { meeting } = (await open(meetingId)).stored
      meeting.topics = splitTopic(meeting.topics, meeting.segments, i)
      changed(meetingId)
      return meeting.topics
    },

    async mergeGroup(meetingId, groupId) {
      const { meeting } = (await open(meetingId)).stored
      meeting.topics = mergeTopic(meeting.topics, meeting.segments, groupId)
      changed(meetingId)
      return meeting.topics
    },

    async joinGroup(meetingId, groupId, into) {
      const { meeting } = (await open(meetingId)).stored
      meeting.topics = joinTopic(meeting.topics, groupId, into)
      changed(meetingId)
      return meeting.topics
    },

    async separateGroup(meetingId, groupId) {
      const { meeting } = (await open(meetingId)).stored
      meeting.topics = separateTopic(meeting.topics, groupId)
      changed(meetingId)
      return meeting.topics
    },

    async editGroup(meetingId, groupId, patch) {
      const l = await open(meetingId)
      const { meeting } = l.stored
      const at = topicOf(meeting, groupId)
      const topic = editTopic(meeting.topics[at]!, patch, now())
      meeting.topics[at] = topic
      if (scribeListens(l)) {
        const notes = notesOf(l)
        notes.edits = [...new Set([...(notes.edits ?? []), groupId])]
      }
      changed(meetingId)
      await writeFiles(l)
      return topic
    },

    scribing,

    async group(session, json) {
      const { meeting } = scribing(session)
      const input = parseGroup(json)
      const { topics, topic, kept } = applyGroup(meeting.topics, meeting.segments, input, {
        cursor: meeting.scribeCursor,
        sent: sentSuggestions(meeting),
      })
      meeting.topics = topics
      meeting.minutesAt = now()
      changed(meeting.id)
      return { topic, kept }
    },

    scribe,

    wake() {
      badKey = null
      keyEpoch++
      release()
    },

    follow,

    async dispose() {
      disposed = true
      if (followTimer !== null) clearTimeout(followTimer)
      if (serviceTimer !== null) clearTimeout(serviceTimer)
      scribe.dispose()
      for (const timer of retryTimers) clearTimeout(timer)
      queue.length = 0
      const saves = [...live.values()].map((l) => {
        for (const t of [l.persistTimer, l.filesTimer, l.emitTimer]) if (t !== null) clearTimeout(t)
        return persist(l).catch(() => {})
      })
      await Promise.all(saves)
    },
  }
  return api

  function rewind(l: Live, open: readonly number[]): void {
    const from = Math.min(...open)
    if (!(from < l.stored.next)) return
    for (const c of l.stored.meeting.chunks) {
      if (c.n >= from && c.state === 'done' && l.stored.pending[c.n] === undefined) l.skip.add(c.n)
    }
    l.stored.next = from
  }

  async function rescue(stored: Stored): Promise<void> {
    const { meeting } = stored
    const id = meeting.id
    const again: ChunkInfo[] = []
    for (const c of meeting.chunks) {
      if (blockedFailure(c) && (await exists(wavOf(id, c.n)))) again.push(c)
    }
    if (again.length === 0) return
    const l = liveOf(stored)
    l.rescued = true
    live.set(id, l)
    delete meeting.blocked
    for (const c of meeting.chunks) {
      if (c.state === 'failed' && !again.includes(c)) l.skip.add(c.n)
    }
    rewind(
      l,
      again.map((c) => c.n),
    )
    for (const c of again) {
      c.state = 'queued'
      c.tries = 0
      enqueue(id, c.n)
    }
    meeting.phase = 'finishing'
    deps.log('info', `meeting "${meeting.title}": transcribing ${again.length} chunks again`)
    changed(id)
    void finish(id).catch((err: unknown) =>
      deps.log('error', `meeting "${meeting.title}": could not finish: ${String(err)}`),
    )
  }

  async function recover(l: Live): Promise<void> {
    const { meeting } = l.stored
    delete meeting.blocked
    const files = await readdir(dirOf(meeting.id)).catch(() => [] as string[])
    for (const file of files) {
      const n = Number(/^chunk-(\d+)\.wav$/.exec(file)?.[1] ?? NaN)
      if (!Number.isInteger(n) || meeting.chunks.some((c) => c.n === n)) continue
      const seconds = wavSeconds(new Uint8Array(await readFile(join(dirOf(meeting.id), file))))
      if (seconds === null) continue
      const start = Math.max(0, ...meeting.chunks.map((c) => c.start + c.duration))
      meeting.chunks.push({ n, start, duration: seconds, state: 'queued', tries: 0 })
    }
    meeting.chunks.sort((a, b) => a.n - b.n)
    const open = meeting.chunks.filter((c) => c.state !== 'done').map((c) => c.n)
    if (open.length > 0) rewind(l, open)
    for (const c of meeting.chunks) {
      if (c.state === 'queued' || c.state === 'uploading') {
        c.state = 'queued'
        enqueue(meeting.id, c.n)
      }
    }
    if (meeting.phase === 'recording') {
      meeting.phase = 'finishing'
      meeting.endedAt = meeting.endedAt ?? now()
    }
    changed(meeting.id)
    void finish(meeting.id).catch((err: unknown) =>
      deps.log('error', `meeting "${meeting.title}": could not finish: ${String(err)}`),
    )
  }
}

async function isSymlink(path: string): Promise<boolean> {
  return lstat(path).then(
    (s) => s.isSymbolicLink(),
    () => false,
  )
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}
