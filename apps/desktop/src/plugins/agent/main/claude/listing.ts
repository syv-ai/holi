import { watch, type FSWatcher } from 'node:fs'
import { posix, win32 } from 'node:path'
import type { ProviderId } from '../provider'

export const JOB_ID = /^[0-9a-f]{8}$/

const STATUSES = ['busy', 'waiting', 'idle', 'shell', 'failed'] as const
type ClaudeStatus = (typeof STATUSES)[number]

export interface ClaudeRow {
  id: string
  sessionId?: string
  name: string
  pid?: number
  status?: ClaudeStatus
  documentPath?: string
  waitingFor?: string
  state?: string
  error?: string
  startedAt?: number
}

export type SessionState = 'needs-you' | 'working' | 'idle'

export interface SessionSummary {
  id: string
  provider: ProviderId
  name: string
  state: SessionState
  outcome?: 'completed' | 'failed' | 'aborted'
  error?: string
  waitingFor?: string
  contextPercent?: number
  model?: string
  usage?: { input?: number; output?: number; total?: number; cost?: number }
  startedAt?: number
  conversationId?: string
  documentPath?: string
  message?: string
  copying?: boolean
  closed?: boolean
  signIn?: boolean
  tokens?: number
}

export interface StatusReading {
  contextPercent?: number
  model?: string
}

const NEW_SESSION = 'New session'

function isStatus(value: unknown): value is ClaudeStatus {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

function hasWindowsVolume(value: string): boolean {
  return win32.isAbsolute(value) && win32.parse(value).root.length > 1
}

function isUnder(cwd: string, root: string): boolean {
  const windows = hasWindowsVolume(root)
  if (windows !== hasWindowsVolume(cwd)) return false
  const path = windows ? win32 : posix
  if (!path.isAbsolute(root) || !path.isAbsolute(cwd)) return false
  const relative = path.relative(root, cwd)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)
}

/** @public */
export class ListingParseError extends Error {
  override name = 'ListingParseError'
}

function toRow(value: unknown, vaultRoot: string, index: number): ClaudeRow | null {
  const invalid = (field: string): never => {
    throw new ListingParseError(`Invalid ${field} in Claude session listing row ${index + 1}`)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid('row')
  const { kind, cwd, id, pid, status, name, sessionId, waitingFor, state, error, startedAt } =
    value as Record<string, unknown>
  if (
    pid !== undefined &&
    (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff)
  )
    return invalid('pid')
  if (kind === 'interactive') return null
  if (kind !== 'background') return invalid('kind')
  if (typeof cwd !== 'string' || !(posix.isAbsolute(cwd) || win32.isAbsolute(cwd)))
    return invalid('cwd')
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) return invalid('id')
  if (status !== undefined && !isStatus(status)) return invalid('status')
  if (name !== undefined && typeof name !== 'string') return invalid('name')
  if (sessionId !== undefined && typeof sessionId !== 'string') return invalid('sessionId')
  if (waitingFor !== undefined && typeof waitingFor !== 'string') return invalid('waitingFor')
  if (state !== undefined && typeof state !== 'string') return invalid('state')
  if (error !== undefined && typeof error !== 'string') return invalid('error')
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
    ...(error === undefined ? {} : { error }),
    ...(startedAt === undefined ? {} : { startedAt }),
  }
}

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

export function isLive(row: ClaudeRow): boolean {
  return row.pid !== undefined
}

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
    ...(row.status === 'failed' || row.state === 'failed' ? { outcome: 'failed' as const } : {}),
    ...(row.error === undefined ? {} : { error: row.error }),
    ...(state === 'needs-you' && row.waitingFor !== undefined
      ? { waitingFor: row.waitingFor }
      : {}),
    ...(reading.contextPercent === undefined ? {} : { contextPercent: reading.contextPercent }),
    ...(reading.model === undefined ? {} : { model: reading.model }),
    ...(row.startedAt === undefined ? {} : { startedAt: row.startedAt }),
    ...(row.sessionId === undefined ? {} : { conversationId: row.sessionId }),
  }
}

export function readContextPercent(status: unknown): number | null {
  if (status === null || typeof status !== 'object') return null
  const window = (status as Record<string, unknown>)['context_window']
  if (window === null || typeof window !== 'object') return null
  const used = (window as Record<string, unknown>)['used_percentage']
  return typeof used === 'number' && Number.isFinite(used)
    ? Math.min(100, Math.max(0, Math.round(used)))
    : null
}

export function readModelName(status: unknown): string | null {
  if (status === null || typeof status !== 'object') return null
  const model = (status as Record<string, unknown>)['model']
  if (model === null || typeof model !== 'object') return null
  const name = (model as Record<string, unknown>)['display_name']
  return typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 40) : null
}

const WATCHED_DIRS = ['sessions', 'jobs'] as const

const WATCH_DEBOUNCE_MS = 150
const WATCH_RETRY_MS = 500

function isWatched(filename: string | null): boolean {
  if (filename === null) return true
  const top = filename.split(/[/\\]/, 1)[0]
  return (WATCHED_DIRS as readonly string[]).includes(top ?? '')
}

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
