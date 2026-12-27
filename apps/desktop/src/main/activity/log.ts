import { stripVTControlCharacters } from 'node:util'
import { replaceSecrets, replaceUrlUserinfo, viewsOfHidden } from '@holi/shared'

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

const MAX_ERROR_LINE = 200

function scrubLogRules(text: string): string {
  return replaceUrlUserinfo(text, () => '***')
    .replace(
      /([?&](?:access_token|refresh_token|client_secret|api_key|token|code)=)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^&#\s]+)/gi,
      '$1***',
    )
    .replace(
      /(["']?(?:access_token|refresh_token|client_secret|api_key)["']?\s*:\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi,
      '$1"***"',
    )
    .replace(/\bya29\.[A-Za-z0-9._~-]+/g, '***')
    .replace(/\b1\/\/[A-Za-z0-9._~-]{8,}/g, '***')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '***')
    .replace(/\b(bearer|token|basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 ***')
    .replace(
      /\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+)/gi,
      (match, key: string, value: string, offset: number, input: string) => {
        const query = input[offset - 1] === '?' || input[offset - 1] === '&'
        const scrubbedQuery =
          query &&
          /^(?:access_token|refresh_token|client_secret|api_key|token)$/i.test(key) &&
          /^\*{3}(?:[&#]|$)/.test(value)
        return scrubbedQuery ? match : `${key}=***`
      },
    )
}

export function scrubSecrets(text: string): string {
  const views = viewsOfHidden(text)
  const masked = views === undefined ? text : replaceSecrets(text, () => '***', views)
  return replaceSecrets(scrubLogRules(stripVTControlCharacters(masked)), () => '***')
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

export function errorLine(err: unknown): string {
  const lines = scrubSecrets(errorText(err))
    .split('\n')
    .map((line) => line.trim().split('\r').at(-1)!)
    .map((line) => line.replace(/[\s\p{Cc}]+/gu, ' ').trim())
    .map((line) => line.replace(/^(fatal|error):\s*/i, ''))
    .filter((line) => line !== '')
  const line = lines.find((l) => !/^(warning|hint):/i.test(l)) ?? lines[0] ?? ''
  const said = line.replace(/[:.]$/, '')
  return said.length > MAX_ERROR_LINE ? `${said.slice(0, MAX_ERROR_LINE)}…` : said
}
