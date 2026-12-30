import { format } from 'date-fns'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { EventCalendar } from '@/components/ui/event-calendar/event-calendar'
import { EventCalendarContent } from '@/components/ui/event-calendar/event-calendar-content'
import {
  EventCalendarNav,
  EventCalendarToolbar,
} from '@/components/ui/event-calendar/event-calendar-nav'
import type {
  EventCalendarOccurrence,
  EventCalendarProposedUpdate,
  EventCalendarSlotInfo,
} from '@/components/ui/event-calendar/event-calendar-types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { CalendarDaysIcon, PlusIcon } from 'lucide-react'
import {
  localDate,
  type CalendarEvent,
  type CalendarResource,
  type CalendarReminder,
  type ProviderOperation,
  type ProviderRequest,
  type ProviderService,
} from '@holi/shared'
import { toast, useHasCapability } from '@/plugin-api'
import {
  contactSuggestions,
  createTask as createTaskFromEvent,
  execute,
  type ServiceProps,
  ProviderExecutionError,
} from './service-cap'
import { RecoveryNotice } from './recovery-notice'
import { useForegroundRefresh } from './foreground-refresh'

interface EventData {
  resource: CalendarEvent
  writable: boolean
}

type ViewEvent = EventCalendarOccurrence<EventData>

type Draft = {
  calendarId: string
  eventId?: string
  recurrenceId?: string
  revision?: string
  timeZone?: string
  status?: CalendarEvent['status']
  title: string
  start: Date
  end: Date
  allDay: boolean
  attendees: CalendarEvent['attendees']
  reminders: CalendarReminder[]
  invitation?: CalendarEvent['invitation']
}

const dateValue = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00`)
const eventTimes = (event: CalendarEvent) =>
  event.time.kind === 'all-day'
    ? { start: dateValue(event.time.startDate), end: dateValue(event.time.endDate), allDay: true }
    : { start: new Date(event.time.start), end: new Date(event.time.end), allDay: false }

const run = <O extends ProviderOperation<'calendar'>>(
  remote: string,
  service: ProviderService<'calendar'>,
  operation: O,
  request: ProviderRequest<'calendar', O>,
) => execute(remote, service, operation, request)

type CalendarViewProps = ServiceProps<'calendar'> & { onDirtyChange?: (dirty: boolean) => void }

export function CalendarView({
  remote,
  service,
  visible = true,
  contacts,
  source,
  onDirtyChange,
}: CalendarViewProps): React.JSX.Element {
  const canCreateTask = useHasCapability('tasks.create')
  const [loadedCalendars, setCalendars] = useState<CalendarResource[] | null>(null)
  const calendars = useMemo(() => loadedCalendars ?? [], [loadedCalendars])
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [initialLoadComplete, setInitialLoadComplete] = useState(false)
  const [providerError, setProviderError] = useState<
    import('@holi/shared').ProviderOperationError | null
  >(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [writeError, setWriteError] = useState<{
    error: import('@holi/shared').ProviderOperationError
    target: string
  } | null>(null)
  const [contactsError, setContactsError] = useState<
    import('@holi/shared').ProviderOperationError | null
  >(null)
  const [date, setDate] = useState(() =>
    source?.kind === 'calendar-event'
      ? source.allDay
        ? dateValue(source.start)
        : new Date(source.start)
      : new Date(),
  )
  const [range, setRange] = useState<{ from: Date; to: Date } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saving, setSaving] = useState(false)
  const [reminderMethod, setReminderMethod] = useState<CalendarReminder['method']>('device')
  const [attendeeQuery, setAttendeeQuery] = useState('')
  const [suggestions, setSuggestions] = useState<import('@holi/shared').ResourceContactAddress[]>(
    [],
  )
  const openedSource = useRef<string | null>(null)
  const draftService = useRef(service)
  const loadGeneration = useRef(0)
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => {
    onDirtyChange?.(draft !== null)
  }, [draft, onDirtyChange])
  const can = (operation: 'createEvent' | 'updateEvent' | 'deleteEvent') =>
    service.operations.includes(operation)
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const generation = ++loadGeneration.current
      try {
        setProviderError(null)
        setLoadError(null)
        const available = await run(remote, service, 'calendars', {})
        if (signal?.aborted || generation !== loadGeneration.current) return
        const from = range?.from ?? new Date(date.getFullYear(), date.getMonth() - 1, 1)
        const to = range?.to ?? new Date(date.getFullYear(), date.getMonth() + 2, 1)
        let reads = 0
        const readCalendar = async (calendar: CalendarResource) => {
          const items: CalendarEvent[] = []
          const seen = new Set<string>()
          const occurrences = new Set<string>()
          let cursor: string | undefined
          do {
            if (signal?.aborted || generation !== loadGeneration.current) return []
            if (signal && ++reads > 12)
              throw new Error('This range is too large to refresh automatically.')
            const page = await run(remote, service, 'events', {
              calendarId: calendar.id,
              from: from.toISOString(),
              to: to.toISOString(),
              cursor,
            })
            if (service.provider === 'proton') {
              for (const event of page.items) {
                const key = JSON.stringify([event.id, event.recurrenceId])
                if (occurrences.has(key))
                  throw new Error('The Proton calendar changed while refreshing.')
                occurrences.add(key)
              }
            }
            items.push(...page.items)
            if (!page.nextCursor) break
            if (seen.has(page.nextCursor))
              throw new Error('The calendar returned an incomplete range.')
            cursor = page.nextCursor
            seen.add(cursor)
          } while (cursor)
          return items
        }
        const pages: CalendarEvent[][] = []
        if (service.provider === 'proton') {
          for (const calendar of available) {
            if (signal?.aborted || generation !== loadGeneration.current) return
            pages.push(await readCalendar(calendar))
          }
        } else pages.push(...(await Promise.all(available.map(readCalendar))))
        if (signal?.aborted || generation !== loadGeneration.current) return
        setCalendars(available)
        setEvents(pages.flat())
      } catch (error) {
        if (generation === loadGeneration.current) {
          if (signal?.aborted)
            return error instanceof ProviderExecutionError ? error.error.retryAfterMs : undefined
          if (error instanceof ProviderExecutionError) {
            setProviderError(error.error)
            return error.error.retryAfterMs ?? null
          }
          setLoadError(error instanceof Error ? error.message : 'Could not load calendar events.')
          return null
        }
      }
    },
    [remote, service, date, range],
  )
  const recordRefresh = useForegroundRefresh(
    service.provider === 'proton' && visible && service.operations.includes('events'),
    load,
    initialLoadComplete,
  )
  useEffect(() => {
    const next = loadGeneration.current + 1
    void load().then((retry) => {
      if (next !== loadGeneration.current) return
      recordRefresh(retry)
      setInitialLoadComplete(true)
    })
    return () => {
      loadGeneration.current += 1
    }
  }, [load, recordRefresh])
  const items = useMemo(
    () =>
      events.map((event) => {
        const calendar = calendars.find((entry) => entry.id === event.calendarId)
        const times = eventTimes(event)
        return {
          id: `${event.calendarId}:${event.id}:${event.recurrenceId ?? ''}`,
          title: event.title,
          start: times.start,
          end: times.end,
          allDay: times.allDay,
          readOnly:
            !calendar?.writable ||
            event.writable === false ||
            !service.operations.includes('updateEvent'),
          color: 'var(--primary)',
          data: {
            resource: event,
            writable: calendar?.writable === true && event.writable !== false,
          },
        }
      }),
    [events, calendars, service],
  )
  useEffect(() => {
    if (
      !source ||
      source.kind !== 'calendar-event' ||
      source.provider !== service.provider ||
      source.account !== service.account
    )
      return
    const key = `${source.provider}:${source.account}:${source.id}:${source.calendarId}:${source.recurrenceId ?? ''}`
    if (openedSource.current === key) return
    const event = events.find(
      (item) =>
        item.id === source.id &&
        item.calendarId === source.calendarId &&
        (!source.recurrenceId || item.recurrenceId === source.recurrenceId),
    )
    if (!event) return
    openedSource.current = key
    const times = eventTimes(event)
    draftService.current = service
    setDraft({
      calendarId: event.calendarId,
      eventId: event.id,
      ...(event.recurrenceId ? { recurrenceId: event.recurrenceId } : {}),
      timeZone: event.time.kind === 'timed' ? event.time.timeZone : undefined,
      status: event.status,
      ...(event.revision ? { revision: event.revision } : {}),
      title: event.title,
      ...times,
      attendees: event.attendees,
      reminders: event.reminders ?? [],
      invitation: event.invitation,
    })
  }, [source, events, service])
  const openNew = (start = new Date(Math.floor(Date.now() / 60_000) * 60_000)) => {
    const writableCalendars = calendars.filter((entry) => entry.writable)
    const calendar = writableCalendars[0]
    if (!calendar || !can('createEvent')) return
    draftService.current = service
    setDraft({
      calendarId: calendar.id,
      title: '',
      start,
      end: new Date(start.getTime() + 30 * 60_000),
      allDay: false,
      attendees: [],
      reminders: [],
    })
  }
  const openEvent = (item: ViewEvent) => {
    const event = item.event.data?.resource
    if (!event) return
    const times = eventTimes(event)
    draftService.current = service
    setDraft({
      calendarId: event.calendarId,
      eventId: event.id,
      ...(event.recurrenceId ? { recurrenceId: event.recurrenceId } : {}),
      timeZone: event.time.kind === 'timed' ? event.time.timeZone : undefined,
      status: event.status,
      ...(event.revision ? { revision: event.revision } : {}),
      title: event.title,
      ...times,
      attendees: event.attendees,
      reminders: event.reminders ?? [],
      invitation: event.invitation,
    })
  }
  const selectedCalendar = calendars.find((item) => item.id === draft?.calendarId)
  const selectedEvent = draft?.eventId
    ? events.find((event) => event.id === draft.eventId && event.calendarId === draft.calendarId)
    : undefined
  const writable = selectedCalendar?.writable === true && selectedEvent?.writable !== false
  const editable = writable && (draft?.eventId ? can('updateEvent') : can('createEvent'))
  const canEditGuests =
    editable &&
    selectedCalendar?.guestChanges !== 'none' &&
    !(draft?.eventId && selectedCalendar?.guestChanges === 'create')
  const writeTarget = draft
    ? `${draft.calendarId}:${draft.eventId ?? 'new'}:${draft.recurrenceId ?? ''}`
    : ''
  const save = async () => {
    if (!draft || !editable || saving || writeError?.target === writeTarget) return
    const calendar = calendars.find((entry) => entry.id === draft.calendarId)
    if (!calendar?.writable || !draft.title.trim() || draft.end <= draft.start) return
    const event = {
      title: draft.title.trim(),
      status: draft.status ?? ('confirmed' as const),
      attendees: draft.attendees,
      ...(selectedCalendar?.supportsReminders ? { reminders: draft.reminders } : {}),
      time: draft.allDay
        ? {
            kind: 'all-day' as const,
            startDate: localDate(draft.start),
            endDate: localDate(draft.end),
          }
        : {
            kind: 'timed' as const,
            start: draft.start.toISOString(),
            end: draft.end.toISOString(),
            timeZone: draft.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
    }
    setSaving(true)
    try {
      if (draft.eventId && can('updateEvent'))
        await run(remote, draftService.current, 'updateEvent', {
          calendarId: draft.calendarId,
          eventId: draft.eventId,
          recurrenceId: draft.recurrenceId,
          expectedRevision: draft.revision,
          event,
        })
      else if (!draft.eventId && can('createEvent'))
        await run(remote, draftService.current, 'createEvent', {
          calendarId: draft.calendarId,
          event,
        })
      else return
      setDraft(null)
      await load()
    } catch (error) {
      if (error instanceof ProviderExecutionError) {
        if (error.error.code === 'uncertain' || error.error.code === 'submitted')
          setWriteError({ error: error.error, target: writeTarget })
        else setWriteError(null)
      }
      toast.error(error instanceof Error ? error.message : 'Could not save event.')
    } finally {
      setSaving(false)
    }
  }
  const remove = async () => {
    if (
      !draft?.eventId ||
      !writable ||
      !can('deleteEvent') ||
      saving ||
      writeError?.target === writeTarget
    )
      return
    setSaving(true)
    try {
      await run(remote, draftService.current, 'deleteEvent', {
        calendarId: draft.calendarId,
        eventId: draft.eventId,
        recurrenceId: draft.recurrenceId,
        expectedRevision: draft.revision,
      })
      setDraft(null)
      await load()
    } catch (error) {
      if (error instanceof ProviderExecutionError) {
        if (error.error.code === 'uncertain' || error.error.code === 'submitted')
          setWriteError({ error: error.error, target: writeTarget })
        else setWriteError(null)
      }
      toast.error(error instanceof Error ? error.message : 'Could not delete event.')
    } finally {
      setSaving(false)
    }
  }
  const respond = async (response: 'accept' | 'tentative' | 'decline') => {
    if (
      !draft?.eventId ||
      !draft.invitation ||
      !selectedCalendar?.writable ||
      !service.operations.includes('respondEvent') ||
      saving ||
      writeError?.target === writeTarget
    )
      return
    setSaving(true)
    try {
      await run(remote, draftService.current, 'respondEvent', {
        calendarId: draft.calendarId,
        eventId: draft.eventId,
        recurrenceId: draft.recurrenceId,
        expectedRevision: draft.revision,
        response,
      })
      setDraft(null)
      await load()
    } catch (error) {
      if (
        error instanceof ProviderExecutionError &&
        ['uncertain', 'submitted'].includes(error.error.code)
      )
        setWriteError({ error: error.error, target: writeTarget })
      toast.error(error instanceof Error ? error.message : 'Could not respond to invitation.')
    } finally {
      setSaving(false)
    }
  }
  const createTask = async () => {
    if (!draft?.eventId || !canCreateTask) return
    try {
      await createTaskFromEvent(remote, draft.title, {
        provider: draftService.current.provider,
        account: draftService.current.account,
        vault: remote,
        recurrenceId: draft.recurrenceId,
        kind: 'calendar-event',
        id: draft.eventId,
        calendarId: draft.calendarId,
        start: draft.allDay ? localDate(draft.start) : draft.start.toISOString(),
        allDay: draft.allDay,
      })
      setDraft(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not make a task.')
    }
  }
  const onDrop = (update: EventCalendarProposedUpdate<EventData>) => {
    const event = update.event.data?.resource
    const target = event ? `${event.calendarId}:${event.id}:${event.recurrenceId ?? ''}` : ''
    if (
      !event ||
      !update.event.data?.writable ||
      !can('updateEvent') ||
      writeError?.target === target
    )
      return false
    const moved = {
      title: event.title,
      attendees: event.attendees,
      reminders: event.reminders ?? [],
      time: update.allDay
        ? {
            kind: 'all-day' as const,
            startDate: localDate(update.start),
            endDate: localDate(update.end),
          }
        : {
            kind: 'timed' as const,
            start: update.start.toISOString(),
            end: update.end.toISOString(),
            timeZone:
              event.time.kind === 'timed'
                ? event.time.timeZone
                : Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
    }
    void run(remote, service, 'updateEvent', {
      calendarId: event.calendarId,
      eventId: event.id,
      recurrenceId: event.recurrenceId,
      expectedRevision: event.revision,
      event: moved,
    })
      .then(() => load())
      .catch((error: unknown) => {
        if (
          error instanceof ProviderExecutionError &&
          ['uncertain', 'submitted'].includes(error.error.code)
        ) {
          setWriteError({
            error: error.error,
            target: `${event.calendarId}:${event.id}:${event.recurrenceId ?? ''}`,
          })
          return
        }
        toast.error(error instanceof Error ? error.message : 'Could not move event.')
      })
    return true
  }
  const writableCalendars = calendars.filter((calendar) => calendar.writable && can('createEvent'))
  const firstWritable = writableCalendars.length > 0
  const editing = draft !== null
  useEffect(() => {
    setSuggestions([])
    setContactsError(null)
    if (!editing) setAttendeeQuery('')
    if (!editing || !canEditGuests || !contacts || !attendeeQuery.trim()) return
    const controller = new AbortController()
    void contactSuggestions(remote, contacts, attendeeQuery, controller.signal)
      .then((values) => {
        if (!controller.signal.aborted) {
          setSuggestions(values)
          setContactsError(null)
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setSuggestions([])
        setContactsError(
          error instanceof ProviderExecutionError
            ? error.error
            : { code: 'unavailable', message: 'Contacts could not be searched.' },
        )
      })
    return () => controller.abort()
  }, [contacts, remote, attendeeQuery, editing, canEditGuests])
  const addAttendee = (address: string, name?: string) => {
    if (!draft || draft.attendees.some((attendee) => attendee.address === address)) return
    setDraft({ ...draft, attendees: [...draft.attendees, { address, ...(name ? { name } : {}) }] })
    setAttendeeQuery('')
  }
  return (
    <div className="flex h-full min-w-0 flex-col">
      {providerError && calendars.length > 0 && (
        <>
          <RecoveryNotice error={providerError} operation="calendar" retry={() => void load()} />
          {events.length > 0 && (
            <p className="type-caption px-3 py-1 text-muted-foreground">
              Previously loaded events are shown; they may be stale.
            </p>
          )}
        </>
      )}
      {loadError && (
        <>
          <p role="alert" className="border-b px-3 py-2 text-destructive">
            {loadError}
          </p>
          {events.length > 0 && (
            <p className="type-caption px-3 py-1 text-muted-foreground">
              Previously loaded events are shown; they may be stale.
            </p>
          )}
        </>
      )}
      {calendars.length === 0 ? (
        <Empty className="h-full">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarDaysIcon />
            </EmptyMedia>
            {providerError ? (
              <RecoveryNotice
                error={providerError}
                operation="calendar"
                retry={() => void load()}
              />
            ) : loadedCalendars && !loadError ? (
              <EmptyTitle>No calendars available</EmptyTitle>
            ) : null}
          </EmptyHeader>
        </Empty>
      ) : (
        <EventCalendar
          visible={visible}
          events={items}
          date={date}
          onDateChange={setDate}
          defaultView="week"
          views={['day', 'week', 'month', 'agenda']}
          weekStartsOn={1}
          loading={false}
          onEventClick={(event) => openEvent(event)}
          onSlotClick={
            firstWritable ? (slot: EventCalendarSlotInfo) => openNew(slot.date) : undefined
          }
          onEventUpdate={can('updateEvent') ? onDrop : undefined}
          onRangeChange={(info) =>
            setRange((current) =>
              current?.from.getTime() === info.range.start.getTime() &&
              current.to.getTime() === info.range.end.getTime()
                ? current
                : { from: info.range.start, to: info.range.end },
            )
          }
          className="min-w-0 flex-1"
        >
          <div className="flex min-h-14 flex-wrap items-center gap-2">
            <EventCalendarNav className="min-w-0 flex-1" />
            <EventCalendarToolbar>
              {firstWritable && (
                <Button onClick={() => openNew()}>
                  <PlusIcon aria-hidden="true" />
                  New event
                </Button>
              )}
            </EventCalendarToolbar>
          </div>
          <EventCalendarContent />
        </EventCalendar>
      )}
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setDraft(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {draft?.eventId ? (editable ? 'Edit event' : 'Event') : 'New event'}
            </DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="grid gap-3">
              {!draft.eventId && writableCalendars.length > 1 && (
                <div className="grid gap-1">
                  <Label htmlFor="calendar-event-calendar">Calendar</Label>
                  <Select
                    value={draft.calendarId}
                    onValueChange={(calendarId) => setDraft({ ...draft, calendarId })}
                    disabled={saving}
                  >
                    <SelectTrigger id="calendar-event-calendar" aria-label="Calendar">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {writableCalendars.map((calendar) => (
                        <SelectItem key={calendar.id} value={calendar.id}>
                          {calendar.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <Label htmlFor="calendar-event-title">Title</Label>
              <Input
                disabled={!editable || saving}
                id="calendar-event-title"
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
              <Label htmlFor="calendar-event-start">Start</Label>
              <Input
                disabled={!editable || saving}
                id="calendar-event-start"
                type="datetime-local"
                value={format(draft.start, "yyyy-MM-dd'T'HH:mm")}
                onChange={(event) => {
                  if (event.target.value)
                    setDraft({ ...draft, start: new Date(event.target.value) })
                }}
              />
              <Label htmlFor="calendar-event-end">End</Label>
              <Input
                disabled={!editable || saving}
                id="calendar-event-end"
                type="datetime-local"
                value={format(draft.end, "yyyy-MM-dd'T'HH:mm")}
                onChange={(event) => {
                  if (event.target.value) setDraft({ ...draft, end: new Date(event.target.value) })
                }}
              />
              <div className="flex items-center gap-2">
                <Checkbox
                  disabled={!editable || saving}
                  id="calendar-event-all-day"
                  checked={draft.allDay}
                  onCheckedChange={(checked) =>
                    setDraft({
                      ...draft,
                      allDay: checked === true,
                      end:
                        checked && localDate(draft.start) === localDate(draft.end)
                          ? new Date(
                              draft.end.getFullYear(),
                              draft.end.getMonth(),
                              draft.end.getDate() + 1,
                            )
                          : draft.end,
                    })
                  }
                />
                <Label htmlFor="calendar-event-all-day">All day</Label>
              </div>
              {writeError?.target === writeTarget && (
                <RecoveryNotice error={writeError.error} operation="calendar write" />
              )}
              {contactsError && <RecoveryNotice error={contactsError} operation="contacts" />}
              {editable && (
                <>
                  {selectedCalendar?.supportsReminders && (
                    <div className="grid gap-2">
                      <Label htmlFor="calendar-event-reminder">Reminders</Label>
                      <div className="flex items-center gap-2">
                        <Select
                          value={reminderMethod}
                          onValueChange={(method) =>
                            setReminderMethod(method as CalendarReminder['method'])
                          }
                        >
                          <SelectTrigger aria-label="Reminder method">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="device">Device</SelectItem>
                            <SelectItem value="email">Email</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value=""
                          onValueChange={(minutesBefore) =>
                            setDraft({
                              ...draft,
                              reminders: [
                                ...draft.reminders,
                                {
                                  minutesBefore: Number(minutesBefore),
                                  method: reminderMethod,
                                },
                              ],
                            })
                          }
                        >
                          <SelectTrigger id="calendar-event-reminder" aria-label="Reminder time">
                            <SelectValue placeholder="Add reminder" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="5">5 minutes</SelectItem>
                            <SelectItem value="15">15 minutes</SelectItem>
                            <SelectItem value="30">30 minutes</SelectItem>
                            <SelectItem value="60">1 hour</SelectItem>
                            <SelectItem value="1440">1 day</SelectItem>
                          </SelectContent>
                        </Select>
                        {draft.reminders.map((reminder, index) => (
                          <div
                            key={`${reminder.minutesBefore}-${reminder.method}-${index}`}
                            className="flex items-center gap-1"
                          >
                            <span>
                              {reminder.minutesBefore} min · {reminder.method}
                            </span>
                            <Button
                              variant="quiet"
                              size="sm"
                              aria-label={`Remove ${reminder.minutesBefore} minute ${reminder.method} reminder`}
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  reminders: draft.reminders.filter(
                                    (_, itemIndex) => itemIndex !== index,
                                  ),
                                })
                              }
                            >
                              Remove
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
              {canEditGuests && (
                <>
                  <Label htmlFor="calendar-event-attendee">Guests</Label>
                  <Input
                    disabled={!editable || saving}
                    id="calendar-event-attendee"
                    value={attendeeQuery}
                    onChange={(event) => setAttendeeQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && attendeeQuery.includes('@')) {
                        event.preventDefault()
                        addAttendee(attendeeQuery.trim())
                      }
                    }}
                    placeholder="Name or email"
                  />
                  {contacts &&
                    suggestions.map((contact) => (
                      <Button
                        key={contact.address}
                        variant="quiet"
                        size="sm"
                        onClick={() => addAttendee(contact.address, contact.name)}
                      >
                        {contact.name ? contact.name + ' · ' + contact.address : contact.address}
                      </Button>
                    ))}
                </>
              )}
              {draft.attendees.map((attendee) => (
                <span key={attendee.address} className="type-caption">
                  {attendee.name ?? attendee.address}
                </span>
              ))}
            </div>
          )}
          <DialogFooter>
            {draft?.eventId &&
              draft.invitation &&
              selectedCalendar?.writable &&
              service.operations.includes('respondEvent') && (
                <>
                  <Button
                    variant="outline"
                    disabled={saving || writeError?.target === writeTarget}
                    onClick={() => void respond('accept')}
                  >
                    Accept
                  </Button>
                  <Button
                    variant="outline"
                    disabled={saving || writeError?.target === writeTarget}
                    onClick={() => void respond('tentative')}
                  >
                    Maybe
                  </Button>
                  <Button
                    variant="ghost-destructive"
                    disabled={saving || writeError?.target === writeTarget}
                    onClick={() => void respond('decline')}
                  >
                    Decline
                  </Button>
                </>
              )}
            {draft?.eventId && writable && can('deleteEvent') && (
              <Button
                variant="ghost-destructive"
                disabled={saving || writeError?.target === writeTarget}
                onClick={() => void remove()}
              >
                Delete
              </Button>
            )}
            {canCreateTask && draft?.eventId && (
              <Button
                variant="outline"
                disabled={saving || !draft?.title}
                onClick={() => void createTask()}
              >
                Create task
              </Button>
            )}
            {editable && (
              <Button
                disabled={
                  saving ||
                  writeError?.target === writeTarget ||
                  !draft?.title.trim() ||
                  draft.end <= draft.start ||
                  (draft.eventId ? !can('updateEvent') : !can('createEvent'))
                }
                onClick={() => void save()}
              >
                {canEditGuests && !draft?.eventId && draft?.attendees.length
                  ? 'Save and invite'
                  : 'Save'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
