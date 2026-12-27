import { Document, parse as parseYaml, parseDocument } from 'yaml'
import {
  CronError,
  describeCron,
  neverComes,
  nextCronTime,
  parseCron,
  shortestGapMinutes,
  type Cron,
} from './cron'
import { parseDateTime } from './dates'
import { splitFrontmatter } from './frontmatter'
import { normalizeText } from './normalize-md'
import { isVaultPath, SCHEDULES_SURFACE_DIR } from './path-safety'
import { readAllowList } from './run-rules'
import { describeTriggers, parseTriggers, triggerYaml, type Trigger } from './triggers'
import { isWholeIdentifier } from './untrusted'

export const SCHEDULES_DIR = SCHEDULES_SURFACE_DIR

export const MIN_SCHEDULE_GAP_MINUTES = 5

export const ON_TIME_START_MINUTES = 2

export interface RunStart {
  at: number
  moment: number | null
}

const clockMinute = (ms: number): number => Math.floor(ms / 60_000)

const closerThanTheGap = (a: number, b: number): boolean =>
  Math.abs(clockMinute(b) - clockMinute(a)) < MIN_SCHEDULE_GAP_MINUTES

const startedOnTime = (at: number, moment: number): boolean => {
  const late = at - moment
  return late >= 0 && late < ON_TIME_START_MINUTES * 60_000
}

export const runStart = (at: number, moment?: number): RunStart => ({
  at,
  moment: moment !== undefined && startedOnTime(at, moment) ? moment : null,
})

export function startsTooSoon(previous: RunStart, next: RunStart): boolean {
  return previous.moment !== null &&
    next.moment !== null &&
    startedOnTime(previous.at, previous.moment) &&
    startedOnTime(next.at, next.moment)
    ? closerThanTheGap(previous.moment, next.moment)
    : closerThanTheGap(previous.at, next.at)
}

export type ScheduleWhen =
  { kind: 'cron'; crons: Cron[] } | { kind: 'at'; stamp: string; local: Date }

export interface ScheduleDef {
  name: string
  when?: ScheduleWhen
  on: Trigger[]
  holi?: string
  model?: string
  catchUpMinutes?: number
  allow: string[]
  prompt: string
}

export type ScheduleParse = { ok: true; def: ScheduleDef } | { ok: false; error: string }

export function isScheduleFilePath(path: string): boolean {
  if (!path.startsWith(`${SCHEDULES_DIR}/`)) return false
  const rest = path.slice(SCHEDULES_DIR.length + 1)
  return !rest.includes('/') && rest.endsWith('.local.md') && rest !== '.local.md'
}

export function scheduleFileNameError(path: string): string | null {
  if (!isWholeIdentifier(path))
    return 'its file name holds a line break or a character that does not show: rename the file'
  if (!isVaultPath(path))
    return 'its file name holds a backslash or is a path the vault does not allow: rename the file'
  return null
}

export function scheduleSlug(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return base.replace(/\.md$/, '').replace(/\.local$/, '')
}

const withoutByteOrderMark = (text: string): string => text.replace(/^\ufeff/, '')

const MODEL_RE = /^[A-Za-z0-9][\w.:[\]-]*(?:\/[A-Za-z0-9][\w.:[\]-]*)?$/

const HOLI_ID_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

export function catchUpOf(text: string): number | null {
  const t = text.trim().toLowerCase()
  if (t === 'none' || t === '0') return 0
  const m = /^(\d{1,5})\s*([mh])$/.exec(t)
  if (m === null) return null
  const minutes = Number(m[1]) * (m[2] === 'h' ? 60 : 1)
  return minutes <= 43_200 ? minutes : null
}

export function catchUpText(minutes: number): string {
  if (minutes === 0) return 'none'
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
}

function localStamp(stamp: string): Date | null {
  const naive = parseDateTime(stamp)
  if (naive === null) return null
  const d = new Date(naive)
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
  )
}

export function neverComesError(when: ScheduleWhen | undefined): string | null {
  const cron = when?.kind === 'cron' ? when.crons.find(neverComes) : undefined
  return cron === undefined ? null : `cron: "${cron.source}" names a date that never comes`
}

export function neverStartsError({ when, on }: Pick<ScheduleDef, 'when' | 'on'>): string | null {
  return on.length === 0 && when?.kind === 'cron' && when.crons.every(neverComes)
    ? neverComesError(when)
    : null
}

export function parseScheduleFile(text: string, path: string): ScheduleParse {
  let yaml: string | null
  let body: string
  try {
    ;({ yaml, body } = splitFrontmatter(withoutByteOrderMark(text)))
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
  if (yaml === null)
    return { ok: false, error: 'no frontmatter: it needs a `cron`, an `at` or an `on`' }
  let fm: unknown
  try {
    fm = parseYaml(`\n${yaml}`)
  } catch (err) {
    return { ok: false, error: `the frontmatter is not YAML: ${(err as Error).message}` }
  }
  if (fm === null || typeof fm !== 'object' || Array.isArray(fm)) {
    return { ok: false, error: 'the frontmatter is not a map' }
  }
  const f = fm as Record<string, unknown>

  const rawName = f['name']
  if (rawName !== undefined && (typeof rawName !== 'string' || rawName.trim() === '')) {
    return { ok: false, error: '`name` must be text' }
  }
  const name = typeof rawName === 'string' ? rawName.trim() : scheduleSlug(path)

  const cronText = f['cron']
  const atText = f['at']
  if (cronText !== undefined && atText !== undefined) {
    return { ok: false, error: 'give a `cron` or an `at`, not both' }
  }
  let when: ScheduleWhen | undefined
  if (cronText !== undefined) {
    const texts = Array.isArray(cronText) ? cronText : [cronText]
    if (texts.length === 0) return { ok: false, error: '`cron` names no time' }
    const crons: Cron[] = []
    for (const text of texts) {
      if (typeof text !== 'string') return { ok: false, error: '`cron` must be quoted text' }
      let cron: Cron
      try {
        cron = parseCron(text)
      } catch (err) {
        if (err instanceof CronError) return { ok: false, error: `cron: ${err.message}` }
        throw err
      }
      if (shortestGapMinutes(cron) < MIN_SCHEDULE_GAP_MINUTES) {
        return {
          ok: false,
          error: `cron: runs more often than every ${MIN_SCHEDULE_GAP_MINUTES} minutes`,
        }
      }
      crons.push(cron)
    }
    when = { kind: 'cron', crons }
  } else if (atText !== undefined) {
    const stamp = typeof atText === 'string' ? atText.trim() : null
    const local = stamp === null ? null : localStamp(stamp)
    if (stamp === null || local === null) {
      return { ok: false, error: '`at` must be a quoted local time, "YYYY-MM-DDTHH:MM"' }
    }
    when = { kind: 'at', stamp, local }
  }

  const on = parseTriggers(f['on'])
  if (!on.ok) return on
  if (when === undefined && on.triggers.length === 0) {
    return { ok: false, error: 'it needs a `cron`, an `at` or an `on`' }
  }

  const rawHoli = f['holi']
  if (rawHoli !== undefined && (typeof rawHoli !== 'string' || !HOLI_ID_RE.test(rawHoli))) {
    return { ok: false, error: '`holi` is the id of a Holi, like `assistant`' }
  }

  const rawCatchUp = f['catch-up']
  let catchUpMinutes: number | undefined
  if (rawCatchUp !== undefined) {
    const minutes = typeof rawCatchUp === 'string' ? catchUpOf(rawCatchUp) : null
    if (minutes === null) {
      return { ok: false, error: '`catch-up` is `none` or a time like `30m` or `12h`' }
    }
    catchUpMinutes = minutes
  }

  const rawModel = f['model']
  if (rawModel !== undefined && (typeof rawModel !== 'string' || !MODEL_RE.test(rawModel))) {
    return { ok: false, error: '`model` must be a model name like `sonnet` or `provider/model-id`' }
  }

  const read = readAllowList(f['allow'])
  if (!read.ok) return read
  const { allow } = read

  if (body === '')
    return { ok: false, error: 'the prompt (the body under the frontmatter) is empty' }
  return {
    ok: true,
    def: {
      name,
      ...(when === undefined ? {} : { when }),
      on: on.triggers,
      ...(typeof rawHoli === 'string' ? { holi: rawHoli } : {}),
      ...(typeof rawModel === 'string' ? { model: rawModel } : {}),
      ...(catchUpMinutes === undefined ? {} : { catchUpMinutes }),
      allow,
      prompt: body,
    },
  }
}

export function scheduleApprovalText(def: ScheduleDef): string {
  const prompt = normalizeText(def.prompt, '', []).trim()
  return JSON.stringify({
    prompt,
    model: def.model ?? null,
    allow: def.allow,
    ...(def.holi === undefined ? {} : { holi: def.holi }),
    ...(def.on.length === 0 ? {} : { on: def.on }),
  })
}

export function describeScheduleWhen(when: ScheduleWhen): string {
  return when.kind === 'cron'
    ? when.crons.map(describeCron).join(' · ')
    : `Once, at ${when.stamp.replace('T', ' ')}`
}

function nextOfCrons(crons: readonly Cron[], after: Date): Date | null {
  let best: Date | null = null
  for (const cron of crons) {
    const next = nextCronTime(cron, after)
    if (next !== null && (best === null || next.getTime() < best.getTime())) best = next
  }
  return best
}

export function describeSchedule(def: Pick<ScheduleDef, 'when' | 'on'>): string {
  const parts = def.when === undefined ? [] : [describeScheduleWhen(def.when)]
  if (def.on.length > 0) {
    const on = describeTriggers(def.on)
    parts.push(parts.length === 0 ? on : on.charAt(0).toLowerCase() + on.slice(1))
  }
  return parts.join('; ')
}

export function dueRun(when: ScheduleWhen, since: Date, now: Date): Date | null {
  const next =
    when.kind === 'at'
      ? when.local.getTime() > since.getTime()
        ? when.local
        : null
      : nextOfCrons(when.crons, since)
  return next !== null && next.getTime() <= now.getTime() ? next : null
}

function latestOfCron(cron: Cron, since: Date, now: Date, next: typeof nextCronTime): Date | null {
  const end = now.getTime()
  const after = (from: number): number => next(cron, new Date(from))?.getTime() ?? Infinity
  let lo = after(since.getTime())
  if (!(lo <= end)) return null
  let hi = end
  while (hi - lo >= 60_000) {
    const mid = lo + Math.floor((hi - lo) / 2)
    const later = after(mid)
    if (later <= end) lo = later
    else hi = mid
  }
  return new Date(lo)
}

export function latestDueRun(
  when: ScheduleWhen,
  since: Date,
  now: Date,
  next: typeof nextCronTime = nextCronTime,
): Date | null {
  if (when.kind === 'at') return dueRun(when, since, now)
  let latest: Date | null = null
  for (const cron of when.crons) {
    const found = latestOfCron(cron, since, now, next)
    if (found !== null && (latest === null || found.getTime() > latest.getTime())) latest = found
  }
  return latest
}

export function nextRun(when: ScheduleWhen, now: Date): Date | null {
  if (when.kind === 'at') return when.local.getTime() > now.getTime() ? when.local : null
  return nextOfCrons(when.crons, now)
}

export function onTimeMoment(when: ScheduleWhen | undefined, start: Date): number | null {
  if (when === undefined || Number.isNaN(start.getTime())) return null
  let from = new Date((clockMinute(start.getTime()) - ON_TIME_START_MINUTES) * 60_000)
  let found: number | null = null
  for (let i = 0; i < ON_TIME_START_MINUTES; i++) {
    const due = dueRun(when, from, start)
    if (due === null) break
    found = due.getTime()
    from = due
  }
  return found
}

export type ScheduleTrigger =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekdays'; time: string }
  | { kind: 'weekly'; day: number; time: string }
  | { kind: 'custom'; cron: string }

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function triggerOfCron(source: string): ScheduleTrigger {
  const parts = source.trim().split(/\s+/)
  const custom: ScheduleTrigger = { kind: 'custom', cron: source.trim() }
  if (parts.length !== 5) return custom
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string]
  if (!/^\d{1,2}$/.test(min) || Number(min) > 59 || dom !== '*' || mon !== '*') return custom
  const minute = Number(min)
  if (hour === '*' && dow === '*') return { kind: 'hourly', minute }
  if (!/^\d{1,2}$/.test(hour) || Number(hour) > 23) return custom
  const time = `${hour.padStart(2, '0')}:${min.padStart(2, '0')}`
  if (dow === '*') return { kind: 'daily', time }
  if (dow === '1-5') return { kind: 'weekdays', time }
  if (/^[0-6]$/.test(dow)) return { kind: 'weekly', day: Number(dow), time }
  return custom
}

export function cronOfTrigger(trigger: ScheduleTrigger): string {
  if (trigger.kind === 'custom') return trigger.cron.trim()
  if (trigger.kind === 'hourly') return `${trigger.minute} * * * *`
  const m = TIME_RE.exec(trigger.time)
  const [h, min] = m === null ? [9, 0] : [Number(m[1]), Number(m[2])]
  const dow =
    trigger.kind === 'daily' ? '*' : trigger.kind === 'weekdays' ? '1-5' : String(trigger.day)
  return `${min} ${h} * * ${dow}`
}

export interface ScheduleDraft {
  name: string
  crons: string[]
  holi?: string
  model?: string
  allow?: string[]
  catchUpMinutes?: number
  prompt: string
  on?: Trigger[]
}

export function scheduleFileText(draft: ScheduleDraft, text?: string): string {
  let yaml = ''
  if (text !== undefined) {
    try {
      yaml = splitFrontmatter(withoutByteOrderMark(text)).yaml ?? ''
    } catch {
      yaml = ''
    }
  }
  const doc = yaml.trim() === '' ? new Document({}) : parseDocument(yaml)
  const set = (key: string, value: unknown): void => {
    if (value === undefined) doc.delete(key)
    else doc.set(key, value)
  }
  set('name', draft.name.trim())
  set(
    'cron',
    doc.has('at') || draft.crons.length === 0
      ? undefined
      : draft.crons.length === 1
        ? draft.crons[0]
        : draft.crons,
  )
  set('holi', draft.holi?.trim() || undefined)
  set('model', draft.model?.trim() || undefined)
  set('allow', draft.allow !== undefined && draft.allow.length > 0 ? draft.allow : undefined)
  set(
    'catch-up',
    draft.catchUpMinutes === undefined ? undefined : catchUpText(draft.catchUpMinutes),
  )
  if (draft.on !== undefined)
    set('on', draft.on.length === 0 ? undefined : draft.on.map(triggerYaml))
  return `---\n${doc.toString({ lineWidth: 0 })}---\n\n${draft.prompt.trim()}\n`
}
