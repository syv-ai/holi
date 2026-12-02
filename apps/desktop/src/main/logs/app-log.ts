/**
 * The application log: everything Holi prints, for the bottom panel's Logs
 * tab (docs/features/status-bar.md). Main's own `console` and the window's
 * console messages, as they are written, raw: where the Output's activity log
 * is a few chosen lines about what Holi did, this is the stream a developer
 * reads when something went wrong.
 *
 * A bounded ring in memory and nothing on disk, as the activity log is, and
 * every line scrubbed of credentials the same way before it is kept, so
 * nothing that reaches the renderer or the clipboard can carry a token.
 *
 * Pure Node, no Electron: the composition root hands it the push and wires
 * the window's console in.
 */
import { types } from 'node:util'
import { scrubSecrets } from '../activity/log'

export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error'

/** Which process printed it. */
export type AppLogSource = 'main' | 'renderer'

export interface AppLogEntry {
  /** Increasing for the life of the process, as the activity log's ids. */
  id: number
  /** ISO instant. */
  at: string
  level: AppLogLevel
  source: AppLogSource
  /** The `[router]`-style tag the line opened with, when it had one. */
  scope?: string
  /** The first line, without its scope. */
  message: string
  /** The lines after the first: a stack, a git error's text. */
  detail?: string
}

interface AppLogInput {
  level: AppLogLevel
  source: AppLogSource
  text: string
}

export interface AppLog {
  write(input: AppLogInput): void
  /** Every line still held, oldest first. */
  entries(): AppLogEntry[]
  /** Forget everything held. Ids keep counting. */
  clear(): void
}

const APP_LOG_CAPACITY = 5000

/** A line longer than this is cut: one runaway dump must not fill the ring's
 *  memory. */
const MAX_TEXT = 8000
const MAX_ERROR_NODES = 12
const MAX_ERROR_DEPTH = 8
const MAX_ERROR_FIELD = 180

/** `[router] post-write rescan: …` opens with its scope; so does
 *  `[plugin:pdf]`. */
const SCOPE = /^\[([\w:./@-]{1,48})\]\s*/

export function createAppLog(
  opts: {
    capacity?: number
    now?: () => string
    /** Each line as it is kept, already scrubbed: the push to the window. */
    onEntry?: (entry: AppLogEntry) => void
  } = {},
): AppLog {
  const capacity = Math.max(1, opts.capacity ?? APP_LOG_CAPACITY)
  const now = opts.now ?? (() => new Date().toISOString())
  // A fixed array used as a ring, as the activity log's.
  const ring: (AppLogEntry | undefined)[] = new Array(capacity)
  let start = 0
  let size = 0
  let nextId = 1

  return {
    write({ level, source, text }) {
      const clean = scrubSecrets(text).slice(0, MAX_TEXT).trimEnd()
      if (clean.trim() === '') return
      const newline = clean.indexOf('\n')
      const head = newline < 0 ? clean : clean.slice(0, newline)
      const rest = newline < 0 ? '' : clean.slice(newline + 1)
      const scope = SCOPE.exec(head)
      const entry: AppLogEntry = {
        id: nextId++,
        at: now(),
        level,
        source,
        ...(scope ? { scope: scope[1] } : {}),
        message: scope ? head.slice(scope[0].length) : head,
        ...(rest.trim() === '' ? {} : { detail: rest }),
      }
      if (size < capacity) {
        ring[(start + size) % capacity] = entry
        size++
      } else {
        ring[start] = entry
        start = (start + 1) % capacity
      }
      // No console here: the console is what writes to this log.
      try {
        opts.onEntry?.(entry)
      } catch {
        // A window that went away must not make printing throw.
      }
    },
    entries() {
      const out: AppLogEntry[] = []
      for (let i = 0; i < size; i++) out.push(ring[(start + i) % capacity]!)
      return out
    },
    clear() {
      ring.fill(undefined)
      start = 0
      size = 0
    },
  }
}

type ConsoleMethod = 'debug' | 'log' | 'info' | 'warn' | 'error'

const LEVELS: Record<ConsoleMethod, AppLogLevel> = {
  debug: 'debug',
  log: 'info',
  info: 'info',
  warn: 'warn',
  error: 'error',
}

type DiagnosticRecord = { value: unknown; depth: number; path: string }
const MAX_ARGS = 32
const MAX_PRIMITIVE = 160
const MAX_OBJECT_FIELDS = 8

function isError(value: unknown): value is Error {
  return types.isNativeError(value)
}

function ownDescriptor(value: object, key: PropertyKey): PropertyDescriptor | undefined {
  try {
    return Object.getOwnPropertyDescriptor(value, key)
  } catch {
    return undefined
  }
}

function ownData(value: object, key: PropertyKey): unknown {
  const descriptor = ownDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function scrubCap(text: string, limit: number): string {
  const scrubbed = scrubSecrets(text)
  const marker = '…[truncated]'
  return scrubbed.length > limit
    ? `${scrubbed.slice(0, Math.max(0, limit - marker.length))}${marker}`
    : scrubbed
}

function scalar(value: unknown): string | undefined {
  if (value === null) return 'null'
  if (['string', 'number', 'boolean', 'bigint', 'undefined'].includes(typeof value)) {
    return String(value)
  }
  return undefined
}

function errorName(error: Error): string {
  const ownName = ownData(error, 'name')
  if (typeof ownName === 'string' && ownName) return ownName
  // Native Error names are inherited data properties on their prototypes.
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(error)
  } catch {
    return 'Error'
  }
  for (let depth = 0; prototype && depth < 8; depth++) {
    const name = ownData(prototype, 'name')
    if (typeof name === 'string' && name) return name
    try {
      prototype = Object.getPrototypeOf(prototype)
    } catch {
      break
    }
  }
  return 'Error'
}

function errorSummary(error: Error): string {
  const message = ownData(error, 'message')
  const code = ownData(error, 'code')
  const label = scrubCap(errorName(error), MAX_ERROR_FIELD)
  const text = typeof message === 'string' ? scrubCap(message, MAX_ERROR_FIELD) : ''
  const codeText = scalar(code)
  const codePart =
    codeText === undefined || codeText === 'undefined'
      ? ''
      : ` [code: ${scrubCap(codeText, MAX_ERROR_FIELD)}]`
  return `${label}${text ? `: ${text}` : ''}${codePart}`
}

function safeValue(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (isError(value)) return errorSummary(value)
  const primitive = scalar(value)
  if (primitive !== undefined) return scrubCap(primitive, MAX_PRIMITIVE)
  if (typeof value !== 'object' || value === null) return '[Object]'
  if (seen.has(value)) return '[cycle]'
  if (depth >= 2) return Array.isArray(value) ? '[Array]' : '[Object]'
  seen.add(value)
  if (Array.isArray(value)) {
    const items: string[] = []
    const lengthDescriptor = ownDescriptor(value, 'length')
    const length = lengthDescriptor && 'value' in lengthDescriptor ? lengthDescriptor.value : 0
    const count = typeof length === 'number' ? Math.min(length, MAX_OBJECT_FIELDS) : 0
    for (let index = 0; index < count; index++) {
      const item = ownData(value, String(index))
      items.push(item === undefined ? '[empty]' : safeValue(item, depth + 1, seen))
    }
    return `[${items.join(', ')}${count < (typeof length === 'number' ? length : 0) ? ', …[truncated]' : ''}]`
  }
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(value)
  } catch {
    return '[Object]'
  }
  if (prototype !== Object.prototype && prototype !== null) return '[Object]'
  const fields: string[] = []
  let count = 0
  let truncated = false
  let keys: PropertyKey[]
  try {
    keys = Reflect.ownKeys(value)
  } catch {
    return '[Object]'
  }
  for (const key of keys) {
    const descriptor = ownDescriptor(value, key)
    if (!descriptor?.enumerable) continue
    if (!('value' in descriptor)) continue
    if (count++ >= MAX_OBJECT_FIELDS) {
      truncated = true
      break
    }
    const name = typeof key === 'string' ? key : key.toString()
    fields.push(`${scrubCap(name, MAX_PRIMITIVE)}: ${safeValue(descriptor.value, depth + 1, seen)}`)
  }
  return `{${fields.join(', ')}${truncated ? ', …' : ''}}`
}

function boundedFormat(args: unknown[], limit = MAX_TEXT): string {
  const selected = args.slice(0, MAX_ARGS)
  if (selected.length === 0) return ''
  let first = isError(selected[0]) ? errorSummary(selected[0]) : safeValue(selected[0])
  let argIndex = 1
  if (typeof selected[0] === 'string') {
    const template = scrubSecrets(selected[0])
    first = ''
    for (let index = 0; index < template.length && first.length < limit;) {
      if (template[index] === '%' && index + 1 < template.length) {
        const specifier = template[index + 1]!
        if (specifier === '%') {
          first += '%'
          index += 2
          continue
        }
        if ('sdifjoOc'.includes(specifier) && argIndex < selected.length) {
          const value = selected[argIndex++]
          first += safeValue(value)
          index += 2
          continue
        }
      }
      first += template[index++]
    }
    if (template.length > limit) first += '…[truncated]'
  }
  for (; argIndex < selected.length && first.length < limit; argIndex++)
    first += ` ${safeValue(selected[argIndex])}`
  if (args.length > selected.length || argIndex < selected.length)
    first += ' …[arguments truncated]'
  return scrubCap(first, limit)
}

/**
 * Format without Node's unbounded formatter: only own data fields are read,
 * and custom inspection, JSON hooks and arbitrary accessors are never invoked.
 * The recognized native Error stack getter is read under a guard. Error
 * traversal is breadth-first (12 total records, 8 levels), with 180-character
 * error fields, 160-character primitive values, 32 arguments and an
 * 8000-character final line. Summaries precede stacks, and shortened output is marked.
 */
export function formatAppLogDiagnostic(...args: unknown[]): string {
  const roots = args.slice(0, MAX_ARGS).filter(isError)
  const context = boundedFormat(args, roots.length ? 1200 : MAX_TEXT)
  if (roots.length === 0) return context

  const queue: DiagnosticRecord[] = roots.map((error, index) => ({
    value: error,
    depth: 0,
    path: `error ${index + 1}`,
  }))
  const seen = new Set<Error>()
  const summaries: string[] = []
  const stacks: string[] = []
  let truncated = args.length > MAX_ARGS
  let records = 0
  const nativeStackGetter = ownDescriptor(new Error(), 'stack')?.get

  while (queue.length > 0 && records < MAX_ERROR_NODES) {
    const current = queue.shift()!
    records++
    if (!isError(current.value)) {
      if (typeof current.value === 'string' && current.value.length > MAX_PRIMITIVE)
        truncated = true
      summaries.push(`${current.path}: ${safeValue(current.value)}`)
      continue
    }
    const error = current.value
    if (seen.has(error)) {
      summaries.push(`${current.path}: [cycle]`)
      continue
    }
    seen.add(error)
    summaries.push(`${current.path}: ${errorSummary(error)}`)
    const stackDescriptor = ownDescriptor(error, 'stack')
    let stack = stackDescriptor && 'value' in stackDescriptor ? stackDescriptor.value : undefined
    if (stack === undefined && nativeStackGetter && stackDescriptor?.get === nativeStackGetter) {
      try {
        stack = nativeStackGetter.call(error)
      } catch {
        stack = undefined
      }
    }
    if (typeof stack === 'string') stacks.push(scrubCap(stack, MAX_ERROR_FIELD * 4))
    const causeDescriptor = ownDescriptor(error, 'cause')
    const errors = ownData(error, 'errors')
    if (current.depth >= MAX_ERROR_DEPTH) {
      if ((causeDescriptor && 'value' in causeDescriptor) || errors !== undefined) truncated = true
      continue
    }
    if (causeDescriptor && 'value' in causeDescriptor) {
      queue.push({
        value: causeDescriptor.value,
        depth: current.depth + 1,
        path: `${current.path} cause`,
      })
    }
    if (Array.isArray(errors)) {
      const lengthDescriptor = ownDescriptor(errors, 'length')
      const length =
        lengthDescriptor &&
        'value' in lengthDescriptor &&
        typeof lengthDescriptor.value === 'number'
          ? lengthDescriptor.value
          : 0
      for (let index = 0; index < Math.min(length, MAX_ERROR_NODES); index++) {
        const value = ownData(errors, String(index))
        if (value !== undefined)
          queue.push({
            value,
            depth: current.depth + 1,
            path: `${current.path} error ${index + 1}`,
          })
      }
      if (length > MAX_ERROR_NODES) truncated = true
    }
  }
  if (queue.length > 0) truncated = true
  if (truncated) summaries.push('[error diagnostics truncated]')
  const pieces = [context, summaries.join('\n'), ...stacks].filter(Boolean)
  return scrubCap(pieces.join('\n'), MAX_TEXT)
}

/**
 * Copy what `target` prints into the log, as `source`. The console still
 * prints as before: this listens, it does not take over. Returns the undo.
 *
 * A line the log's own push prints (a failure while sending to the window)
 * is not logged again, or one failure would print forever.
 */
export function captureConsole(
  log: AppLog,
  target: Pick<Console, ConsoleMethod> = console,
  source: AppLogSource = 'main',
): () => void {
  const originals = new Map<ConsoleMethod, (...args: unknown[]) => void>()
  let writing = false
  for (const method of Object.keys(LEVELS) as ConsoleMethod[]) {
    const original = target[method] as (...args: unknown[]) => void
    originals.set(method, original)
    target[method] = (...args: unknown[]) => {
      original.apply(target, args)
      if (writing) return
      writing = true
      try {
        log.write({ level: LEVELS[method], source, text: formatAppLogDiagnostic(...args) })
      } finally {
        writing = false
      }
    }
  }
  return () => {
    for (const [method, original] of originals) target[method] = original
  }
}

/** A renderer console message's level, as Electron names it. */
export function rendererLevel(level: 'info' | 'warning' | 'error' | 'debug'): AppLogLevel {
  return level === 'warning' ? 'warn' : level
}
