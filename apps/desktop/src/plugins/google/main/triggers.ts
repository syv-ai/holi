import type { CalendarOverrides } from './calendar'
import type { GoogleData } from './data'
import type { Disposer, PluginCtx } from '../../../main/plugin-api'
import { type Moment, type TriggerInterest } from '@holi/shared'

const POLL_MS = 5 * 60_000
const AHEAD_MS = 25 * 3_600_000
const BEHIND_MS = 3_600_000
const THREADS = 25
const INTEREST_MS = 3 * 60_000

export interface GoogleTriggerDeps {
  bind(account: string): Promise<{ data: GoogleData; isCurrent(): Promise<boolean> } | null>
  overrides(): Promise<CalendarOverrides>
  pollMs?: number
  now?: () => Date
  log?: (msg: string) => void
}

type Watch = {
  key: string
  account: string
  query?: string
  running: boolean
  data?: GoogleData
  seen?: { versions: Map<string, string | null>; reach: Reach }
  published: boolean
}

type Reach = { floor: number; gap?: { above: number; below: number } }

function surfaced(reach: Reach, time: number): boolean {
  const { floor, gap } = reach
  return time <= floor && !(gap !== undefined && time > gap.above && time < gap.below)
}

function reachAfter(
  prior: Reach | undefined,
  page: { oldest: number; more: boolean; continues: boolean },
): Reach {
  const { oldest } = page
  if (!page.more) return { floor: -Infinity }
  if (prior === undefined) return { floor: oldest }
  if (oldest === Infinity) return prior
  if (!page.continues && oldest > prior.floor)
    return { floor: oldest, gap: { above: prior.gap?.above ?? prior.floor, below: oldest } }
  if (prior.gap === undefined) return { floor: oldest }
  return {
    floor: oldest,
    gap: { above: prior.gap.above, below: Math.min(prior.gap.below, oldest) },
  }
}

export function startGoogleTriggers(ctx: PluginCtx, deps: GoogleTriggerDeps): Disposer {
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((msg: string) => console.log('[google triggers] ' + msg))
  const watches = new Map<string, Watch>()
  const pending = new Set<Promise<void>>()
  let toldAt = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  let drainage: Promise<void> | undefined

  function withdraw(watch: Watch): void {
    if (!watch.published) return
    watch.published = false
    ctx.events.emit({ type: 'upcoming', source: 'calendar', account: watch.account, moments: null })
  }
  function owned(watch: Watch): boolean {
    return !stopped && watches.get(watch.key) === watch && now().getTime() - toldAt <= INTEREST_MS
  }
  async function pollOne(watch: Watch): Promise<void> {
    const binding = await deps.bind(watch.account)
    if (!owned(watch)) return
    if (!binding) {
      watch.seen = undefined
      watch.data = undefined
      withdraw(watch)
      return
    }
    async function current(): Promise<boolean> {
      if (!owned(watch)) return false
      const live = await binding!.isCurrent()
      if (!owned(watch)) return false
      if (!live) {
        watch.seen = undefined
        watch.data = undefined
        withdraw(watch)
      }
      return live
    }
    if (!(await current())) return
    if (watch.data !== binding.data) {
      watch.seen = undefined
      watch.data = binding.data
      withdraw(watch)
    }
    if (watch.query === undefined) {
      const overrides = await deps.overrides()
      if (!(await current())) return
      const at = now().getTime()
      const events = await binding.data.fetchAgenda(
        {
          timeMin: new Date(at - BEHIND_MS).toISOString(),
          timeMax: new Date(at + AHEAD_MS).toISOString(),
        },
        overrides,
      )
      if (!(await current())) return
      const moments: Moment[] = events
        .filter((event) => !event.allDay)
        .map((event) => ({
          id: event.id,
          kind: 'starts',
          at: new Date(event.start).toISOString(),
          account: watch.account,
        }))
      watch.published = true
      ctx.events.emit({ type: 'upcoming', source: 'calendar', account: watch.account, moments })
      return
    }
    const page = await binding.data.threads(
      { query: watch.query, limit: THREADS },
      { freshPage: true },
    )
    if (!(await current())) return
    const before = watch.seen?.versions
    const reach = watch.seen?.reach
    const after = new Map<string, string | null>()
    const unreadable = page.unreadableThreadIds ?? []
    let oldest = Infinity
    let unchanged = false
    for (const thread of page.threads) {
      const version = thread.messageCount + ':' + thread.date
      const previous = before?.get(thread.id)
      const time = Date.parse(thread.date)
      if (time < oldest) oldest = time
      if (previous === version) unchanged = true
      after.set(thread.id, version)
      if (before === undefined || previous === null || previous === version || thread.answered)
        continue
      if (previous === undefined && reach !== undefined && surfaced(reach, time)) continue
      if (!owned(watch)) return
      ctx.events.emit({
        type: 'happened',
        source: 'mail',
        account: watch.account,
        kind: 'new',
        id: thread.id,
        version,
        query: watch.query,
        from: thread.from.email,
      })
    }
    const missing = new Set(page.notFoundThreadIds)
    for (const id of unreadable) {
      const version = before === undefined ? null : before.get(id)
      if (version !== undefined && !after.has(id) && !missing.has(id)) after.set(id, version)
    }
    if (!owned(watch)) return
    watch.seen = {
      versions: after,
      reach: reachAfter(reach, {
        oldest,
        more: !!page.nextPageToken,
        continues: unchanged && unreadable.length === 0,
      }),
    }
  }
  function quiet(): void {
    const retired = [...watches.values()]
    watches.clear()
    if (timer !== null) clearInterval(timer)
    timer = null
    for (const watch of retired) withdraw(watch)
  }
  function poll(): void {
    if (stopped) return
    if (now().getTime() - toldAt > INTEREST_MS) return quiet()
    for (const watch of watches.values()) {
      if (watch.running) continue
      watch.running = true
      const job = pollOne(watch)
        .catch((error: unknown) => {
          if (owned(watch)) withdraw(watch)
          log('Google polling ' + watch.account + ': ' + String(error))
        })
        .finally(() => {
          watch.running = false
          pending.delete(job)
        })
      pending.add(job)
    }
  }
  function update(interest: TriggerInterest): void {
    if (stopped) return
    if (now().getTime() - toldAt > INTEREST_MS) quiet()
    toldAt = now().getTime()
    const wanted = new Map<string, { account: string; query?: string }>()
    for (const account of interest.calendar) wanted.set(JSON.stringify([account]), { account })
    for (const { account, query } of interest.mail)
      wanted.set(JSON.stringify([account, query]), { account, query })
    for (const [key, watch] of watches) {
      if (wanted.has(key)) continue
      watches.delete(key)
      withdraw(watch)
    }
    let added = false
    for (const [key, value] of wanted) {
      if (watches.has(key)) continue
      watches.set(key, { key, ...value, running: false, published: false })
      added = true
    }
    if (!watches.size) return quiet()
    if (timer === null) timer = setInterval(poll, deps.pollMs ?? POLL_MS)
    if (added) poll()
  }
  const unhear = ctx.events.on((event) => {
    if (event.type === 'interest') update(event.interest)
  })
  function stop(): Promise<void> {
    if (drainage !== undefined) return drainage
    stopped = true
    unhear()
    quiet()
    ctx.activationSignal?.removeEventListener('abort', abort)
    drainage = Promise.all([...pending]).then(() => {})
    return drainage
  }
  const abort = (): void => {
    void stop()
  }
  ctx.activationSignal?.addEventListener('abort', abort, { once: true })
  if (ctx.activationSignal?.aborted) void stop()
  return stop
}
