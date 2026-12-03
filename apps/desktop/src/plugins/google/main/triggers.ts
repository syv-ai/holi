import type { CalendarOverrides } from './calendar'
import type { GoogleData } from './data'
import type { Disposer, PluginCtx } from '../../../main/plugin-api'
import { NO_INTEREST, type Moment, type TriggerInterest } from '@holi/shared'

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

export function startGoogleTriggers(ctx: PluginCtx, deps: GoogleTriggerDeps): Disposer {
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((msg: string) => console.log(`[google triggers] ${msg}`))
  let interest: TriggerInterest = NO_INTEREST
  let toldAt = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false
  const accountGeneration = new Map<string, number>()
  const seen = new Map<string, Map<string, string | null>>()
  const published = new Set<string>()
  const pending = new Set<Promise<void>>()
  const queries = new Map<string, number>()
  const dataForQuery = new Map<string, GoogleData>()

  const keyOf = (account: string, query: string) => `${account}\u0000${query}`
  const wanted = (account: string) =>
    interest.calendar.includes(account) || interest.mail.some((m) => m.account === account)
  const valid = async (
    account: string,
    binding: Awaited<ReturnType<typeof deps.bind>>,
    gen: number,
  ) =>
    !stopped &&
    gen === (accountGeneration.get(account) ?? 0) &&
    wanted(account) &&
    binding !== null &&
    (await binding.isCurrent())
  const emitEmpty = (account: string) => {
    if (published.delete(account))
      ctx.events.emit({ type: 'upcoming', source: 'calendar', account, moments: null })
  }
  async function pollOne(account: string, gen: number) {
    const binding = await deps.bind(account)
    if (!binding || !(await valid(account, binding, gen))) return
    if (interest.calendar.includes(account)) {
      const overrides = await deps.overrides()
      if (!(await valid(account, binding, gen))) return
      const at = now().getTime()
      const events = await binding.data.fetchAgenda(
        {
          timeMin: new Date(at - BEHIND_MS).toISOString(),
          timeMax: new Date(at + AHEAD_MS).toISOString(),
        },
        overrides,
      )
      if (!(await valid(account, binding, gen))) return
      const moments: Moment[] = events
        .filter((e) => !e.allDay)
        .map((e) => ({
          id: e.id,
          kind: 'starts',
          at: new Date(e.start).toISOString(),
          account,
        }))
      ctx.events.emit({ type: 'upcoming', source: 'calendar', account, moments })
      published.add(account)
    }
    for (const { query } of interest.mail.filter((m) => m.account === account)) {
      const key = keyOf(account, query)
      const queryGen = queries.get(key)
      if (queryGen === undefined || queryGen !== gen) continue
      if (dataForQuery.get(key) !== binding.data) {
        seen.delete(key)
        dataForQuery.set(key, binding.data)
      }
      const page = await binding.data.threads({ query, limit: THREADS }, { freshPage: true })
      if (!(await valid(account, binding, gen)) || queries.get(key) !== queryGen) continue
      const before = seen.get(key)
      const after = new Map<string, string | null>()
      for (const t of page.threads) {
        const version = `${t.messageCount}:${t.date}`
        const previous = before?.get(t.id)
        after.set(t.id, version)
        if (before === undefined || previous === null || previous === version || t.answered)
          continue
        ctx.events.emit({
          type: 'happened',
          source: 'mail',
          account,
          kind: 'new',
          id: t.id,
          version,
          query,
          from: t.from.email,
        })
      }
      const missing = new Set(page.notFoundThreadIds)
      for (const id of page.unreadableThreadIds ?? []) {
        const version = before === undefined ? null : before.get(id)
        if (version !== undefined && !after.has(id) && !missing.has(id)) after.set(id, version)
      }
      seen.set(key, after)
    }
  }
  function poll() {
    if (stopped) return
    if (now().getTime() - toldAt > INTEREST_MS) {
      quiet()
      return
    }
    const accounts = new Set([...interest.calendar, ...interest.mail.map((m) => m.account)])
    for (const account of accounts) {
      const gen = accountGeneration.get(account) ?? 0
      const job = pollOne(account, gen).catch((err: unknown) =>
        log(`Google polling ${account}: ${String(err)}`),
      )
      pending.add(job)
      void job.finally(() => pending.delete(job))
    }
  }
  function quiet() {
    for (const account of [...published]) emitEmpty(account)
    for (const account of new Set([...interest.calendar, ...interest.mail.map((m) => m.account)]))
      accountGeneration.set(account, (accountGeneration.get(account) ?? 0) + 1)
    interest = NO_INTEREST
    seen.clear()
    queries.clear()
    dataForQuery.clear()
    if (timer !== null) clearInterval(timer)
    timer = null
  }
  const unhear = ctx.events.on((event) => {
    if (event.type !== 'interest') return
    if (stopped) return
    if (now().getTime() - toldAt > INTEREST_MS) quiet()
    const was = interest
    const next = event.interest
    const accounts = new Set([
      ...was.calendar,
      ...next.calendar,
      ...was.mail.map((m) => m.account),
      ...next.mail.map((m) => m.account),
    ])
    for (const account of accounts) {
      const old = JSON.stringify({
        calendar: was.calendar.includes(account),
        mail: was.mail.filter((m) => m.account === account),
      })
      const fresh = JSON.stringify({
        calendar: next.calendar.includes(account),
        mail: next.mail.filter((m) => m.account === account),
      })
      if (old !== fresh) accountGeneration.set(account, (accountGeneration.get(account) ?? 0) + 1)
    }
    interest = next
    toldAt = now().getTime()
    const keys = new Set(next.mail.map(({ account, query }) => keyOf(account, query)))
    for (const key of queries.keys())
      if (!keys.has(key)) {
        queries.delete(key)
        seen.delete(key)
        dataForQuery.delete(key)
      }
    for (const key of keys)
      if (!queries.has(key)) {
        const account = next.mail.find((m) => key === keyOf(m.account, m.query))!.account
        queries.set(key, accountGeneration.get(account) ?? 0)
      }
    for (const account of [...published]) if (!next.calendar.includes(account)) emitEmpty(account)
    if (!next.calendar.length && !next.mail.length) {
      quiet()
      return
    }
    if (timer === null) timer = setInterval(poll, deps.pollMs ?? POLL_MS)
    const fresh =
      timer !== null &&
      (was === NO_INTEREST ||
        next.calendar.some((a) => !was.calendar.includes(a)) ||
        next.mail.some(
          (m) => !was.mail.some((old) => old.account === m.account && old.query === m.query),
        ))
    if (fresh) poll()
  })
  return async () => {
    if (stopped) return
    stopped = true
    for (const account of new Set([...interest.calendar, ...interest.mail.map((m) => m.account)]))
      accountGeneration.set(account, (accountGeneration.get(account) ?? 0) + 1)
    for (const account of [...published]) emitEmpty(account)
    unhear()
    if (timer !== null) clearInterval(timer)
    timer = null
    await Promise.all([...pending])
  }
}
