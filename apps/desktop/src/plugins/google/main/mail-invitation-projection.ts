import type { InviteAnswer, RsvpStatus } from './calendar'
import type {
  findInvitationCalendarCopy,
  InvitationCalendarEvent,
  InvitationLinks,
  InvitationNavigation,
} from './mail-invitation-calendar'
import type { parseMailInvitation } from './mail-invitation'

type Details = NonNullable<ReturnType<typeof parseMailInvitation>>['details']
type VerifiedCopy = Extract<
  Awaited<ReturnType<typeof findInvitationCalendarCopy>>,
  { kind: 'verified' }
>

export type InvitationCardSource = {
  details: Details
  bindingRevision: string
  joinOnly: boolean
  calendar: Pick<
    VerifiedCopy,
    keyof InvitationLinks | 'title' | 'start' | 'end' | 'allDay' | 'location' | 'supersedesMail'
  > | null
  calendarEvent?: InvitationCalendarEvent | null
}

type MailInvitation = Details & {
  bindingRevision: string
  responseTargetKey: string | null
  targetResponseStatus: RsvpStatus | null
  kind: 'invitation' | 'meeting'
  scope: 'single' | 'series' | 'occurrence'
  responseStatus: ResponsePresentation['status']
  recordedResponseStatus: MailInvitation['responseStatus']
  sentResponseStatus: InviteAnswer | null
  canRespond: boolean
  responsePending: boolean
  changedSinceMail: boolean
  calendarEvent: InvitationCalendarEvent | null
}

type ResponsePresentation = {
  cancelled: boolean
  unavailableReason: string | null
  status: RsvpStatus | 'delegated' | null
  sentStatus: InviteAnswer | null
  recordedCalendarStatus: RsvpStatus | null
  targetResponseStatus: MailInvitation['targetResponseStatus']
  targetKey: string | null
  canRespond: boolean
  pending: boolean
}

export function projectMailInvitation({
  details,
  bindingRevision,
  joinOnly,
  calendar,
  calendarEvent,
  response,
  navigation,
}: InvitationCardSource & {
  response: ResponsePresentation
  navigation: InvitationNavigation
}): MailInvitation {
  const calendarLinksOnly = navigation.kind === 'series' || navigation.kind === 'calendar'
  const verifiedLinks = calendarLinksOnly ? navigation.links : undefined
  const htmlLink = verifiedLinks?.htmlLink ?? calendar?.htmlLink
  return {
    ...details,
    title:
      (calendar?.supersedesMail
        ? calendar.title?.trim()
        : calendar?.title?.trim() || details.title) || '(no title)',
    start: calendar?.start ?? details.start,
    end: calendar?.end ?? details.end,
    allDay: calendar?.start ? calendar.allDay : details.allDay,
    location: calendar?.supersedesMail
      ? (calendar.location ?? null)
      : (calendar?.location ?? details.location),
    ...(navigation.kind === 'withheld'
      ? {
          conferenceUrl: null,
          conferenceLinkSource: null,
          htmlLink: null,
          htmlLinkSource: null,
        }
      : {
          conferenceUrl: calendarLinksOnly
            ? (verifiedLinks?.conferenceUrl ?? null)
            : calendar?.supersedesMail
              ? (calendar.conferenceUrl ?? null)
              : (calendar?.conferenceUrl ?? details.conferenceUrl),
          conferenceLinkSource: calendarLinksOnly
            ? (verifiedLinks?.conferenceLinkSource ?? null)
            : calendar?.supersedesMail
              ? calendar.conferenceUrl
                ? calendar.conferenceLinkSource
                : null
              : calendar?.conferenceUrl
                ? calendar.conferenceLinkSource
                : details.conferenceLinkSource,
          htmlLink: htmlLink ?? (calendarLinksOnly ? null : details.htmlLink),
          htmlLinkSource: htmlLink
            ? ('calendar' as const)
            : calendarLinksOnly
              ? null
              : details.htmlLinkSource,
        }),
    bindingRevision,
    kind: joinOnly ? 'meeting' : 'invitation',
    scope:
      details.identity.recurrenceId !== null
        ? 'occurrence'
        : details.recurring
          ? 'series'
          : 'single',
    cancelled: response.cancelled,
    unavailableReason: response.unavailableReason,
    responseTargetKey: response.targetKey,
    targetResponseStatus: response.targetResponseStatus,
    responseStatus: response.status,
    recordedResponseStatus: response.recordedCalendarStatus,
    sentResponseStatus: response.sentStatus,
    canRespond: response.canRespond,
    responsePending: response.pending,
    changedSinceMail: calendar?.supersedesMail === true && !response.cancelled,
    calendarEvent: response.canRespond || response.cancelled ? null : (calendarEvent ?? null),
  }
}
