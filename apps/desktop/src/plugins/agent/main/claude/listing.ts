/**
 * What Claude Code says about a vault's sessions.
 *
 * A session is a Claude Code **background session**: its supervisor runs it,
 * its short job id names it, and `claude agents --json` is the supported way to
 * read it. The id is the key everywhere in Holi. It survives `/clear`, which
 * changes the conversation's `sessionId`, and it is what `attach`, `stop` and
 * `respawn` take.
 *
 * **The command, never the files.** State lives under `$CLAUDE_CONFIG_DIR`
 * in `jobs/<id>/` and `sessions/<pid>.json`, and neither is a stable interface.
 * So the directories are an **edge trigger**: `watchConfigDir` says *something
 * moved*, and the listing says *what*. A turn ending touches both; a stop, or
 * the supervisor retiring an idle process, touches only `sessions/`.
 *
 * No Electron import: this loads under plain Node like the rest of the plugin.
 */
import { watch, type FSWatcher } from 'node:fs'
import { posix, win32 } from 'node:path'
import type { ProviderId } from '../provider'

/** A Claude Code job id: eight hex characters, the name of its `jobs/` dir.
 *  Never a flag, so it is safe as `claude attach`'s argument. */
export const JOB_ID = /^[0-9a-f]{8}$/

/** Claude Code's live statuses. `waiting` is the one Holi shows as needs-you;
 *  `shell` is a shell command running, which is working. */
const STATUSES = ['busy', 'waiting', 'idle', 'shell'] as const
type ClaudeStatus = (typeof STATUSES)[number]

export interface ClaudeRow {
  /** The short job id: the key. */
  id: string
  /** The conversation's full id, which `/clear` changes. Read at the moment
   *  it is used (a fork), never stored. */
  sessionId?: string
  /** Claude Code's name for it. An unnamed session is listed under its id. */
  name: string
  /** Present only while its process is alive. */
  pid?: number
  status?: ClaudeStatus
  /** Original validated document associated by Holi; never from native listing data. */
  documentPath?: string
  /** Only when `status` is `waiting`: `permission prompt`, `input needed`… */
  waitingFor?: string
  /** `working | blocked | done | failed | stopped`. Kept as text: Holi reads
   *  `status` for what a live session is doing. */
  state?: string
  /** When it started, epoch ms. */
  startedAt?: number
}

/** What the renderer is told a session is doing. */
export type SessionState = 'needs-you' | 'working' | 'idle'

export interface SessionSummary {
  id: string
  /** Which agent runs it (`provider.ts`). */
  provider: ProviderId
  /** Claude Code's name, else 'New session'. */
  name: string
  state: SessionState
  /** Holi-managed run result. An idle run is not necessarily a successful one. */
  outcome?: 'completed' | 'failed' | 'aborted'
  /** A failed managed run's error, when known. */
  error?: string
  /** Present only for 'needs-you', when Claude Code says why. */
  waitingFor?: string
  /** How much of its context window is used, 0 to 100, from its status line.
   *  Absent until Claude Code has said, and again after a `/clear`. */
  contextPercent?: number
  /** The model it runs on, in the provider's words. */
  model?: string
  /** Pi usage reported by its RPC API; missing fields remain absent. */
  usage?: { input?: number; output?: number; total?: number; cost?: number }
  /** When it started, epoch ms, from the listing. */
  startedAt?: number
  /** Claude Code's conversation id (its transcript's name), once it has
   *  said: what a read-only view of the conversation reads. */
  conversationId?: string
  /** Original document associated with a Holi-launched Codex session. */
  documentPath?: string
  /** What a job that completed left out (`host/jobs.ts`), in words; why one
   *  failed is its `error`. */
  message?: string
  /** A fenced turn's copy is still in progress, or its terminal is gone. */
  copying?: boolean
  closed?: boolean
  /** It is the terminal that signs its provider in (`host/pty-sessions.ts`):
   *  live like any session, with no turns to review, restart or copy. */
  signIn?: boolean
  /** Tokens its turns used, input and output, when its agent reports them
   *  (a Codex job's `turn.completed`). A count, never a share of a window. */
  tokens?: number
}

/** What a session's status line says: its context use and its model. */
export interface StatusReading {
  contextPercent?: number
  model?: string
}

const NEW_SESSION = 'New session'

function isStatus(value: unknown): value is ClaudeStatus {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

/** Drive and UNC paths carry their own volume. A bare `\\` is relative to
 *  the current Windows drive and can't identify a vault. */
function hasWindowsVolume(value: string): boolean {
  return win32.isAbsolute(value) && win32.parse(value).root.length > 1
}

/** Lexical containment, using the paths' flavor rather than the host OS.
 *  The result only filters rows; it does not change the vault's identity. */
function isUnder(cwd: string, root: string): boolean {
  const windows = hasWindowsVolume(root)
  if (windows !== hasWindowsVolume(cwd)) return false
  const path = windows ? win32 : posix
  if (!path.isAbsolute(root) || !path.isAbsolute(cwd)) return false
  const relative = path.relative(root, cwd)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)
}

/** Malformed provider output, not a failure to drain the command.
 *  @public exported for its test */
export class ListingParseError extends Error {
  override name = 'ListingParseError'
}

function toRow(value: unknown, vaultRoot: string, index: number): ClaudeRow | null {
  const invalid = (field: string): never => {
    throw new ListingParseError(`Invalid ${field} in Claude session listing row ${index + 1}`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid('row')
  const { kind, cwd, id, pid, status, name, sessionId, waitingFor, state, startedAt } =
    value as Record<string, unknown>
  if (
    pid !== undefined &&
    (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff)
  )
    return invalid('pid')
  // Interactive entries aren't supervisor sessions and don't use their schema.
  if (kind === 'interactive') return null
  if (kind !== 'background') return invalid('kind')
  if (typeof cwd !== 'string' || !(posix.isAbsolute(cwd) || win32.isAbsolute(cwd)))
    return invalid('cwd')
  // Listing ids need to be safe arguments, but need not match the narrower
  // --bg receipt or hook syntax.
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) return invalid('id')
  if (status !== undefined && !isStatus(status)) return invalid('status')
  if (name !== undefined && typeof name !== 'string') return invalid('name')
  if (sessionId !== undefined && typeof sessionId !== 'string') return invalid('sessionId')
  if (waitingFor !== undefined && typeof waitingFor !== 'string') return invalid('waitingFor')
  if (state !== undefined && typeof state !== 'string') return invalid('state')
  if (startedAt !== undefined && (typeof startedAt !== 'number' || !Number.isFinite(startedAt)))
    return invalid('startedAt')
  if (!isUnder(cwd, vaultRoot)) return null
  return {
    id,
    name: name ?? '',
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(pid === undefined ? {} : { pid }),
    ...(status === undefined ? {} : { status }),
    ...(waitingFor === undefined ? {} : { waitingFor }),
    ...(state === undefined ? {} : { state }),
    ...(startedAt === undefined ? {} : { startedAt }),
  }
}

/** A verified, complete snapshot of the vault's background sessions. Only
 *  omission of a PID means past. Unknown fields are ignored, but any malformed
 *  row makes the entire snapshot unusable, even if other rows are valid.
 *  @throws {ListingParseError} if there is no usable snapshot. */
export function parseListing(stdout: string | null, vaultRoot: string): ClaudeRow[] {
  if (stdout === null) throw new ListingParseError('Claude session listing is unavailable')
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new ListingParseError('Claude Code did not return JSON for its session listing')
  }
  if (!Array.isArray(parsed))
    throw new ListingParseError('Claude Code did not return a session listing array')
  const rows: ClaudeRow[] = []
  const seen = new Set<string>()
  for (const [index, entry] of parsed.entries()) {
    const row = toRow(entry, vaultRoot, index)
    if (row === null) continue
    if (seen.has(row.id)) throw new ListingParseError('Duplicate id in Claude session listing')
    seen.add(row.id)
    rows.push(row)
  }
  return rows
}

/** Is its process alive? Only these are in the sidebar; the rest live in the
 *  agent view's history. */
export function isLive(row: ClaudeRow): boolean {
  return row.pid !== undefined
}

/**
 * What a live session is doing.
 *
 * From `status`, never from `state`: a session started with no prompt reads
 * `state: blocked` while it simply waits for one, and that is not needs-you.
 * The hook bracket (`working`) is the floor under a listing that is slow or
 * too old to answer.
 */
export function summarise(
  row: ClaudeRow,
  working: ReadonlySet<string>,
  reading: StatusReading = {},
): Omit<SessionSummary, 'provider'> {
  let state: SessionState = 'idle'
  if (row.status === 'waiting') state = 'needs-you'
  else if (row.status === 'busy' || row.status === 'shell' || working.has(row.id)) state = 'working'
  const name = row.name === '' || row.name === row.id ? NEW_SESSION : row.name
  return {
    id: row.id,
    name,
    state,
    ...(state === 'needs-you' && row.waitingFor !== undefined
      ? { waitingFor: row.waitingFor }
      : {}),
    ...(reading.contextPercent === undefined ? {} : { contextPercent: reading.contextPercent }),
    ...(reading.model === undefined ? {} : { model: reading.model }),
    ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
    ...(row.sessionId === undefined ? {} : { conversationId: row.sessionId }),
  }
}

/**
 * How much of a session's context window is used, 0 to 100 and rounded, from
 * the JSON Claude Code hands its `statusLine` command. A documented
 * channel, which is why Holi reads it and not the transcript. Null before the
 * first message and after a `/clear`, and for any shape it does not recognise:
 * it is another program's output.
 */
export function readContextPercent(status: unknown): number | null {
  if (status === null || typeof status !== 'object') return null
  const window = (status as Record<string, unknown>)['context_window']
  if (window === null || typeof window !== 'object') return null
  const used = (window as Record<string, unknown>)['used_percentage']
  return typeof used === 'number' && Number.isFinite(used)
    ? Math.min(100, Math.max(0, Math.round(used)))
    : null
}

/** The model's name from the same JSON (`model.display_name`), or null. */
export function readModelName(status: unknown): string | null {
  if (status === null || typeof status !== 'object') return null
  const model = (status as Record<string, unknown>)['model']
  if (model === null || typeof model !== 'object') return null
  const name = (model as Record<string, unknown>)['display_name']
  return typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 40) : null
}

/** The directories Claude Code keeps session state in, under the config dir. */
const WATCHED_DIRS = ['sessions', 'jobs'] as const

/** Bursts are normal: rows carry heartbeat fields that move on their own. */
const WATCH_DEBOUNCE_MS = 150
/** Holi creates the config dir before a session runs; this covers the gap. */
const WATCH_RETRY_MS = 500

/** True for a path under one of `WATCHED_DIRS`, or one of them itself. A
 *  watcher that cannot name the file is taken at its word that something moved. */
function isWatched(filename: string | null): boolean {
  if (filename === null) return true
  const top = filename.split(/[/\\]/, 1)[0]
  return (WATCHED_DIRS as readonly string[]).includes(top ?? '')
}

/**
 * Call `onChange` when the config directory's session state moves. Debounced,
 * retried until the directory exists. The returned function stops it all.
 *
 * One recursive watch on the config dir, filtered to `WATCHED_DIRS`, rather
 * than one per directory. On macOS every directory `fs.watch` in a process
 * shares a single FSEvents stream, and adding a second path rebuilds that
 * stream, dropping whatever the first had buffered: changes made just after a
 * two-handle watch began were lost about one time in three. One handle also
 * reports `sessions/` and `jobs/` appearing, which Claude Code creates on
 * first use.
 */
export function watchConfigDir(
  configDir: string,
  onChange: () => void,
  log: (msg: string) => void = (msg) => console.log(`[claude-sessions] ${msg}`),
): () => void {
  let debounce: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let watcher: FSWatcher | null = null
  let retry: ReturnType<typeof setTimeout> | null = null

  const fire = (): void => {
    if (debounce !== null) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      onChange()
    }, WATCH_DEBOUNCE_MS)
  }

  const attach = (retried: boolean): void => {
    retry = null
    if (stopped) return
    try {
      watcher = watch(configDir, { recursive: true }, (_event, filename) => {
        if (isWatched(filename)) fire()
      })
      watcher.on('error', (err) => log(`watch failed: ${String(err)}`))
      // The directory appearing is itself news nothing else will report.
      if (retried) fire()
    } catch {
      retry = setTimeout(() => attach(true), WATCH_RETRY_MS)
    }
  }
  attach(false)

  return () => {
    stopped = true
    if (debounce !== null) clearTimeout(debounce)
    if (retry !== null) clearTimeout(retry)
    watcher?.close()
    watcher = null
  }
}
