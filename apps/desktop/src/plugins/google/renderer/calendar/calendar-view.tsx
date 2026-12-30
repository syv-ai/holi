import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import {
  EventCalendar,
  useEventCalendarView,
  useEventCalendarVisible,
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
  toast,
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
import {
  googleAccountRevisionAtom,
  googleAccountLeaveRevisionAtom,
  registerGoogleAccountLeaveGuardAtom,
  selectGoogleAccountGuardedAtom,
  calendarServiceAccountAtom,
  useGoogleAccount,
} from '../account'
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
import {
  calendarNavigationRequestAtom,
  consumeCalendarNavigationAtom,
} from '../calendar-navigation'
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
  EVENT_CHECK_TOAST,
} from './event-card'
import { useWheelSwipe } from './use-wheel-swipe'

type Occurrence = EventCalendarOccurrence<GoogleEventData>

function CalendarViewShortcuts(): null {
  const { setView } = useEventCalendarView()
  const visible = useEventCalendarVisible()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !visible ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return
      const target = event.target
      if (
        target instanceof Element &&
        (target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="menu"], [role="listbox"]',
        ) ||
          target.closest('.cm-editor, .xterm'))
      )
        return
      const views = { m: 'month', w: 'week', a: 'agenda', d: 'day' } as const
      const view = views[event.key.toLowerCase() as keyof typeof views]
      if (view === undefined) return
      event.preventDefault()
      setView(view)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setView, visible])

  return null
}

function WheelSwipe(): null {
  useWheelSwipe()
  return null
}

const QUICK_ADD_HOUR = 9
const quickAddStart = (day: Date) => setHours(startOfDay(day), QUICK_ADD_HOUR)

const nextHalfHour = (now: Date) =>
  roundToNearestMinutes(now, { nearestTo: 30, roundingMethod: 'ceil' })

const lockedReason = (title: string, data: GoogleEventData | undefined): string =>
  (data?.attendeeCount ?? 0) > 0
    ? `"${title}" has guests: moving attendee events is not supported in Holi.`
    : `"${title}" is not on your calendar and cannot be moved in Holi.`

const toDate = (day: string, time: string) => new Date(`${day}T${time}:00`)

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
  const hosted = useSidebarHosted()
  const store = useStore()
  const leaveRevision = useAtomValue(googleAccountLeaveRevisionAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const {
    account,
    accounts,
    missingScopes,
    currentSub,
    loading: accountLoading,
    readError: accountReadError,
    refresh: refreshAccount,
  } = useGoogleAccount('calendar')
  const accountIdentity = account ? `${account.email}:${currentSub ?? ''}` : null
  const accountReady =
    account != null && currentSub !== null && !accountLoading && !accountReadError
  const calendarNavigation = useAtomValue(calendarNavigationRequestAtom)
  const calendar = useGoogleCalendar(
    remote,
    currentSub,
    accountReady,
    calendarNavigation?.remote === remote &&
      calendarNavigation.remoteRevision === remoteRevision &&
      calendarNavigation.expectedAccountSub === currentSub
      ? calendarNavigation.expectedBindingRevision
      : undefined,
  )
  const canWrite = !missingScopes.some((scope) => scope.split('/').at(-1) === 'calendar.events')
  const currentContext = JSON.stringify([remote, accountIdentity, canWrite])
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
  useEffect(() => {
    const owner = {}
    return store.set(registerGoogleAccountLeaveGuardAtom, {
      owner,
      kind: 'calendar',
      prepare: (isCurrent) =>
        isCurrent() &&
        !saving &&
        !pending.current &&
        card?.mode !== 'create' &&
        card?.mode !== 'edit',
    })
  }, [card?.mode, saving, store])

  const attachmentContext =
    remote && currentSub && account && contextIdentity.current === currentContext
      ? { remote, sub: currentSub, openConnections }
      : null
  const newEventTrigger = useRef<HTMLButtonElement>(null)
  const requestCardIdentity = useRef<number | null>(null)
  const recoveredCardIdentity = useRef<number | null>(null)
  const pausedRequestId = useRef<number | null>(null)
  const [requestResume, setRequestResume] = useState(0)

  const [date, setDate] = useState<Date>(() => new Date())
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try {
      return localStorage.getItem('holi.calendar.rail-collapsed') === 'true'
    } catch {
      return false
    }
  })
  const toggleRail = useCallback(() => {
    setRailCollapsed((collapsed) => {
      const next = !collapsed
      try {
        localStorage.setItem('holi.calendar.rail-collapsed', String(next))
      } catch {}
      return next
    })
  }, [])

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

  const ownCalendarId = canWrite ? (account?.email ?? null) : null
  const ownCalendar = calendar.calendars.find((c) => c.id === ownCalendarId)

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

  const calendarRef = useRef(calendar)
  calendarRef.current = calendar
  const rowAuthority = useRef<number | null>(null)
  rowAuthority.current = accountReady ? calendar.sourceGeneration : null

  const canDropEvent = useCallback(
    (update: EventCalendarProposedUpdate<GoogleEventData>) =>
      !pending.current &&
      update.event.data?.sourceGeneration === rowAuthority.current &&
      update.event.data.editable === true,
    [],
  )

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

  const openCreate = useCallback(
    (
      start: Date,
      allDay = false,
      end?: Date,
      anchor?: EventCardAnchor | null,
      guests: MailAddress[] = [],
    ) => {
      if (!canWrite || pending.current || !accountReady || card !== null) return false
      cardIdentity.current += 1
      cardMeetingDraft.current = { guests, meet: false }
      setCardAnchor(anchor ? { ...anchor, fallback: newEventTrigger.current } : null)
      const startDay = localDate(start)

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
    [ownCalendar, account, accountReady, card, canWrite],
  )

  const consumeCalendarNavigation = useSetAtom(consumeCalendarNavigationAtom)
  const selectGoogleAccount = useSetAtom(selectGoogleAccountGuardedAtom)
  const handledCalendarNavigation = useRef(0)
  const notifiedNavigation = useRef<number | null>(null)
  const selectedNavigation = useRef<number | null>(null)
  const admittedNavigation = useRef<{ id: number; accountRevision: number } | null>(null)
  useEffect(() => {
    if (!calendarNavigation) return
    if (
      calendarNavigation.remote !== remote ||
      calendarNavigation.remoteRevision !== remoteRevision ||
      (admittedNavigation.current?.id === calendarNavigation.id &&
        admittedNavigation.current.accountRevision !== accountRevision)
    ) {
      consumeCalendarNavigation(calendarNavigation.id)
      return
    }
    if (!visible || handledCalendarNavigation.current === calendarNavigation.id) return
    if (card?.mode === 'create' || card?.mode === 'edit' || saving || pending.current) {
      if (notifiedNavigation.current !== calendarNavigation.id) {
        notifiedNavigation.current = calendarNavigation.id
        toast.info('Finish or close the current event before opening this request.')
      }
      return
    }
    if (accountLoading || accountReadError) return
    if (!accounts.some((entry) => entry.sub === calendarNavigation.expectedAccountSub)) {
      consumeCalendarNavigation(calendarNavigation.id)
      toast.info('The account for this calendar notification is no longer connected.')
      return
    }
    if (calendarNavigation.expectedAccountSub !== currentSub) {
      if (store.get(calendarServiceAccountAtom) !== undefined) return
      if (selectedNavigation.current !== calendarNavigation.id) {
        selectedNavigation.current = calendarNavigation.id
        void selectGoogleAccount({
          sub: calendarNavigation.expectedAccountSub,
          isCurrent: () =>
            store.get(calendarNavigationRequestAtom)?.id === calendarNavigation.id &&
            store.get(activeRemoteAtom) === calendarNavigation.remote &&
            store.get(activeRemoteRevisionValueAtom) === calendarNavigation.remoteRevision,
        }).then((selected) => {
          if (!selected && selectedNavigation.current === calendarNavigation.id)
            selectedNavigation.current = null
        })
      }
      return
    }
    if (!accountReady) return
    admittedNavigation.current = { id: calendarNavigation.id, accountRevision }
    if (
      calendar.status.kind === 'disconnected' ||
      (calendar.status.kind === 'error' && calendar.status.refreshConnection)
    ) {
      consumeCalendarNavigation(calendarNavigation.id)
      toast.info('This calendar notification is no longer current.')
      return
    }
    const targetDate = calendarNavigation.allDay
      ? new Date(`${calendarNavigation.start.slice(0, 10)}T00:00:00`)
      : new Date(calendarNavigation.start)
    if (Number.isNaN(targetDate.getTime())) {
      consumeCalendarNavigation(calendarNavigation.id)
      toast.error('This calendar event could not be opened.')
      return
    }
    setDate((current) => (localDate(current) === localDate(targetDate) ? current : targetDate))
    absentSince.current = null
    const targetDay = localDate(targetDate)
    const liveWindow = calendar.liveWindow
    if (
      calendar.loading ||
      liveWindow === null ||
      (calendarNavigation.expectedBindingRevision !== undefined &&
        calendar.liveBindingRevision !== calendarNavigation.expectedBindingRevision) ||
      targetDay < localDate(new Date(liveWindow.from)) ||
      targetDay >= localDate(new Date(liveWindow.to))
    )
      return
    const event = calendar.events.find(
      (entry) =>
        entry.calendarId === calendarNavigation.calendarId &&
        entry.id === calendarNavigation.eventId,
    )
    if (!event) {
      if (calendar.status.kind === 'ready') {
        handledCalendarNavigation.current = calendarNavigation.id
        consumeCalendarNavigation(calendarNavigation.id)
        const targetCalendar = calendar.calendars.find(
          (entry) => entry.id === calendarNavigation.calendarId,
        )
        toast.info(
          targetCalendar?.enabled === false
            ? `“${targetCalendar.name}” is hidden. Enable it in Calendars, then open the event again.`
            : 'This event is not shown. Check that its calendar is enabled in Calendars, then try again.',
        )
      }
      return
    }
    handledCalendarNavigation.current = calendarNavigation.id
    const start = event.allDay
      ? new Date(`${event.start.slice(0, 10)}T00:00:00`)
      : new Date(event.start)
    const end = event.allDay ? new Date(`${event.end.slice(0, 10)}T00:00:00`) : new Date(event.end)
    const item = toCalendarItem(event, ownCalendarId, undefined, calendar.sourceGeneration)
    const occurrence: Occurrence = {
      key: item.id,
      eventId: item.id,
      event: item,
      start,
      end,
      allDay: event.allDay,
      isRecurring: event.recurring,
    }
    const draft = draftFromOccurrence(occurrence)
    cardIdentity.current += 1
    cardDraft.current = draft
    setCard({ mode: 'view', identity: cardIdentity.current, draft })
    const trigger = newEventTrigger.current
    setCardAnchor({
      rect: trigger?.getBoundingClientRect() ?? new DOMRect(),
      element: trigger,
      fallback: trigger,
    })
    consumeCalendarNavigation(calendarNavigation.id)
  }, [
    calendarNavigation,
    visible,
    accountReady,
    accountLoading,
    accountReadError,
    accounts,
    accountRevision,
    leaveRevision,
    remote,
    remoteRevision,
    currentSub,
    store,
    selectGoogleAccount,
    card,
    saving,
    calendar.loading,
    calendar.liveWindow,
    calendar.liveBindingRevision,
    calendar.status,
    calendar.calendars,
    calendar.events,
    calendar.sourceGeneration,
    ownCalendarId,
    consumeCalendarNavigation,
  ])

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
    toast.dismiss(EVENT_CHECK_TOAST)
    const title = draft.title.trim()
    if (title === '') {
      toast.error('Give it a title.', { id: EVENT_CHECK_TOAST })
      return false
    }
    const start = draft.allDay ? toDate(draft.date, '00:00') : toDate(draft.date, draft.start)
    const end = draft.allDay ? midnightAfter(draft.dateEnd) : toDate(draft.dateEnd, draft.end)
    if (end <= start) {
      toast.error('It has to end after it starts.', { id: EVENT_CHECK_TOAST })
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

  const respondToInvitation = async (
    answer: 'accepted' | 'tentative' | 'declined',
  ): Promise<void> => {
    const draft = card?.draft
    if (!draft?.googleId || !draft.calendarId || draft.data?.canRespond !== true || pending.current)
      return
    const identity = cardIdentity.current
    pending.current = true
    setSaving(true)
    try {
      await calendar.respond(draft.calendarId, draft.googleId, answer)
      if (identity === cardIdentity.current) {
        const updated = { ...draft, data: { ...draft.data, myResponse: answer } }
        cardDraft.current = updated
        setCard((shown) => (shown?.identity === identity ? { ...shown, draft: updated } : shown))
      }
    } catch (err) {
      if (identity === cardIdentity.current)
        toast.error(messageOf(err, 'Could not respond to the invitation.'))
    } finally {
      if (identity === cardIdentity.current) {
        pending.current = false
        setSaving(false)
      }
    }
  }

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
        description: draft.data.description ?? '',
        ...(draft.googleId && draft.calendarId && currentSub
          ? {
              source: {
                provider: 'google',
                account: currentSub,
                vault: remote,
                kind: 'calendar-event' as const,
                id: draft.googleId,
                calendarId: draft.calendarId,
                start: draft.allDay ? draft.date : toDate(draft.date, draft.start).toISOString(),
                allDay: draft.allDay,
                ...(draft.data.recurring ? { recurrenceId: draft.googleId } : {}),
              },
            }
          : {}),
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

  const renderEvent = useCallback(
    ({ occurrence, segment, view }: EventCalendarRenderEventProps<GoogleEventData>) => {
      const event = occurrence.event

      const isBar =
        occurrence.allDay ||
        occurrence.end.getTime() - occurrence.start.getTime() > 24 * 60 * 60 * 1000
      const timedBlock =
        !isBar && (view === 'week' || view === 'day' || view === 'days' || view === 'resource')
      const stacked = timedBlock && (segment.endMin ?? 0) - (segment.startMin ?? 0) >= 45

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
        {canWrite && (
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
        )}
      </Empty>
    ),
    [openCreate, date, canWrite],
  )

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

          loading={firstLoad}
          navButtonSize="default"
          nowIndicator={visible}
          scrollToHour={8}
          snapDuration={15}
          scrollMode="contained"
          scrollbars="custom"
          showDayAddButton={canWrite}
          offDays
          onRangeChange={(info) => calendar.showRange(info.range)}
          selection={selection}
          onSelectionChange={(next) => setSelectedEvents(next.eventKeys)}
          onEventClick={(occurrence, event) => openView(occurrence, event)}
          onSlotClick={
            !canWrite
              ? undefined
              : (slot: EventCalendarSlotInfo, event) =>
                  openCreate(slot.date, slot.allDay, slot.end, {
                    rect:
                      event.clientX !== 0 || event.clientY !== 0
                        ? new DOMRect(event.clientX, event.clientY, 1, 1)
                        : event.currentTarget.getBoundingClientRect(),
                    element: event.currentTarget as HTMLElement,
                  })
          }
          onSelectSlot={
            !canWrite
              ? undefined
              : (slot: EventCalendarSlotDraft, event) => {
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
                }
          }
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
          <div className="flex min-h-14 flex-wrap items-center gap-x-2 pe-2">
            <EventCalendarNav className="w-full min-w-0 flex-nowrap @min-[48rem]/calendar:w-auto @min-[48rem]/calendar:flex-1" />
            <EventCalendarToolbar className="w-full @min-[48rem]/calendar:w-auto">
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
                  onClick={toggleRail}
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
              {canWrite && (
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
              )}
            </EventCalendarToolbar>
          </div>
          <CalendarViewShortcuts />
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
          onRespond={canWrite ? respondToInvitation : undefined}
          onCreateTask={createTask}
          onOpenExternal={(url) => openExternal(url)}
        />
      </div>
    </>
  )
}
