import { randomUUID } from 'node:crypto'
import type { CalendarResource } from '@holi/shared'
import type {
  ProviderHandler,
  ProviderOperation,
  ProviderRegistration,
  ProviderRequest,
  ProviderValue,
} from '../../../main/plugin-api'
import { createCaldavClient, CaldavError } from './caldav-client'
import { changeIcs, createIcs, occurrences, readEvent } from './caldav-ical'
import { caldavSync, eventId, revision, type CaldavSnapshot } from './caldav-sync'

export type CaldavClient = ReturnType<typeof createCaldavClient>
type Scope = { vault: string; provider: string; account: string }
type Binding = { bindingId: string; resources: Record<string, string[]> }

export function caldavOperations(input: {
  scope: Scope
  binding: Binding
  client: CaldavClient
  ctx: Pick<
    import('../../../main/plugin-api').PluginCtx,
    'providerSyncRead' | 'refreshProviderSync'
  >
  current?: () => Promise<boolean>
  writable: boolean
}): ProviderRegistration<'calendar'>['operations'] {
  const collections = async (signal: AbortSignal) => {
    const discovered = await input.client.collections(signal)
    return discovered.filter((item) => {
      const selected = input.binding.resources.calendar
      return (
        !selected?.length || selected.includes(item.href) || selected.includes(eventId(item.href))
      )
    })
  }
  const snapshot = async (signal: AbortSignal) => {
    const state = (await input.ctx.refreshProviderSync(
      { kind: 'calendar', account: input.scope.account, bindingId: input.binding.bindingId },
      caldavSync({ client: input.client, selected: input.binding.resources.calendar ?? [] }),
      signal,
    )) as CaldavSnapshot | null
    if (!state) throw new CaldavError('unavailable')
    return state
  }
  const writable = async (calendarId: string, signal: AbortSignal) => {
    const found = (await collections(signal)).find((item) => eventId(item.href) === calendarId)
    if (!found) throw new CaldavError('not-found')
    if (!input.writable || !found.writable) throw new CaldavError('permission-denied')
    return found
  }
  const target = async (req: ProviderRequest<'calendar', 'deleteEvent'>, signal: AbortSignal) => {
    const found = await writable(req.calendarId, signal)
    const old = (await input.ctx.providerSyncRead('calendar', input.scope.account))?.value as
      CaldavSnapshot | undefined
    const item = Object.entries(old?.collections[found.href]?.events ?? {}).find(
      ([href]) => eventId(href) === req.eventId,
    )
    if (!item || !req.expectedRevision) throw new CaldavError('conflict')
    const [href, resource] = item
    if (
      revision(href, resource.etag) !== req.expectedRevision ||
      !/^"[^"\r\n]+"$/.test(resource.etag)
    )
      throw new CaldavError('conflict')
    if (/^(?:ORGANIZER|ATTENDEE)[:;]/im.test(resource.ics.replace(/\r?\n[ \t]/g, '')))
      throw new CaldavError('permission-denied')
    return { href, ...resource }
  }
  const operation =
    <K extends ProviderOperation<'calendar'>>(
      run: (
        request: ProviderRequest<'calendar', K>,
        signal: AbortSignal,
      ) => Promise<ProviderValue<'calendar', K>>,
    ): ProviderHandler<'calendar', K> =>
    async (request, signal) => {
      try {
        signal.throwIfAborted()
        if (input.current && !(await input.current())) throw new CaldavError('unavailable')
        return { ok: true as const, value: await run(request, signal) }
      } catch (error) {
        const failure = error instanceof CaldavError ? error : new CaldavError('unavailable')
        return { ok: false as const, error: { code: failure.code, message: failure.message } }
      }
    }
  return {
    calendars: operation(async (_request, signal) =>
      (await collections(signal)).map((item): CalendarResource => ({
        ...input.scope,
        id: eventId(item.href),
        name: item.name,
        writable: input.writable && item.writable,
      })),
    ),
    events: operation<'events'>(async ({ calendarId, from, to, limit = 250, cursor }, signal) => {
      const offset = Number(cursor ?? 0)
      if (!Number.isSafeInteger(offset) || offset < 0 || !(Date.parse(from) < Date.parse(to)))
        throw new CaldavError('invalid-input')
      const state = await snapshot(signal)
      const collection = Object.entries(state.collections).find(
        ([href]) => eventId(href) === calendarId,
      )?.[1]
      if (!collection) throw new CaldavError('not-found')
      const values = Object.entries(collection.events).flatMap(([href, resource]) =>
        occurrences(
          resource.ics,
          {
            ...input.scope,
            calendarId,
            id: eventId(href),
            revision: revision(href, resource.etag),
          },
          from,
          to,
        ),
      )
      const start = (e: (typeof values)[number]) =>
        e.time.kind === 'timed' ? e.time.start : e.time.startDate
      values.sort((a, b) => start(a).localeCompare(start(b)) || a.id.localeCompare(b.id))
      const end = offset + Math.max(1, Math.min(limit, 1000))
      return {
        items: values.slice(offset, end),
        nextCursor: end < values.length ? String(end) : null,
      }
    }),
    createEvent: operation<'createEvent'>(async ({ calendarId, event }, signal) => {
      const found = await writable(calendarId, signal)
      const uid = randomUUID()
      const href = `${found.href}${uid}.ics`
      const body = createIcs(uid, event)
      await input.client.put(href, body, null, signal)
      const saved = await input.client.get(href, signal)
      return readEvent(saved.ics, {
        ...input.scope,
        calendarId,
        id: eventId(href),
        revision: revision(href, saved.etag),
      })
    }),
    updateEvent: operation<'updateEvent'>(async (req, signal) => {
      const resource = await target(req, signal)
      const { href } = resource
      const body = changeIcs(resource.ics, req.recurrenceId, req.event)
      await input.client.put(href, body, resource.etag, signal)
      const saved = await input.client.get(href, signal)
      return readEvent(
        saved.ics,
        {
          ...input.scope,
          calendarId: req.calendarId,
          id: req.eventId,
          revision: revision(href, saved.etag),
        },
        req.recurrenceId,
      )
    }),
    deleteEvent: operation<'deleteEvent'>(async (req, signal) => {
      const resource = await target(req, signal)
      const { href } = resource
      if (req.recurrenceId) {
        await input.client.put(
          href,
          changeIcs(resource.ics, req.recurrenceId, null),
          resource.etag,
          signal,
        )
      } else await input.client.remove(href, resource.etag, signal)
    }),
  }
}
