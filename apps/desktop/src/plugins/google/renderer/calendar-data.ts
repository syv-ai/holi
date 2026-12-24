import { useCallback, useEffect, useRef, useState } from 'react'
import { dayAfter, localDate } from '@holi/shared'
import type { CalendarEvent as CalendarItem } from '@/components/ui/event-calendar/event-calendar-types'
import type { CalendarChoice, CalendarEvent as GoogleEvent } from '../main/calendar'
import { reportSettingNotSaved } from '@/plugin-api'
import { googleCap } from './google-cap'
import { codeOf, isDisconnected, messageOf } from './google-errors'

export type { CalendarChoice, GoogleEvent }

export interface GoogleEventData {
  googleId: string
  sourceGeneration?: number
  calendarName: string
  htmlLink: string
  location: string | null
  description: string | null
  organizer: string | null
  attendeeCount: number
  conferenceUrl: string | null
  myResponse: GoogleEvent['myResponse']
  kind: GoogleEvent['kind']
  busy: boolean
  mine: boolean
  recurring: boolean
  editable: boolean
  canRespond?: boolean
}

export type GoogleCalendarItem = CalendarItem<GoogleEventData>

const MAX_WINDOW_DAYS = 92
const DAY_MS = 86_400_000

export const FALLBACK_COLOR = 'var(--muted-foreground)'

const midnight = (day: string): Date => new Date(`${day.slice(0, 10)}T00:00:00`)

const itemId = (event: Pick<GoogleEvent, 'calendarId' | 'id'>): string =>
  `${event.calendarId}:${event.id}`

export function toCalendarItem(
  event: GoogleEvent,
  ownCalendarId: string | null,
  calendarColor?: string | null,
  sourceGeneration?: number,
): GoogleCalendarItem {
  const editable =
    ownCalendarId !== null && event.calendarId === ownCalendarId && event.attendeeCount === 0
  return {
    id: itemId(event),
    title: event.title || '(No title)',
    start: event.allDay ? midnight(event.start) : new Date(event.start),
    end: event.allDay ? midnight(event.end) : new Date(event.end),
    allDay: event.allDay,
    color: event.color ?? calendarColor ?? FALLBACK_COLOR,
    resourceId: event.calendarId,
    readOnly: !editable,
    resizable: !event.allDay,
    data: {
      googleId: event.id,
      sourceGeneration,
      calendarName: event.calendarName,
      htmlLink: event.htmlLink,
      location: event.location ?? null,
      description: event.description,
      organizer: event.organizer,
      attendeeCount: event.attendeeCount,
      conferenceUrl: event.conferenceUrl,
      myResponse: event.myResponse,
      kind: event.kind,
      busy: event.busy,
      mine: event.mine,
      recurring: event.recurring,
      editable,
      ...(event.canRespond === true ? { canRespond: true } : {}),
    },
  }
}

/** @public */
export function rangeWindow(range: { start: Date; end: Date }): { from: string; to: string } {
  const from = range.start.getTime()
  const to = Math.min(range.end.getTime(), from + MAX_WINDOW_DAYS * DAY_MS)
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() }
}

interface EventTimes {
  title?: string
  start: Date
  end: Date
  allDay: boolean
  description?: string
}

function eventParams(times: EventTimes): { title?: string; start: string; end: string } {
  return {
    ...(times.title === undefined ? {} : { title: times.title }),
    start: times.allDay ? localDate(times.start) : times.start.toISOString(),
    end: times.allDay ? localDate(times.end) : times.end.toISOString(),
    ...(times.allDay ? { 'all-day': true } : {}),
  }
}

export const midnightAfter = (day: string): Date => midnight(dayAfter(day))

type CalendarStatus =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'disconnected' }
  | { kind: 'error'; message: string; refreshConnection: boolean }

export interface GoogleCalendarData {
  sourceGeneration: number
  status: CalendarStatus
  loading: boolean
  events: GoogleEvent[]
  liveWindow: { from: string; to: string } | null
  liveBindingRevision: string | undefined
  calendars: CalendarChoice[]
  showRange: (range: { start: Date; end: Date }) => void
  reload: () => void
  setCalendarEnabled: (id: string, enabled: boolean) => void
  patchLocal: (key: string, times: Pick<EventTimes, 'start' | 'end' | 'allDay'>) => void
  create: (
    times: EventTimes & { title: string; location: string; description: string },
  ) => Promise<void>
  update: (googleId: string, times: EventTimes) => Promise<void>
  remove: (googleId: string) => Promise<void>
  respond: (
    calendarId: string,
    googleId: string,
    answer: 'accepted' | 'tentative' | 'declined',
  ) => Promise<void>
}

const NO_EVENTS: GoogleEvent[] = []
const NO_CALENDARS: CalendarChoice[] = []

export function useGoogleCalendar(
  remote: string | null,
  expectedAccountSub: string | null,
  accountReady = true,
  expectedBindingRevision?: string,
): GoogleCalendarData {
  const [agenda, setAgenda] = useState<{
    generation: number
    events: GoogleEvent[]
    status: CalendarStatus
    liveWindow: { from: string; to: string } | null
    liveBindingRevision: string | undefined
  } | null>(null)
  const [loadingGeneration, setLoadingGeneration] = useState<number | null>(null)
  const [choices, setChoices] = useState<{
    generation: number
    calendars: CalendarChoice[]
  } | null>(null)
  const [window, setWindow] = useState<{ from: string; to: string } | null>(null)
  const latest = useRef(0)
  const latestLoad = useRef<() => void>(() => {})
  const context = useRef({
    remote,
    expectedAccountSub,
    accountReady,
    expectedBindingRevision,
    generation: 0,
  })
  if (
    context.current.remote !== remote ||
    context.current.expectedAccountSub !== expectedAccountSub ||
    context.current.expectedBindingRevision !== expectedBindingRevision
  ) {
    context.current = {
      remote,
      expectedAccountSub,
      accountReady,
      expectedBindingRevision,
      generation: context.current.generation + 1,
    }
    latest.current += 1
  }
  if (context.current.accountReady !== accountReady) {
    context.current.accountReady = accountReady
    latest.current += 1
  }
  const contextGeneration = context.current.generation

  const ownsContext = useCallback(
    () =>
      expectedAccountSub !== null &&
      accountReady &&
      context.current.accountReady &&
      context.current.generation === contextGeneration,
    [expectedAccountSub, accountReady, contextGeneration],
  )

  const loadCalendars = useCallback(() => {
    if (remote === null || expectedAccountSub === null || !ownsContext()) return
    void googleCap.calendars(remote, { expectedAccountSub }).then(
      (calendars) => {
        if (ownsContext()) setChoices({ generation: contextGeneration, calendars })
      },
      () => {
        if (ownsContext()) setChoices({ generation: contextGeneration, calendars: [] })
      },
    )
  }, [remote, expectedAccountSub, contextGeneration, ownsContext])

  const load = useCallback(() => {
    if (remote === null || window === null || expectedAccountSub === null || !ownsContext()) return
    const asked = ++latest.current
    const generation = contextGeneration
    const current = () => asked === latest.current && ownsContext()
    const request = {
      ...window,
      expectedAccountSub,
      ...(expectedBindingRevision === undefined ? {} : { expectedBindingRevision }),
    }
    const lostAuthority = (error: unknown) => codeOf(error) === 'FORBIDDEN' || isDisconnected(error)
    let liveAnswered = false
    let authorityLost = false
    const reject = (error: unknown) => {
      authorityLost = lostAuthority(error)
      setLoadingGeneration(null)
      setAgenda((shown) => ({
        generation,
        events: !authorityLost && shown?.generation === generation ? shown.events : [],
        status: isDisconnected(error)
          ? { kind: 'disconnected' }
          : {
              kind: 'error',
              message: messageOf(error, 'Could not load your calendar.'),
              refreshConnection: authorityLost,
            },
        liveWindow: null,
        liveBindingRevision: undefined,
      }))
    }
    setLoadingGeneration(generation)
    void googleCap.agendaCached(remote, request).then(
      (cached) => {
        if (current() && !liveAnswered && cached !== null && cached.length > 0) {
          setAgenda((shown) =>
            shown?.generation === generation && shown.events.length > 0
              ? shown
              : {
                  generation,
                  events: cached,
                  status: { kind: 'ready' },
                  liveWindow: null,
                  liveBindingRevision: undefined,
                },
          )
        }
      },
      (error: unknown) => {
        if (current() && lostAuthority(error)) reject(error)
      },
    )
    void googleCap.agenda(remote, request).then(
      (events) => {
        liveAnswered = true
        if (!current() || authorityLost) return
        setAgenda({
          generation,
          events,
          status: { kind: 'ready' },
          liveWindow: window,
          liveBindingRevision: expectedBindingRevision,
        })
        setLoadingGeneration(null)
      },
      (error: unknown) => {
        liveAnswered = true
        if (current() && !authorityLost) reject(error)
      },
    )
  }, [remote, window, expectedAccountSub, expectedBindingRevision, contextGeneration, ownsContext])
  latestLoad.current = load

  useEffect(load, [load])
  useEffect(loadCalendars, [loadCalendars])

  const showRange = useCallback((range: { start: Date; end: Date }) => {
    const next = rangeWindow(range)
    setWindow((shown) =>
      shown !== null && shown.from === next.from && shown.to === next.to ? shown : next,
    )
  }, [])

  const reload = useCallback(() => {
    load()
    loadCalendars()
  }, [load, loadCalendars])

  const setCalendarEnabled = useCallback(
    (id: string, enabled: boolean) => {
      if (remote === null || !ownsContext()) return
      setChoices((shown) =>
        shown?.generation === contextGeneration
          ? {
              ...shown,
              calendars: shown.calendars.map((c) => (c.id === id ? { ...c, enabled } : c)),
            }
          : shown,
      )
      void googleCap.setCalendar(remote, { id, enabled }).then(load, (error: unknown) => {
        reportSettingNotSaved(error)
        loadCalendars()
      })
    },
    [remote, contextGeneration, ownsContext, load, loadCalendars],
  )

  const patchLocal = useCallback(
    (key: string, times: Pick<EventTimes, 'start' | 'end' | 'allDay'>) => {
      if (!ownsContext()) return
      setAgenda((shown) =>
        shown?.generation === contextGeneration
          ? {
              ...shown,
              events: shown.events.map((event) =>
                itemId(event) === key
                  ? {
                      ...event,
                      allDay: times.allDay,
                      start: times.allDay ? localDate(times.start) : times.start.toISOString(),
                      end: times.allDay ? localDate(times.end) : times.end.toISOString(),
                    }
                  : event,
              ),
            }
          : shown,
      )
    },
    [contextGeneration, ownsContext],
  )

  const create = useCallback(
    async (times: EventTimes & { title: string; location: string }) => {
      if (remote === null || expectedAccountSub === null || !ownsContext())
        throw new Error('Google account changed.')
      const generation = context.current.generation
      await googleCap.schedule(remote, {
        expectedAccountSub,
        ...eventParams(times),
        title: times.title,
        ...(times.location === '' ? {} : { location: times.location }),
        description: times.description ?? '',
      })
      if (context.current.generation === generation && context.current.remote === remote)
        latestLoad.current()
    },
    [remote, expectedAccountSub, ownsContext],
  )

  const update = useCallback(
    async (googleId: string, times: EventTimes) => {
      if (remote === null || expectedAccountSub === null || !ownsContext())
        throw new Error('Google account changed.')
      const generation = context.current.generation
      await googleCap.reschedule(remote, {
        expectedAccountSub,
        id: googleId,
        ...eventParams(times),
        ...(times.description === undefined ? {} : { description: times.description }),
      })
      if (context.current.generation === generation && context.current.remote === remote)
        latestLoad.current()
    },
    [remote, expectedAccountSub, ownsContext],
  )

  const respond = useCallback(
    async (calendarId: string, googleId: string, answer: 'accepted' | 'tentative' | 'declined') => {
      if (remote === null || expectedAccountSub === null || !ownsContext())
        throw new Error('Google account changed.')
      const generation = context.current.generation
      await googleCap.respond(remote, {
        id: googleId,
        calendarId,
        answer,
        comment: undefined,
        expectedAccountSub,
      })
      if (context.current.generation === generation && context.current.remote === remote)
        latestLoad.current()
    },
    [remote, expectedAccountSub, ownsContext],
  )

  const remove = useCallback(
    async (googleId: string) => {
      if (remote === null || expectedAccountSub === null || !ownsContext())
        throw new Error('Google account changed.')
      const generation = context.current.generation
      await googleCap.unschedule(remote, { id: googleId, expectedAccountSub })
      if (context.current.generation === generation && context.current.remote === remote)
        latestLoad.current()
    },
    [remote, expectedAccountSub, ownsContext],
  )

  const shown = accountReady && agenda?.generation === contextGeneration ? agenda : null
  return {
    sourceGeneration: contextGeneration,
    status: remote === null ? { kind: 'disconnected' } : (shown?.status ?? { kind: 'loading' }),
    liveWindow: shown?.liveWindow ?? null,
    liveBindingRevision: shown?.liveBindingRevision,
    loading: !shown || loadingGeneration === contextGeneration,
    events: shown?.events ?? NO_EVENTS,
    calendars:
      accountReady && choices?.generation === contextGeneration ? choices.calendars : NO_CALENDARS,
    showRange,
    reload,
    setCalendarEnabled,
    patchLocal,
    create,
    update,
    remove,
    respond,
  }
}
