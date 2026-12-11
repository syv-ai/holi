import { scrubSecrets } from '../activity/log'
import { formatAppLogDiagnostic } from './diagnostic'

export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type AppLogSource = 'main' | 'renderer'

export interface AppLogEntry {
  id: number
  at: string
  level: AppLogLevel
  source: AppLogSource
  scope?: string
  message: string
  detail?: string
}

interface AppLogInput {
  level: AppLogLevel
  source: AppLogSource
  text: string
}

export interface AppLog {
  write(input: AppLogInput): void
  entries(): AppLogEntry[]
  clear(): void
}

const APP_LOG_CAPACITY = 5000

const MAX_TEXT = 8000

const SCOPE = /^\[([\w:./@-]{1,48})\]\s*/

export function createAppLog(
  opts: {
    capacity?: number
    now?: () => string
    onEntry?: (entry: AppLogEntry) => void
  } = {},
): AppLog {
  const capacity = Math.max(1, opts.capacity ?? APP_LOG_CAPACITY)
  const now = opts.now ?? (() => new Date().toISOString())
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
      try {
        opts.onEntry?.(entry)
      } catch {}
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

export function rendererLevel(level: 'info' | 'warning' | 'error' | 'debug'): AppLogLevel {
  return level === 'warning' ? 'warn' : level
}
