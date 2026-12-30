import { randomUUID } from 'node:crypto'
import type { CalendarResource } from '@holi/shared'
import {
  ProviderSyncError,
  type ProviderHandler,
  type ProviderOperation,
  type ProviderRegistration,
  type ProviderRequest,
  type ProviderValue,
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
    'providerSyncRead' | 'refreshProviderSync' | 'providerSyncPending' | 'setProviderSyncPending'
  >
  revoke?: () => Promise<void>
  current?: () => Promise<boolean>
  writable: boolean
}): ProviderRegistration<'calendar'>['operations'] {
  let creating = false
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
        const failure =
          error instanceof CaldavError
            ? error
            : error instanceof ProviderSyncError
              ? new CaldavError(error.error.code, error.message, error.error.retryAfterMs)
              : new CaldavError('unavailable')
        if (failure.code === 'revoked') await input.revoke?.()
        return {
          ok: false as const,
          error: {
            code: failure.code,
            message: failure.message,
            ...('retryAfterMs' in failure && failure.retryAfterMs !== undefined
              ? { retryAfterMs: failure.retryAfterMs }
              : {}),
          },
        }
      }
    }
  return {
    calendars: operation(async (_request, signal) =>
      (await collections(signal)).map((item): CalendarResource => ({
        ...input.scope,
        id: eventId(item.href),
        name: item.name,
        writable: input.writable && item.writable,
        guestChanges: 'none' as const,
      })),
    ),
    events: operation<'events'>(async ({ calendarId, from, to, limit = 250, cursor }, signal) => {
      const [page, stamp] = cursor?.split(':') ?? ['0']
      const offset = Number(page)
      if (!Number.isSafeInteger(offset) || offset < 0 || !(Date.parse(from) < Date.parse(to)))
        throw new CaldavError('invalid-input')
      const state = await snapshot(signal)
      const collection = Object.entries(state.collections).find(
        ([href]) => eventId(href) === calendarId,
      )?.[1]
      if (!collection) throw new CaldavError('not-found')
      const version = eventId(
        JSON.stringify([
          calendarId,
          from,
          to,
          Object.entries(collection.events)
            .map(([href, data]) => [href, data.etag])
            .sort(),
        ]),
      )
      if (cursor && stamp !== version)
        throw new CaldavError('conflict', 'Calendar changed. Refresh and try again.')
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
        nextCursor: end < values.length ? end + ':' + version : null,
      }
    }),
    createEvent: operation<'createEvent'>(async ({ calendarId, event }, signal) => {
      const found = await writable(calendarId, signal)
      if (creating) throw new CaldavError('conflict', 'Another event is being saved.')
      creating = true
      try {
        const account = input.scope.account
        const pending = await input.ctx.providerSyncPending('calendar', account)
        const key = eventId(
          JSON.stringify([calendarId, event.title, event.time, event.recurrence, event.status]),
        )
        const existing = pending.find(
          (value): value is { key: string; uid: string } =>
            !!value &&
            typeof value === 'object' &&
            'key' in value &&
            value.key === key &&
            'uid' in value &&
            typeof value.uid === 'string' &&
            /^[a-f0-9-]{36}$/.test(value.uid),
        )
        const uid = existing?.uid ?? randomUUID()
        const href = found.href + uid + '.ics'
        const body = createIcs(uid, event)
        const base = { ...input.scope, calendarId, id: eventId(href) }
        const submitted = readEvent(body, base)
        const clear = () =>
          input.ctx.setProviderSyncPending(
            'calendar',
            account,
            pending.filter((item) => item !== existing),
          )
        if (existing) {
          const remote = await input.client.get(href, signal).catch((error) => {
            if (error instanceof CaldavError && error.code === 'not-found') return null
            throw error
          })
          if (remote) {
            const recovered = readEvent(remote.ics, {
              ...base,
              revision: revision(href, remote.etag),
            })
            await clear()
            return recovered
          }
        } else
          await input.ctx.setProviderSyncPending('calendar', account, [...pending, { key, uid }])
        await input.client.put(href, body, null, signal)
        await clear()
        return submitted
      } finally {
        creating = false
      }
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
