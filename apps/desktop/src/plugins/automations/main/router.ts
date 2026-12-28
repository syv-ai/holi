import {
  appBundleOf,
  isAppPrivatePath,
  isLocalOnlyPath,
  momentFireAt,
  quoteIdentifier,
  triggerHears,
  type Moment,
  type Trigger,
  type VaultEvent,
  type VaultSnapshot,
} from '@holi/shared'

/** @public */
export const BATCH_MS = 60_000
const DEDUPE_MS = 60 * 60_000
const LATE_MS = 24 * 60 * 60_000
/** @public */
export const STALE_MS = 12 * 60_000
const NAMED = 5
const LINE_MAX = 800
const FIRED_MAX = 2_000
const ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/

export interface RoutedSchedule {
  path: string
  on: readonly Trigger[]
}

type Cause =
  | { source: 'file'; kind: 'added' | 'changed'; id: string }
  | { source: 'mail'; account: string; id: string; from?: string }
  | { source: 'task'; kind: 'due' | 'overdue'; id: string }
  | { source: 'calendar'; account: string; id: string; at: number }

type FileCause = Extract<Cause, { source: 'file' }>

export interface Batch {
  progress?: Partial<Record<MomentSource, string>>
  causes: Cause[]
}

export type MomentSource = 'task' | `calendar:${string}`

/** @public */
export interface MomentFloor {
  since(source: MomentSource): number
  approvedAt: number
}

interface RunSpan {
  from: number
  to: number
  brought?: ReadonlyMap<string, number>
}

export interface TriggerRouter {
  hear(event: VaultEvent, schedules: readonly RoutedSchedule[], now: number): void
  sweep(
    schedule: RoutedSchedule,
    floor: MomentFloor,
    now: number,
  ): Partial<Record<MomentSource, number>>
  running(path: string, working: boolean): void
  settle(path: string, span: RunSpan | null, now: number): number
  due(path: string, now: number): boolean
  count(path: string): number
  batch(path: string): Batch
  started(path: string, batch: Batch): void
  reset(path: string): void
  keep(paths: ReadonlySet<string>): void
}

export function createTriggerRouter(changed?: () => void): TriggerRouter {
  const held = new Map<
    string,
    { first: number; causes: Map<string, Cause>; progress: Partial<Record<MomentSource, string>> }
  >()
  const seen = new Map<string, number>()
  const moments = new Map<string, { heard: number; list: Moment[]; unavailable?: boolean }>()
  const floors = new Map<string, number>()
  const fired = new Map<string, Map<string, number>>()
  const working = new Set<string>()
  const aside = new Map<string, Map<string, { cause: FileCause; seenKey: string; at: number }>>()

  function hold(path: string, key: string, cause: Cause, now: number): void {
    let batch = held.get(path)
    if (batch === undefined) {
      batch = { first: now, causes: new Map(), progress: {} }
      held.set(path, batch)
    }
    const added = !batch.causes.has(key)
    batch.causes.set(key, cause)
    if (cause.source === 'task' || cause.source === 'calendar') {
      const source = cause.source === 'task' ? 'task' : (`calendar:${cause.account}` as const)
      batch.progress[source] = new Date(now).toISOString()
    }
    if (added) changed?.()
  }

  return {
    hear(event, schedules, now) {
      if (event.type === 'upcoming') {
        moments.set(event.source === 'task' ? 'task' : `calendar:${event.account}`, {
          heard: now,
          list: event.moments ?? [],
          ...(event.moments === null ? { unavailable: true } : {}),
        })
        return
      }
      if (event.type !== 'happened' && event.type !== 'editor-saved') return
      for (const [key, until] of seen) if (until <= now) seen.delete(key)
      for (const s of schedules) {
        if (!s.on.some((t) => triggerHears(t, event))) continue
        const editorSaved = event.type === 'editor-saved'
        const source = editorSaved ? 'file' : event.source
        const id = editorSaved ? event.path : event.id
        const identity =
          !editorSaved && event.type === 'happened' && event.source === 'mail'
            ? `${event.account}\u0000`
            : ''
        const key = `${s.path}\u0000${source}\u0000${identity}${id}\u0000${event.version}`
        if (editorSaved) {
          if (heardFile(id) && !seen.has(key)) {
            seen.set(key, now + DEDUPE_MS)
            hold(s.path, `file\u0000${id}`, { source: 'file', kind: event.kind, id }, now)
          }
          continue
        }
        if (
          source === 'file' &&
          working.has(s.path) &&
          (event.kind === 'added' || event.kind === 'changed')
        ) {
          let set = aside.get(s.path)
          if (set === undefined) {
            set = new Map()
            aside.set(s.path, set)
          }
          const kind = set.get(event.id)?.cause.kind ?? event.kind
          set.set(event.id, {
            cause: { source: 'file', kind, id: event.id },
            seenKey: key,
            at: Date.parse(event.version),
          })
          continue
        }
        if (source === 'file' && working.has(s.path)) continue
        if (seen.has(key)) continue
        seen.set(key, now + DEDUPE_MS)
        const cause: Cause | null =
          event.source === 'mail'
            ? {
                source: 'mail',
                account: event.account!,
                id: event.id,
                ...(event.from ? { from: event.from } : {}),
              }
            : event.kind === 'added' || event.kind === 'changed'
              ? { source: 'file', kind: event.kind, id: event.id }
              : null
        if (cause !== null) hold(s.path, `${event.source}\u0000${identity}${event.id}`, cause, now)
      }
    },

    sweep(schedule, floor, now) {
      const moved: Partial<Record<MomentSource, number>> = {}
      let done = fired.get(schedule.path)
      if (done === undefined) {
        done = new Map()
        fired.set(schedule.path, done)
      }
      const sources: MomentSource[] = schedule.on.some((t) => t.source === 'task') ? ['task'] : []
      for (const account of new Set(
        schedule.on.flatMap((t) => (t.source === 'calendar' && t.account ? [t.account] : [])),
      ))
        sources.push(`calendar:${account}`)
      for (const source of sources) {
        const account = source.startsWith('calendar:')
          ? source.slice('calendar:'.length)
          : undefined
        const fkey = `${schedule.path}\u0000${source}`
        let first = floors.get(fkey)
        if (first === undefined) {
          first = floor.since(source)
          floors.set(fkey, first)
        }
        const from = Math.max(first, floor.approvedAt, now - LATE_MS)
        for (const [key, at] of done)
          if (key.startsWith(`${source}\u0000`) && at <= from) done.delete(key)
        const momentKey = source
        const told = moments.get(momentKey)
        if (told === undefined || told.unavailable || now - told.heard > STALE_MS) continue
        const eventSource = account === undefined ? 'task' : 'calendar'
        for (const m of told.list) {
          for (const t of schedule.on) {
            if (account !== undefined && (t.source !== 'calendar' || t.account !== account))
              continue
            const at = momentFireAt(t, eventSource, m)
            if (at === null || at <= from || at > now) continue
            const key = `${source}\u0000${m.id}\u0000${m.kind}\u0000${at}`
            if (done.has(key)) continue
            done.set(key, at)
            const cause: Cause =
              account === undefined
                ? { source: 'task', kind: m.kind === 'due' ? 'due' : 'overdue', id: m.id }
                : { source: 'calendar', account, id: m.id, at: Date.parse(m.at) }
            hold(schedule.path, `${source}\u0000${m.id}\u0000${m.kind}`, cause, now)
          }
        }
        moved[source] = now
      }
      while (done.size > FIRED_MAX) done.delete(done.keys().next().value!)
      return moved
    },

    running(path, w) {
      if (w) working.add(path)
      else working.delete(path)
    },

    settle(path, span, now) {
      const set = aside.get(path)
      aside.delete(path)
      if (set === undefined || span === null) return 0
      const own = (id: string, at: number): boolean =>
        at >= span.from && at <= span.to && at > (span.brought?.get(id) ?? -Infinity)
      let held = 0
      for (const [id, { cause, seenKey, at }] of set) {
        if (Number.isNaN(at) || own(id, at)) continue
        if (seen.has(seenKey)) continue
        seen.set(seenKey, now + DEDUPE_MS)
        hold(path, `file\u0000${id}`, cause, now)
        held++
      }
      return held
    },

    due(path, now) {
      const batch = held.get(path)
      return batch !== undefined && now - batch.first >= BATCH_MS
    },

    count(path) {
      return held.get(path)?.causes.size ?? 0
    },
    batch(path) {
      const pending = held.get(path)
      return { causes: [...(pending?.causes.values() ?? [])], progress: { ...pending?.progress } }
    },

    started(path, batch) {
      const waiting = held.get(path)
      if (waiting === undefined) return
      const told = new Set(batch.causes)
      for (const [key, cause] of waiting.causes) if (told.has(cause)) waiting.causes.delete(key)
      if (waiting.causes.size === 0) held.delete(path)
      else waiting.progress = {}
    },

    reset(path) {
      held.delete(path)
      fired.delete(path)
      working.delete(path)
      aside.delete(path)
      const prefix = `${path}\u0000`
      for (const key of seen.keys()) if (key.startsWith(prefix)) seen.delete(key)
      for (const key of floors.keys()) if (key.startsWith(prefix)) floors.delete(key)
    },

    keep(paths) {
      const keeps = (key: string): boolean => paths.has(key.slice(0, key.indexOf('\u0000')))
      for (const path of held.keys()) if (!paths.has(path)) held.delete(path)
      for (const path of fired.keys()) if (!paths.has(path)) fired.delete(path)
      for (const path of working) if (!paths.has(path)) working.delete(path)
      for (const path of aside.keys()) if (!paths.has(path)) aside.delete(path)
      for (const key of seen.keys()) if (!keeps(key)) seen.delete(key)
      for (const key of floors.keys()) if (!keeps(key)) floors.delete(key)
    },
  }
}

const pad = (n: number): string => String(n).padStart(2, '0')

function describeCause(c: Cause): string {
  switch (c.source) {
    case 'file':
      return `file ${quoteIdentifier(c.id)} ${c.kind}`
    case 'mail':
      return c.from !== undefined && ADDRESS.test(c.from)
        ? `mail thread ${quoteIdentifier(c.id)} on ${quoteIdentifier(c.account)} from ${quoteIdentifier(c.from)}`
        : `mail thread ${quoteIdentifier(c.id)} on ${quoteIdentifier(c.account)}`
    case 'task':
      return `task ${quoteIdentifier(c.id)} ${c.kind}`
    case 'calendar': {
      const at = new Date(c.at)
      const time = Number.isNaN(at.getTime())
        ? ''
        : ` at ${pad(at.getHours())}:${pad(at.getMinutes())}`
      return `calendar event ${quoteIdentifier(c.id)} on ${quoteIdentifier(c.account)} starts${time}`
    }
  }
}

export function describeBatch(batch: Batch): string {
  const parts: string[] = []
  let length = 0
  for (const c of batch.causes) {
    if (parts.length === NAMED) break
    const part = describeCause(c)
    const separator = parts.length === 0 ? 0 : 2
    const omittedAfter = batch.causes.length - parts.length - 1
    const suffixLength = omittedAfter > 0 ? `; and ${omittedAfter} more`.length : 0
    if (length + separator + part.length + suffixLength > LINE_MAX) continue
    parts.push(part)
    length += separator + part.length
  }
  const more = batch.causes.length - parts.length
  if (parts.length === 0 && more > 0)
    return more === 1
      ? '1 event whose name is too long to give here'
      : `${more} events whose names are too long to give here`
  return more > 0 ? `${parts.join('; ')}; and ${more} more` : parts.join('; ')
}

const QUIET = ['.holi/', '.claude/']

function heardFile(path: string): boolean {
  if (QUIET.some((dir) => path.startsWith(dir)) || isLocalOnlyPath(path)) return false
  const bundle = appBundleOf(path)
  return bundle === null || !isAppPrivatePath(path.slice(bundle.length + 1))
}

export function fileEvents(
  before: VaultSnapshot,
  after: VaultSnapshot,
): (VaultEvent & { type: 'happened' })[] {
  const was = new Map<string, string>()
  for (const f of [...before.docs, ...before.files]) was.set(f.path, f.updatedAt)
  const out: (VaultEvent & { type: 'happened' })[] = []
  for (const f of [...after.docs, ...after.files]) {
    if (!heardFile(f.path)) continue
    const prior = was.get(f.path)
    if (prior === f.updatedAt) continue
    const kind = prior === undefined ? 'added' : 'changed'
    out.push({
      type: 'happened',
      source: 'file',
      kind,
      id: f.path,
      version: f.updatedAt,
    })
  }
  return out
}
