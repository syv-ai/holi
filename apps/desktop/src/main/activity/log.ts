import { replaceSecrets } from '@holi/shared'

export type ActivityChannel = 'git' | 'sync' | 'agent' | 'plugins' | 'app'

export type ActivityLevel = 'info' | 'warn' | 'error'

export interface ActivityEntry {
  id: number
  at: string
  channel: ActivityChannel
  level: ActivityLevel
  message: string
  detail?: string
  remote?: string
  global?: boolean
  plugin?: string
}

interface ActivityInput {
  channel: ActivityChannel
  level?: ActivityLevel
  message: string
  detail?: string
  remote?: string
  global?: boolean
  plugin?: string
}

export type ActivityWrite = (input: ActivityInput) => void

export interface ActivityLog {
  write: ActivityWrite
  entries(): ActivityEntry[]
  clear(): void
}

const ACTIVITY_CAPACITY = 2000

const MAX_DETAIL = 4000

const LOG_ONLY: readonly RegExp[] = [
  /([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/@]{1,1024}(?=@)/gi,
  /([?&]code=)[^&#\s]+/gi,
  /\b((?:bearer|token|basic)\s)\s{0,8}[A-Za-z0-9._~+/=-]{16,}/gi,
]

export function scrubSecrets(text: string): string {
  const scrubbed = LOG_ONLY.reduce((out, pattern) => out.replace(pattern, '$1***'), text)
  return replaceSecrets(scrubbed, () => '***')
}

export function createActivityLog(
  opts: {
    capacity?: number
    now?: () => string
    onEntry?: (entry: ActivityEntry) => void
  } = {},
): ActivityLog {
  const capacity = Math.max(1, opts.capacity ?? ACTIVITY_CAPACITY)
  const now = opts.now ?? (() => new Date().toISOString())
  const ring: (ActivityEntry | undefined)[] = new Array(capacity)
  let start = 0
  let size = 0
  let nextId = 1

  return {
    write(input) {
      const detail =
        input.detail === undefined || input.detail.trim() === ''
          ? undefined
          : scrubSecrets(input.detail.trimEnd()).slice(0, MAX_DETAIL)
      const entry: ActivityEntry = {
        id: nextId++,
        at: now(),
        channel: input.channel,
        level: input.level ?? 'info',
        message: scrubSecrets(input.message),
        ...(detail === undefined ? {} : { detail }),
        ...(input.remote === undefined ? {} : { remote: input.remote }),
        ...(input.global === true ? { global: true } : {}),
        ...(input.plugin === undefined ? {} : { plugin: input.plugin }),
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
      } catch (err) {
        console.error('[activity] push failed:', err)
      }
    },
    entries() {
      const out: ActivityEntry[] = []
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

export function errorText(err: unknown): string {
  if (err !== null && typeof err === 'object') {
    const stderr = (err as { stderr?: unknown }).stderr
    if (typeof stderr === 'string' && stderr.trim() !== '') return stderr.trim()
    const message = (err as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return String(err)
}
