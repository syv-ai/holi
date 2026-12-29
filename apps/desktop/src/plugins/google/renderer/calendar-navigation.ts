import { atom } from 'jotai'
import { activeRemoteRevisionValueAtom, openTabAtom } from '@/plugin-api'
import type { OpenCalendarEventRequest } from '../shared/types'

export interface CalendarNavigationRequest extends Omit<
  OpenCalendarEventRequest,
  'expectedBindingRevision'
> {
  expectedBindingRevision: string | undefined
  id: number
  remote: string
  remoteRevision: number
}

const sequenceAtom = atom(0)

export const calendarNavigationRequestAtom = atom<CalendarNavigationRequest | null>(null)

export const requestCalendarNavigationAtom = atom(
  null,
  (get, set, request: Omit<CalendarNavigationRequest, 'id'>): void => {
    const id = get(sequenceAtom) + 1
    set(sequenceAtom, id)
    set(calendarNavigationRequestAtom, { ...request, id })
  },
)

export const openCalendarEventAtom = atom(
  null,
  (get, set, request: OpenCalendarEventRequest & { remote: string }): void => {
    set(requestCalendarNavigationAtom, {
      ...request,
      remoteRevision: get(activeRemoteRevisionValueAtom),
    })
    set(openTabAtom, { kind: 'app', id: 'calendar' })
  },
)

export const consumeCalendarNavigationAtom = atom(null, (get, set, id: number): void => {
  if (get(calendarNavigationRequestAtom)?.id === id) set(calendarNavigationRequestAtom, null)
})

export function isOpenCalendarEventRequest(value: unknown): value is OpenCalendarEventRequest {
  if (typeof value !== 'object' || value === null) return false
  const request = value as Partial<OpenCalendarEventRequest>
  return (
    typeof request.expectedAccountSub === 'string' &&
    typeof request.expectedBindingRevision === 'string' &&
    request.expectedBindingRevision.length > 0 &&
    typeof request.calendarId === 'string' &&
    typeof request.eventId === 'string' &&
    typeof request.start === 'string' &&
    !Number.isNaN(Date.parse(request.start)) &&
    typeof request.allDay === 'boolean'
  )
}
