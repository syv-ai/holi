/**
 * Google Calendar as ReUI's `event-calendar-3` block: a rail with the
 * calendars, a mini month and the selected day, beside ReUI's event calendar
 * in day, week, month and agenda views, and a card that reads, creates and
 * edits an event.
 *
 * **Account-wide, not vault content**, as the Agenda is: the same events
 * whichever vault is open, fetched for the visible range on open, on paging
 * and on refresh, never polled. The renderer paints a move first and Google's
 * answer corrects it.
 *
 * What it may change is what the agent may: the person's own events on the
 * primary calendar with nobody invited, since any other change emails people.
 * Everything else reads, and opens in Google Calendar.
 *
 * It owns its layout (`h-full`), so whatever mounts it gives it a sized box.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import {
  EventCalendar,
  type EventCalendarRenderEventProps,
} from '@/components/ui/event-calendar/event-calendar'
import { EventCalendarContent } from '@/components/ui/event-calendar/event-calendar-content'
import {
  EVENT_CALENDAR_FADE_TRUNCATE,
  EventCalendarEvent,
} from '@/components/ui/event-calendar/event-calendar-event'
import {
  EventCalendarNav,
  EventCalendarToolbar,
} from '@/components/ui/event-calendar/event-calendar-nav'
import type {
  EventCalendarOccurrence,
  EventCalendarProposedUpdate,
  EventCalendarSelection,
  EventCalendarSlotDraft,
  EventCalendarSlotInfo,
} from '@/components/ui/event-calendar/event-calendar-types'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { ScrollArea } from '@/components/ui/scroll-area'
import { IconButton } from '@/composites/icon-button'
import { toast } from 'sonner'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  cn,
  openDocumentAtom,
  openSettingsSectionAtom,
  useHasCapability,
  openExternal,
  SidebarPortal,
  useSidebarHosted,
} from '@/plugin-api'
import { localDate } from '@holi/shared'
import { addMinutes, roundToNearestMinutes, setHours, startOfDay, subDays } from 'date-fns'
import {
  CalendarDaysIcon,
  MapPinIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  UsersIcon,
} from 'lucide-react'
import { googleAccountRevisionAtom, useGoogleAccount } from '../account'
import {
  FALLBACK_COLOR,
  midnightAfter,
  toCalendarItem,
  useGoogleCalendar,
  type GoogleEventData,
} from '../calendar-data'
import { messageOf } from '../google-errors'
import type { MailAddress } from '../mail-types'
import { consumeNewEventRequestAtom, newEventRequestAtom } from '../new-event-request'
import { TASKS_CREATE, tasksCreateCap } from '../tasks-cap'
import { CalendarRail, CalendarRailHeader } from './calendar-rail'
import { CalendarsMenu } from './calendars-menu'
import { WEEK_STARTS_ON, chipTimeOf, hhmm, timeOf } from './calendar-format'

import { CLOCK_FORMATS, ISO_WEEK_LOCALE, useTimeFormat, useWeekNumbers } from './calendar-settings'
import {
  EventCard,
  type EventCardAnchor,
  type EventDraft,
  type EventCardState,
  type MeetingFormDraft,
} from './event-card'
import { useWheelSwipe } from './use-wheel-swipe'

type Occurrence = EventCalendarOccurrence<GoogleEventData>

/** Swipe paging, which needs the calendar's context: nothing to draw. */
function WheelSwipe(): null {
  useWheelSwipe()
  return null
}

/** Quick-add ("New event") lands on a working hour. Slot clicks bring their
 *  own real time and never go through here. */
const QUICK_ADD_HOUR = 9
const quickAddStart = (day: Date) => setHours(startOfDay(day), QUICK_ADD_HOUR)
/** An event asked for from elsewhere (Mail's New event with) is for now:
 *  the next half-hour. */
const nextHalfHour = (now: Date) =>
  roundToNearestMinutes(now, { nearestTo: 30, roundingMethod: 'ceil' })

/** Why an event cannot be moved, in the words its card uses. */
const lockedReason = (title: string, data: GoogleEventData | undefined): string =>
  (data?.attendeeCount ?? 0) > 0
    ? `"${title}" has guests: move it in Google Calendar, which emails them.`
    : `"${title}" is not on your calendar: move it in Google Calendar.`

const toDate = (day: string, time: string) => new Date(`${day}T${time}:00`)

/** Hydrate the edit buffer from a clicked occurrence. */
function draftFromOccurrence(occurrence: Occurrence): EventDraft {
  const event = occurrence.event
  const { start, end } = occurrence
  const allDay = occurrence.allDay
  const lastDay = allDay ? subDays(end, 1) : end
  return {
    key: event.id,
    googleId: event.data?.googleId,
    calendarId: event.resourceId,
    title: event.title,
    location: event.data?.location ?? '',
    description: event.data?.description ?? '',
    date: localDate(start),
    dateEnd: localDate(lastDay < start ? start : lastDay),
    start: hhmm(start),
    end: hhmm(end),
    allDay,
    calendarName: event.data?.calendarName ?? '',
    color: event.color ?? FALLBACK_COLOR,
    data: event.data,
  }
}

export function CalendarView({ visible = true }: { visible?: boolean }): React.JSX.Element {
  /** The shell's sidebar holds the rail, its header the calendars picker. */
  const hosted = useSidebarHosted()
  const remote = useAtomValue(activeRemoteAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const {
    account,
    currentSub,
    loading: accountLoading,
    readError: accountReadError,
    refresh: refreshAccount,
  } = useGoogleAccount()
  const accountIdentity = account ? `${account.email}:${currentSub ?? ''}` : null
  const accountReady =
    account != null && currentSub !== null && !accountLoading && !accountReadError
  const calendar = useGoogleCalendar(remote, currentSub, accountReady)
  const currentContext = JSON.stringify([remote, accountIdentity])
  useEffect(() => {
    if (contextIdentity.current !== currentContext) {
      contextIdentity.current = currentContext
      cardIdentity.current += 1
      pending.current = false
      setSaving(false)
      setCard(null)
      cardMeetingDraft.current = { guests: [], meet: false }
      setCardAnchor(null)
    }
    return () => {
      cardIdentity.current += 1
    }
  }, [currentContext])
  const openSettings = useSetAtom(openSettingsSectionAtom)
  const openConnections = useCallback(() => {
    refreshAccount()
    openSettings('connections')
  }, [refreshAccount, openSettings])
  const openNote = useSetAtom(openDocumentAtom)
  const canCreateTask = useHasCapability(TASKS_CREATE) && remote !== null
  const clock = useTimeFormat()
  const weekNumbers = useWeekNumbers()
  const i18n = useMemo(() => ({ formats: CLOCK_FORMATS[clock] }), [clock])

  const [card, setCard] = useState<EventCardState | null>(null)
  const cardDraft = useRef<EventDraft | null>(null)
  const cardMeetingDraft = useRef<MeetingFormDraft>({ guests: [], meet: false })
  const [cardAnchor, setCardAnchor] = useState<EventCardAnchor | null>(null)
  // The calendar's selection: its selected events are its own; its slot is
  // the one a create card is open for, so that slot stays marked on the grid
  // while the card is open, however the card was opened.
  const [selectedEvents, setSelectedEvents] = useState<string[]>([])
  const selection = useMemo<EventCalendarSelection>(() => {
    const draft = card?.mode === 'create' ? card.draft : null
    const slot =
      draft === null
        ? null
        : draft.allDay
          ? { start: toDate(draft.date, '00:00'), end: midnightAfter(draft.dateEnd), allDay: true }
          : {
              start: toDate(draft.date, draft.start),
              end: toDate(draft.dateEnd, draft.end),
              allDay: false,
            }
    return { eventKeys: selectedEvents, slot }
  }, [card, selectedEvents])
  const [saving, setSaving] = useState(false)
  const cardIdentity = useRef(0)
  const pending = useRef(false)
  const contextIdentity = useRef(currentContext)
  // Keep the open card during a refresh of this account. Its attachment
  // actions wait for a confirmed connection; a change of identity drops the card.
  const attachmentContext =
    remote && currentSub && account && contextIdentity.current === currentContext
      ? { remote, sub: currentSub, openConnections }
      : null
  const newEventTrigger = useRef<HTMLButtonElement>(null)
  const requestCardIdentity = useRef<number | null>(null)
  const recoveredCardIdentity = useRef<number | null>(null)
  const pausedRequestId = useRef<number | null>(null)
  const [requestResume, setRequestResume] = useState(0)
  // The visible date, shared by the rail's mini calendar and the grid. One
  // source of truth: the mini calendar and grid nav both write it, both read it.
  const [date, setDate] = useState<Date>(() => new Date())
  const [railCollapsed, setRailCollapsed] = useState(false)

  const absentSince = useRef<number | null>(null)
  useEffect(() => {
    const isAway = () => !visible || !document.hasFocus() || document.visibilityState === 'hidden'
    const updateAbsence = () => {
      const now = new Date()
      if (isAway()) {
        absentSince.current ??= now.getTime()
        return
      }
      if (absentSince.current !== null && now.getTime() - absentSince.current >= 30_000)
        setDate(now)
      absentSince.current = null
    }
    updateAbsence()
    window.addEventListener('blur', updateAbsence)
    window.addEventListener('focus', updateAbsence)
    document.addEventListener('visibilitychange', updateAbsence)
    return () => {
      window.removeEventListener('blur', updateAbsence)
      window.removeEventListener('focus', updateAbsence)
      document.removeEventListener('visibilitychange', updateAbsence)
    }
  }, [visible])

  // The primary calendar is the account's address: the one Holi writes to.
  const ownCalendarId = account?.email ?? null
  const ownCalendar = calendar.calendars.find((c) => c.id === ownCalendarId)

  // The places on the events already loaded: the location field offers them
  // after the ones this account remembers, at no extra request.
  const seenLocations = useMemo(
    () => calendar.events.flatMap((event) => (event.location ? [event.location] : [])),
    [calendar.events],
  )

  const items = useMemo(() => {
    const colors = new Map(calendar.calendars.map((c) => [c.id, c.color]))
    return calendar.events.map((event) =>
      toCalendarItem(event, ownCalendarId, colors.get(event.calendarId), calendar.sourceGeneration),
    )
  }, [calendar.events, calendar.calendars, ownCalendarId, calendar.sourceGeneration])

  // Latest-value ref so the stable callbacks below read fresh writes without
  // re-subscribing the calendar on every load.
  const calendarRef = useRef(calendar)
  calendarRef.current = calendar
  const rowAuthority = useRef<number | null>(null)
  rowAuthority.current = accountReady ? calendar.sourceGeneration : null

  /** Live drag feedback (invalid cursor). */
  const canDropEvent = useCallback(
    (update: EventCalendarProposedUpdate<GoogleEventData>) =>
      !pending.current &&
      update.event.data?.sourceGeneration === rowAuthority.current &&
      update.event.data.editable === true,
    [],
  )

  /** A drag or resize: painted at once, then sent; a refusal puts it back. */
  const handleEventUpdate = useCallback((update: EventCalendarProposedUpdate<GoogleEventData>) => {
    if (pending.current) return false
    const data = update.event.data
    if (data?.sourceGeneration !== rowAuthority.current) return false
    if (data?.editable !== true) {
      toast.error(lockedReason(update.event.title, data))
      return false
    }
    const times = { start: update.start, end: update.end, allDay: update.allDay }
    const { patchLocal, update: reschedule, reload } = calendarRef.current
    patchLocal(update.event.id, times)
    reschedule(data.googleId, times).catch((err: unknown) => {
      toast.error(messageOf(err, `Could not move "${update.event.title}".`))
      reload()
    })
    return true
  }, [])

  const handleDragBlocked = useCallback(
    (occurrence: Occurrence, info: { gesture: 'move' | 'resize'; reason: string }) => {
      if (info.reason === 'readOnly') {
        toast.error(lockedReason(occurrence.event.title, occurrence.event.data))
      }
    },
    [],
  )

  // ---- Card open helpers -------------------------------------------------
  const openCreate = useCallback(
    (
      start: Date,
      allDay = false,
      end?: Date,
      anchor?: EventCardAnchor | null,
      guests: MailAddress[] = [],
    ) => {
      if (pending.current || !accountReady || card !== null) return false
      cardIdentity.current += 1
      cardMeetingDraft.current = { guests, meet: false }
      setCardAnchor(anchor ? { ...anchor, fallback: newEventTrigger.current } : null)
      const startDay = localDate(start)
      // Slot ends are exclusive; store the inclusive last day so multi-day
      // drag-creates keep their span. A default timed end may cross midnight.
      const effectiveEnd = allDay ? undefined : (end ?? addMinutes(start, 30))
      const lastDay =
        end && end > start
          ? localDate(allDay ? subDays(end, 1) : end)
          : effectiveEnd
            ? localDate(effectiveEnd)
            : startDay
      const draft: EventDraft = {
        title: '',
        location: '',
        description: '',
        date: startDay,
        dateEnd: lastDay < startDay ? startDay : lastDay,
        start: allDay ? '09:00' : hhmm(start),
        // A timed quick-add defaults to 30 min so Save passes on the first try.
        end: allDay ? '10:00' : hhmm(effectiveEnd!),
        allDay,
        calendarName: ownCalendar?.name ?? account?.email ?? 'Your calendar',
        color: ownCalendar?.color ?? FALLBACK_COLOR,
      }
      cardDraft.current = draft
      setCard({
        mode: 'create',
        identity: cardIdentity.current,
        draft,
      })
      return true
    },
    [ownCalendar, account, accountReady, card],
  )

  // Mail's New event with: once this account is ready and the view shows,
  // a create card for the next half-hour, anchored as New event's own.
  const newEventRequest = useAtomValue(newEventRequestAtom)
  const consumeNewEventRequest = useSetAtom(consumeNewEventRequestAtom)
  useEffect(() => {
    if (newEventRequest === null || !visible || !accountReady) return
    if (
      newEventRequest.remote !== remote ||
      newEventRequest.remoteRevision !== remoteRevision ||
      newEventRequest.accountRevision !== accountRevision ||
      newEventRequest.sub !== currentSub
    ) {
      consumeNewEventRequest(newEventRequest.id)
      return
    }
    if (pausedRequestId.current === newEventRequest.id) return
    if (card !== null || saving || pending.current) {
      toast.info('Finish or close the current event before opening this request.')
      return
    }
    const trigger = newEventTrigger.current
    const start = nextHalfHour(new Date())
    setDate(start)
    const accepted = openCreate(
      start,
      false,
      undefined,
      trigger === null ? null : { rect: trigger.getBoundingClientRect(), element: trigger },
      [newEventRequest.guest],
    )
    if (accepted) {
      requestCardIdentity.current = cardIdentity.current
      recoveredCardIdentity.current = null
    }
  }, [
    newEventRequest,
    consumeNewEventRequest,
    visible,
    accountReady,
    remote,
    remoteRevision,
    accountRevision,
    currentSub,
    openCreate,
    card,
    saving,
    requestResume,
  ])

  const openView = useCallback(
    (occurrence: Occurrence, event?: React.MouseEvent | PointerEvent) => {
      if (pending.current || occurrence.event.data?.sourceGeneration !== rowAuthority.current)
        return
      cardIdentity.current += 1
      const target =
        event?.target instanceof Element
          ? event.target.closest<HTMLElement>(
              'button,[role=button],[data-slot=event-calendar-event]',
            )
          : null
      const element = event?.currentTarget instanceof HTMLElement ? event.currentTarget : target
      const rect =
        element?.getBoundingClientRect() ??
        (event ? new DOMRect(event.clientX, event.clientY, 1, 1) : new DOMRect())
      setCardAnchor({ rect, element, fallback: newEventTrigger.current })
      const draft = draftFromOccurrence(occurrence)
      cardDraft.current = draft
      setCard({
        mode: 'view',
        identity: cardIdentity.current,
        draft,
      })
    },
    [],
  )

  const updateDraft = useCallback((draft: EventDraft) => {
    cardDraft.current = draft
  }, [])

  const updateMeetingDraft = useCallback((draft: MeetingFormDraft) => {
    cardMeetingDraft.current = draft
  }, [])

  const startEdit = useCallback(() => {
    if (pending.current) return
    setCard((prev) => (prev ? { ...prev, mode: 'edit', draft: prev.draft } : prev))
  }, [])

  const closeCard = useCallback(
    (open: boolean) => {
      if (!open && !pending.current) {
        if (
          newEventRequest !== null &&
          (recoveredCardIdentity.current === cardIdentity.current ||
            requestCardIdentity.current === cardIdentity.current)
        )
          pausedRequestId.current = newEventRequest.id
        cardIdentity.current += 1
        setCard(null)
        setCardAnchor(null)
      }
    },
    [newEventRequest],
  )

  const acknowledgeRequestOptions = useCallback(
    (identity: number, hasRecovery: boolean) => {
      if (identity !== cardIdentity.current) return
      if (hasRecovery) recoveredCardIdentity.current = identity
      if (
        identity !== cardIdentity.current ||
        identity !== requestCardIdentity.current ||
        !newEventRequest ||
        newEventRequest.remote !== remote ||
        newEventRequest.remoteRevision !== remoteRevision ||
        newEventRequest.accountRevision !== accountRevision ||
        newEventRequest.sub !== currentSub
      )
        return
      if (recoveredCardIdentity.current !== identity) {
        consumeNewEventRequest(newEventRequest.id)
        requestCardIdentity.current = null
      }
    },
    [newEventRequest, consumeNewEventRequest, remote, remoteRevision, accountRevision, currentSub],
  )

  const finishRecovery = useCallback(
    (identity: number) => {
      if (
        identity !== cardIdentity.current ||
        !newEventRequest ||
        newEventRequest.remote !== remote ||
        newEventRequest.remoteRevision !== remoteRevision ||
        newEventRequest.accountRevision !== accountRevision ||
        newEventRequest.sub !== currentSub
      )
        return
      requestCardIdentity.current = null
      recoveredCardIdentity.current = null
      pausedRequestId.current = null
    },
    [newEventRequest, remote, remoteRevision, accountRevision, currentSub],
  )

  const saveDraft = async (draft: EventDraft): Promise<boolean> => {
    if (!card || card.mode !== 'edit' || pending.current) return false
    const identity = cardIdentity.current
    const title = draft.title.trim()
    if (title === '') {
      toast.error('Give it a title.')
      return false
    }
    const start = draft.allDay ? toDate(draft.date, '00:00') : toDate(draft.date, draft.start)
    const end = draft.allDay ? midnightAfter(draft.dateEnd) : toDate(draft.dateEnd, draft.end)
    if (end <= start) {
      toast.error('It has to end after it starts.')
      return false
    }
    pending.current = true
    setSaving(true)
    try {
      const times = { title, start, end, allDay: draft.allDay, description: draft.description }
      if (draft.googleId === undefined) return false
      await calendar.update(draft.googleId, times)
      if (identity === cardIdentity.current) {
        setCard(null)
        setCardAnchor(null)
        return true
      }
      return false
    } catch (err) {
      if (identity === cardIdentity.current)
        toast.error(messageOf(err, 'Could not save the event.'))
      return false
    } finally {
      if (identity === cardIdentity.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }

  const deleteDraft = async (): Promise<void> => {
    const googleId = card?.draft.googleId
    if (googleId === undefined || pending.current) return
    const identity = cardIdentity.current
    pending.current = true
    setSaving(true)
    try {
      await calendar.remove(googleId)
      if (identity === cardIdentity.current) {
        toast.success('Event deleted.')
        setCard(null)
        setCardAnchor(null)
      }
    } catch (err) {
      if (identity === cardIdentity.current)
        toast.error(messageOf(err, 'Could not delete the event.'))
    } finally {
      if (identity === cardIdentity.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }

  /**
   * Make a task out of an event, as the Agenda does: the event's Google
   * permalink goes in the body as an ordinary markdown link.
   */
  const createTask = async (): Promise<void> => {
    const draft = card?.draft
    if (remote === null || draft?.data === undefined || pending.current) return
    const identity = cardIdentity.current
    pending.current = true
    setSaving(true)
    try {
      const { path } = await tasksCreateCap.create(remote, {
        title: draft.title,
        folder: '',
        description:
          `[${draft.title}](${draft.data.htmlLink})\n` +
          (draft.data.description === null ? '' : `\n${draft.data.description}\n`),
      })
      if (identity === cardIdentity.current) {
        setCard(null)
        setCardAnchor(null)
        openNote(path)
      }
    } catch (err) {
      if (identity === cardIdentity.current) toast.error(messageOf(err, 'Could not make a task.'))
    } finally {
      if (identity === cardIdentity.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }

  // ---- Consumer-owned chip content (the headless contract) ----------------
  const renderEvent = useCallback(
    ({ occurrence, segment, view }: EventCalendarRenderEventProps<GoogleEventData>) => {
      const event = occurrence.event
      // strictly > 24h => a cross-day bar (matches the primitive)
      const isBar =
        occurrence.allDay ||
        occurrence.end.getTime() - occurrence.start.getTime() > 24 * 60 * 60 * 1000
      const timedBlock =
        !isBar && (view === 'week' || view === 'day' || view === 'days' || view === 'resource')
      const stacked = timedBlock && (segment.endMin ?? 0) - (segment.startMin ?? 0) >= 45
      // Someone else's event and timed free time read quieter, never by
      // opacity. An all-day event is free by default in Google, so its
      // transparency says nothing and it keeps the full colour.
      const quiet = event.data?.mine === false || (!occurrence.allDay && event.data?.busy === false)
      return (
        <>
          {!timedBlock && (
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-(--ec-event-color)"
            />
          )}
          {event.data?.recurring && (
            <RepeatIcon className="size-2.5 shrink-0 opacity-70" aria-hidden="true" />
          )}
          <span
            className={cn(
              'font-medium',
              quiet && 'text-muted-foreground',
              stacked ? EVENT_CALENDAR_FADE_TRUNCATE : 'truncate',
            )}
          >
            {event.title}
          </span>
          {!occurrence.allDay &&
            segment.isStart &&
            (view === 'month' ? (
              <span className="type-caption shrink-0">{chipTimeOf(occurrence.start, clock)}</span>
            ) : (
              <span
                className={cn(
                  'text-muted-foreground hidden @[8rem]:inline',
                  stacked ? EVENT_CALENDAR_FADE_TRUNCATE : 'truncate',
                )}
              >
                {chipTimeOf(occurrence.start, clock)} - {chipTimeOf(occurrence.end, clock)}
              </span>
            ))}
        </>
      )
    },
    [clock],
  )

  // Agenda rows get their own renderer: a full-width list row has the space
  // for the location and the size of the meeting the grid chips cannot show.
  // This replaces the ENTIRE row, so the time column is ours to draw too.
  const renderAgendaEvent = useCallback(
    ({ occurrence }: EventCalendarRenderEventProps<GoogleEventData>) => {
      const event = occurrence.event
      const location = event.data?.location
      const people = event.data?.attendeeCount ?? 0
      return (
        <>
          <span className="text-muted-foreground w-40 shrink-0 truncate tabular-nums">
            {occurrence.allDay
              ? 'All day'
              : `${timeOf(occurrence.start, clock)} - ${timeOf(occurrence.end, clock)}`}
          </span>
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-(--ec-event-color)" />
          <span className="truncate text-sm font-medium">{event.title}</span>
          {event.data?.recurring && (
            <RepeatIcon className="text-muted-foreground size-2.5 shrink-0" aria-hidden="true" />
          )}
          {location && (
            <span className="type-caption hidden min-w-0 items-center gap-1 @[32rem]:flex">
              <MapPinIcon className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{location}</span>
            </span>
          )}
          {people > 1 && (
            <span className="type-caption ms-auto hidden shrink-0 items-center gap-1 tabular-nums @[26rem]:flex">
              <UsersIcon className="size-3" aria-hidden="true" />
              {people}
            </span>
          )}
        </>
      )
    },
    [clock],
  )

  const renderNoEvents = useCallback(
    () => (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarDaysIcon />
          </EmptyMedia>
          <EmptyTitle>Nothing scheduled</EmptyTitle>
          <EmptyDescription>Events from the calendars you show appear here.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            onClick={(event) =>
              openCreate(quickAddStart(date), false, undefined, {
                rect: event.currentTarget.getBoundingClientRect(),
                element: event.currentTarget,
              })
            }
          >
            <PlusIcon className="size-4" aria-hidden="true" />
            New event
          </Button>
        </EmptyContent>
      </Empty>
    ),
    [openCreate, date],
  )

  // A failed load is a toast that stays until it is retried or the error
  // clears, never a banner that pushes the grid down; the Refresh icon turns
  // destructive meanwhile and retries too. Without an account the empty state
  // below says it instead.
  const loadError = !account
    ? null
    : accountReadError
      ? 'Couldn’t check your Google connection.'
      : calendar.status.kind === 'error'
        ? `Couldn’t load your calendar: ${calendar.status.message}`
        : null
  const retryLoad =
    accountReadError || (calendar.status.kind === 'error' && calendar.status.refreshConnection)
      ? refreshAccount
      : calendar.reload
  const retryLoadRef = useRef(retryLoad)
  retryLoadRef.current = retryLoad
  useEffect(() => {
    if (loadError === null || !visible || accountLoading || calendar.loading) return
    const id = toast.error(loadError, {
      duration: Infinity,
      action: { label: 'Retry', onClick: () => retryLoadRef.current() },
    })
    return () => {
      toast.dismiss(id)
    }
  }, [loadError, visible, accountLoading, calendar.loading])

  if (
    calendar.status.kind === 'disconnected' ||
    account === null ||
    (!account && accountReadError)
  ) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarDaysIcon />
          </EmptyMedia>
          <EmptyTitle>
            {accountReadError ? 'Could not check Google connection' : 'Google isn’t connected'}
          </EmptyTitle>
          <EmptyDescription>
            {accountReadError
              ? 'Check your Google connection in Settings.'
              : 'Connect an account to see your calendar here.'}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={openConnections}>Open Connections</Button>
        </EmptyContent>
      </Empty>
    )
  }

  const firstLoad = calendar.status.kind === 'loading'
  const railProps = {
    date,
    onDateChange: setDate,
    events: items,
    calendars: calendar.calendars,
    loading: firstLoad,
    displayed: visible,
    onToggleCalendar: calendar.setCalendarEnabled,
    onOpenOccurrence: openView,
  }

  return (
    <>
      {/* The calendar is the page: no card, inset or fill of its own, so the
          window's surface shows through and the rail's border is the only
          divider. */}
      <div className="@container/calendar-host flex h-full w-full min-w-0 flex-row overflow-hidden">
        {hosted ? (
          <SidebarPortal
            app="calendar"
            header={
              <CalendarRailHeader
                calendars={calendar.calendars}
                onToggle={calendar.setCalendarEnabled}
                displayed={visible}
              />
            }
          >
            <CalendarRail
              withHeader={false}
              className="flex min-h-0 flex-1 flex-col"
              {...railProps}
            />
          </SidebarPortal>
        ) : (
          <CalendarRail
            className={cn(
              'w-72 shrink-0 flex-col border-e',
              railCollapsed ? 'hidden' : 'hidden @min-[64rem]/calendar-host:flex',
            )}
            {...railProps}
          />
        )}
        <EventCalendar
          visible={visible}
          events={items}
          date={date}
          onDateChange={setDate}
          defaultView="week"
          views={['day', 'week', 'month', 'agenda']}
          weekStartsOn={WEEK_STARTS_ON}
          locale={ISO_WEEK_LOCALE}
          i18n={i18n}
          showWeekNumbers={weekNumbers}
          // Dimmed only while there is nothing to show: a page's own fetch
          // dimmed the view mid-slide and snapped it back when Google answered.
          // The Refresh button says a fetch is in flight.
          loading={firstLoad}
          navButtonSize="default"
          nowIndicator={visible}
          scrollToHour={8}
          snapDuration={15}
          scrollMode="contained"
          scrollbars="custom"
          showDayAddButton
          offDays
          onRangeChange={(info) => calendar.showRange(info.range)}
          selection={selection}
          onSelectionChange={(next) => setSelectedEvents(next.eventKeys)}
          onEventClick={(occurrence, event) => openView(occurrence, event)}
          onSlotClick={(slot: EventCalendarSlotInfo, event) =>
            openCreate(slot.date, slot.allDay, slot.end, {
              rect:
                event.clientX !== 0 || event.clientY !== 0
                  ? new DOMRect(event.clientX, event.clientY, 1, 1)
                  : event.currentTarget.getBoundingClientRect(),
              element: event.currentTarget as HTMLElement,
            })
          }
          onSelectSlot={(slot: EventCalendarSlotDraft, event) => {
            const target = event?.target instanceof HTMLElement ? event.target : null
            const rect = event ? new DOMRect(event.clientX, event.clientY, 1, 1) : null
            const root = target?.closest<HTMLElement>('[data-slot="event-calendar"]')
            const fallback =
              root?.querySelector<HTMLElement>('[data-slot="event-calendar-more"]') ??
              root?.querySelector<HTMLElement>('button') ??
              null
            openCreate(
              slot.start,
              slot.allDay,
              slot.end,
              rect ? { rect, element: target, fallback } : null,
            )
          }}
          onEventUpdate={handleEventUpdate}
          onDragBlocked={handleDragBlocked}
          canDropEvent={canDropEvent}
          renderEvent={renderEvent}
          renderAgendaEvent={renderAgendaEvent}
          renderMoreContent={({ day, segments, close }) => (
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="px-2 py-1 font-medium">
                {day.toLocaleDateString(undefined, { dateStyle: 'full' })}
              </h2>
              <ScrollArea className="-me-2 min-h-0 **:data-[slot=scroll-area-viewport]:max-h-(--ec-more-max-height,16rem)">
                <div className="flex flex-col gap-1 py-1 ps-1 pe-4">
                  {segments.map((segment) => (
                    <EventCalendarEvent
                      key={segment.occurrence.key}
                      segment={segment}
                      className="w-full min-w-0 justify-start"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        close({ restoreFocus: false })
                        openView(segment.occurrence, event)
                      }}
                    />
                  ))}
                </div>
              </ScrollArea>
            </div>
          )}
          renderNoEvents={renderNoEvents}
          className="@container/calendar min-w-0 flex-1"
        >
          {/* EventCalendarNav already carries px-2 py-2, so
                the row only needs matching right padding. Below 48rem of calendar
                width, the toolbar takes a full row of its own. At least the
                house header's height (h-14), so its rule meets the rail's. */}
          <div className="flex min-h-14 flex-wrap items-center gap-x-2 pe-2">
            <EventCalendarNav className="w-full min-w-0 flex-nowrap @min-[48rem]/calendar:w-auto @min-[48rem]/calendar:flex-1" />
            <EventCalendarToolbar className="w-full @min-[48rem]/calendar:w-auto">
              {/* The rail owns the calendars list while open in a wide pane. */}
              {hosted ? null : (
                <div className={railCollapsed ? undefined : '@min-[64rem]/calendar-host:hidden'}>
                  <CalendarsMenu
                    calendars={calendar.calendars}
                    onToggle={calendar.setCalendarEnabled}
                    displayed={visible}
                  />
                </div>
              )}
              {hosted ? null : (
                <IconButton
                  className="hidden @min-[64rem]/calendar-host:inline-flex"
                  label={railCollapsed ? 'Show calendar rail' : 'Hide calendar rail'}
                  aria-pressed={!railCollapsed}
                  onClick={() => setRailCollapsed((collapsed) => !collapsed)}
                  size="icon"
                >
                  {railCollapsed ? (
                    <PanelLeftOpenIcon className="size-4" aria-hidden="true" />
                  ) : (
                    <PanelLeftCloseIcon className="size-4" aria-hidden="true" />
                  )}
                </IconButton>
              )}
              <IconButton
                label="Refresh"
                size="icon"
                disabled={calendar.loading}
                onClick={retryLoad}
              >
                <RefreshCwIcon
                  className={cn('size-4', loadError !== null && 'text-destructive')}
                  aria-hidden="true"
                />
              </IconButton>
              <Button
                ref={newEventTrigger}
                className="flex-1 @min-[48rem]/calendar:flex-none"
                onClick={(event) => {
                  const resumesRequest =
                    newEventRequest !== null && pausedRequestId.current === newEventRequest.id
                  pausedRequestId.current = null
                  if (resumesRequest) {
                    setRequestResume((revision) => revision + 1)
                    return
                  }
                  openCreate(quickAddStart(date), false, undefined, {
                    rect: event.currentTarget.getBoundingClientRect(),
                    element: event.currentTarget,
                  })
                }}
              >
                <PlusIcon className="size-4" aria-hidden="true" />
                New event
              </Button>
            </EventCalendarToolbar>
          </div>
          <WheelSwipe />
          <EventCalendarContent />
        </EventCalendar>

        <EventCard
          meetingIdentity={remote && currentSub ? { remote, sub: currentSub } : null}
          attachmentContext={attachmentContext}
          onCreated={calendar.reload}
          seenLocations={seenLocations}
          onInitialOptions={acknowledgeRequestOptions}
          onRecoveryFinished={finishRecovery}
          meetingDraft={cardMeetingDraft.current}
          onMeetingDraftChange={updateMeetingDraft}
          state={
            card === null || contextIdentity.current !== currentContext
              ? null
              : { ...card, draft: cardDraft.current ?? card.draft }
          }
          anchor={visible ? cardAnchor : null}
          saving={saving}
          canCreateTask={canCreateTask}
          onOpenChange={closeCard}
          onEdit={startEdit}
          onSave={saveDraft}
          onDraftChange={updateDraft}
          onDelete={deleteDraft}
          onCreateTask={createTask}
          onOpenExternal={(url) => openExternal(url)}
        />
      </div>
    </>
  )
}
