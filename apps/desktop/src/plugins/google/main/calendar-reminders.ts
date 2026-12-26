import { TZDate } from '@date-fns/tz'
import type { AppCtx, LiveVault } from '../../../main/plugin-api'
import type { CalendarOverrides, CalendarReminder, CalendarEvent } from './calendar'
import type { GoogleAccountsManager } from './accounts'
import type { GoogleData } from './data'
import type { GoogleSession } from './session'
import type { CalendarReminderReceipts } from './calendar-reminder-receipts'
import { OPEN_CALENDAR_EVENT } from '../shared/types'

const MINUTE = 60_000
const WINDOW = 40_320 * MINUTE
const CATCHUP = 5 * MINUTE
const POLL = 60_000

export interface CalendarReminderDeps {
  ctx: Pick<AppCtx, 'vaults' | 'notify' | 'navigate'>
  accounts: Pick<GoogleAccountsManager, 'list' | 'bindingFor' | 'onChange'>
  readSettings(root: string): Promise<{ calendars: CalendarOverrides }>
  dataForSession(session: GoogleSession): GoogleData
  receipts: CalendarReminderReceipts
  now?: () => Date
  setInterval?: typeof setInterval
  clearInterval?: typeof clearInterval
  log?: (message: string) => void
}

function reminderInstant(event: CalendarEvent, minutes: number): number | null {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 40_320) return null
  if (!event.allDay) {
    const zone = event.startTimeZone ?? event.calendarTimeZone
    const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(event.start)
    let start: number
    if (hasOffset) start = Date.parse(event.start)
    else if (zone) {
      const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/.exec(
        event.start,
      )
      if (!match) return null
      try {
        start = new TZDate(
          +match[1]!,
          +match[2]! - 1,
          +match[3]!,
          +match[4]!,
          +match[5]!,
          +match[6]!,
          +(match[7] ?? '0').padEnd(3, '0').slice(0, 3),
          zone,
        ).getTime()
      } catch {
        return null
      }
    } else return null
    return Number.isFinite(start) ? start - minutes * MINUTE : null
  }
  const zone = event.calendarTimeZone
  if (!zone || !/^\d{4}-\d{2}-\d{2}$/.test(event.start)) return null
  try {
    const [year, month, day] = event.start.split('-').map(Number)
    if (year === undefined || month === undefined || day === undefined) return null
    const midnight = new TZDate(year, month - 1, day, zone).getTime()
    return Number.isFinite(midnight) ? midnight - minutes * MINUTE : null
  } catch {
    return null
  }
}

function popupMinutes(event: CalendarEvent): number[] {
  const reminders =
    event.reminders?.useDefault === true
      ? (event.defaultReminders ?? [])
      : event.reminders?.useDefault === false
        ? (event.reminders.overrides ?? [])
        : []
  return [
    ...new Set(
      reminders
        .filter((r: CalendarReminder) => r.method === 'popup')
        .map((r) => r.minutes)
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 40_320),
    ),
  ]
}

export function startCalendarReminders(deps: CalendarReminderDeps): {
  refresh(): Promise<void>
  close(): Promise<void>
} {
  const now = deps.now ?? (() => new Date())
  const timerFactory = deps.setInterval ?? setInterval
  const clearTimer = deps.clearInterval ?? clearInterval
  const log =
    deps.log ?? ((message: string) => console.warn('[google calendar reminders] ' + message))
  let closed = false
  const closing = new AbortController()
  let timer: ReturnType<typeof setInterval> | null = null
  let pending: Promise<void> | null = null
  let rerun = false
  const unlisten = deps.accounts.onChange(() => {
    void refresh().catch((e) => log(String(e)))
  })

  function refresh(): Promise<void> {
    if (closed) return Promise.resolve()
    if (pending) {
      rerun = true
      return pending
    }
    pending = (async () => {
      do {
        rerun = false
        await poll()
      } while (rerun && !closed)
    })().finally(() => {
      pending = null
    })
    return pending
  }

  async function poll(): Promise<void> {
    const at = now().getTime()
    let vaults: LiveVault[]
    try {
      vaults = await deps.ctx.vaults()
    } catch (e) {
      log(String(e))
      return
    }
    for (const vault of vaults) {
      if (closed) return
      let settings: Awaited<ReturnType<typeof deps.readSettings>>
      try {
        settings = await deps.readSettings(vault.root)
      } catch (e) {
        log(String(e))
        continue
      }
      if (closed) continue
      for (const owned of deps.accounts.list(vault.remote)) {
        if (closed) return
        let binding
        try {
          binding = await deps.accounts.bindingFor(vault.remote, owned.sub)
        } catch (e) {
          log(String(e))
          continue
        }
        if (!binding || closed) continue
        const valid = async () => {
          if (closed || !binding.isCurrent()) return false
          try {
            const live = await deps.ctx.vaults()
            if (!live.some((item) => item.remote === vault.remote && item.root === vault.root))
              return false
            const currentSettings = await deps.readSettings(vault.root)
            if (JSON.stringify(currentSettings.calendars) !== JSON.stringify(settings.calendars))
              return false
            const freshBinding = await deps.accounts.bindingFor(vault.remote, owned.sub)
            return !closed && freshBinding?.revision === binding.revision && binding.isCurrent()
          } catch {
            return false
          }
        }
        try {
          const data = deps.dataForSession(binding.session)
          const events = await data.fetchAgenda(
            {
              timeMin: new Date(at - CATCHUP).toISOString(),
              timeMax: new Date(at + WINDOW + MINUTE).toISOString(),
            },
            settings.calendars,
            closing.signal,
          )
          if (!(await valid())) continue
          for (const event of events) {
            if (event.myResponse === 'declined') continue
            for (const offset of popupMinutes(event)) {
              const fireAt = reminderInstant(event, offset)
              if (fireAt === null || at < fireAt || at - fireAt > CATCHUP) continue
              if (!(await valid())) break
              const subject = binding.session.googleSubject
              if (!subject) continue
              const identity = JSON.stringify([
                subject,
                event.calendarId,
                event.id,
                event.start,
                offset,
              ])
              try {
                const occurrenceStart = reminderInstant(event, 0)
                if (occurrenceStart === null) continue
                if (
                  occurrenceStart + CATCHUP <= now().getTime() ||
                  !(await deps.receipts.claim(identity, occurrenceStart + CATCHUP, now().getTime()))
                )
                  continue
              } catch (e) {
                log(String(e))
                continue
              }
              const deliveryAt = now().getTime()
              if (deliveryAt < fireAt || deliveryAt - fireAt > CATCHUP) continue
              if (!(await valid())) continue
              const checkedAt = now().getTime()
              if (checkedAt < fireAt || checkedAt - fireAt > CATCHUP) continue
              deps.ctx.notify({
                title: event.title || 'Calendar reminder',
                body: event.calendarName,
                onClick: () => {
                  void openEvent(vault.remote, owned.sub, binding.revision, event, valid)
                },
              })
            }
          }
        } catch (e) {
          if (!closed) log(`${vault.remote}: ${String(e)}`)
        }
      }
    }
  }

  async function openEvent(
    remote: string,
    accountSub: string,
    bindingRevision: string,
    event: CalendarEvent,
    valid: () => Promise<boolean>,
  ) {
    if (!(await valid()) || closed) return
    const allDay = event.allDay
    const occurrenceStart = reminderInstant(event, 0)
    if (occurrenceStart === null) return
    const start = allDay ? event.start : new Date(occurrenceStart).toISOString()
    deps.ctx.navigate(remote, OPEN_CALENDAR_EVENT, {
      expectedAccountSub: accountSub,
      expectedBindingRevision: bindingRevision,
      calendarId: event.calendarId,
      eventId: event.id,
      start,
      allDay,
    })
  }

  timer = timerFactory(() => {
    void refresh().catch((e) => log(String(e)))
  }, POLL)
  void refresh().catch((e) => log(String(e)))
  return {
    refresh,
    async close() {
      if (closed) return
      closed = true
      closing.abort(new Error('Calendar reminders stopped'))
      unlisten()
      if (timer !== null) clearTimer(timer)
      timer = null
      await pending
    },
  }
}
