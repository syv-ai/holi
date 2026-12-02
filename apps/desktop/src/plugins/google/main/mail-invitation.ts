import { createHash } from 'node:crypto'
import ICAL from 'ical.js'
import {
  conferenceUrlIn,
  googleEventUrl,
  httpsLink,
  providerConferenceUrl,
} from '../shared/meeting-links'
import type { InviteAnswer } from './calendar'
import {
  CalendarPartError,
  malformed,
  openCalendarPart,
  type CalendarTimes,
} from './mail-invitation-zones'

export type MailInvitationIdentity = {
  /** Gmail parent locator, not part of the iTIP revision. */
  messageId: string
  uid: string
  sequence: number
  dtstamp: string | null
  /** Event material and guest membership, independent of RSVP/PARTSTAT. */
  materialKey: string | null
  /** Original occurrence: a date, floating wall clock or ISO instant, never the moved start. */
  recurrenceId: string | null
}

type LinkSource = 'mail' | 'provider' | 'calendar' | null

type MailInvitationDetails = {
  identity: MailInvitationIdentity
  title: string
  start: string | null
  end: string | null
  allDay: boolean
  /** Start/end are local ISO wall clocks, without a timezone. */
  floating: boolean
  /** An occurrence has a recurrenceId; a recurring event without one is the series. */
  recurring: boolean
  organizer: { email: string; name?: string } | null
  location: string | null
  conferenceUrl: string | null
  conferenceLinkSource: LinkSource
  htmlLink: string | null
  htmlLinkSource: LinkSource
  cancelled: boolean
  unavailableReason: string | null
}

type AttendeeState = {
  responseStatus: 'needsAction' | 'delegated' | InviteAnswer
  rsvp: boolean | null
}

type ExplicitFields = {
  title: boolean
  start: boolean
  end: boolean
  location: boolean
  conferenceUrl: boolean
  htmlLink: boolean
  recurrence: boolean
}

type TimeKind = 'date' | 'floating' | 'instant'

type Cancellation = {
  identity: MailInvitationIdentity
  organizer: MailInvitationDetails['organizer']
  recurrenceRange: 'THISANDFUTURE' | null
  /** Only STATUS:CANCELLED cancels the event for everyone. */
  eventCancelled: boolean
  /** Explicit calendar addresses, normalized; required for a removal. */
  attendees: string[]
}

type RevisionMaterial = {
  description: string | null
  status: string | null
  explicitFields: ExplicitFields
  attendees: string[]
  /** Canonical embedded exception material, including each original slot. */
  exceptionsKey: string
}

export type CalendarRevisionFields = {
  /** Organizer-supplied evidence, not a confirmation of the mailbox's answer. */
  attendeeStates: Record<string, AttendeeState>
  attendees: string[]
  /** Canonical RRULE/RDATE/EXDATE lines, without expanding or resolving a timezone. */
  recurrence: string[]
  recurrenceKind: TimeKind | null
  /** DTSTART in its original civil basis, including the zone of future recurrences. */
  recurrenceTimeBasis: ReturnType<CalendarTimes['recurrenceTimeBasis']>
  calendarRecurrenceZoneMatches: (zone: string | null) => boolean
}

/** A live VEVENT can describe a slot without being an independently invited occurrence. */
type EmbeddedOccurrence = {
  details: MailInvitationDetails
  recurrenceRange: Cancellation['recurrenceRange']
  revisionMaterial: RevisionMaterial
  fields: CalendarRevisionFields | null
}

type ParsedInvitation = {
  /** EXPORT is a methodless calendar; it and PUBLISH are join-only. */
  method: 'REQUEST' | 'CANCEL' | 'PUBLISH' | 'EXPORT' | null
  /** Organizer-free calendar export: identity for navigation, never an iTIP revision. */
  navigationOnly?: true
  /** Scope of the representative event. Use cancellations for cancellation evidence. */
  recurrenceRange: Cancellation['recurrenceRange']
  /** One entry per validated cancellation scope; the caller must verify the organizer. */
  cancellations: Cancellation[]
  /** Identified cancellation intent with unusable interval material. Negative evidence only. */
  unusableCancellations: Cancellation[]
  /** Internal navigation evidence, never a card or a reply target. */
  embeddedOccurrences: EmbeddedOccurrence[]
  details: MailInvitationDetails
  /** Material from a strictly parsed revision, even when it cannot authorize an RSVP. */
  revisionMaterial: RevisionMaterial | null
  /** Never crosses the capability seam. Also supplies matching data for join-only mail. */
  request:
    | (CalendarRevisionFields & {
        /** Blocks only an email REPLY; Calendar may still answer the invitation. */
        replyUnavailableReason: string | null
        /** Throws for join-only mail or when an email REPLY cannot represent the occurrence. */
        reply: (email: string, answer: InviteAnswer) => string
      })
    | null
}

/** Only a single SMTP address, not a header address list or a mailto query. */
function mailbox(value: unknown): string | null {
  if (typeof value !== 'string' || !/^mailto:/i.test(value)) return null
  const email = value.slice(7)
  return /^[\w.!#$&'*+\-/=^`{|}~]+@[a-z\d-]+(?:\.[a-z\d-]+)*$/i.test(email)
    ? email.toLowerCase()
    : null
}

function methodOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().toUpperCase() : undefined
}

function single(entry: ICAL.Component, key: string): ICAL.Property | null {
  const items = entry.getAllProperties(key)
  if (items.length > 1) throw new CalendarPartError('Invitation has ambiguous calendar fields')
  return items[0] ?? null
}

function timeKind(value: string): TimeKind {
  return value.length === 10 ? 'date' : value.endsWith('Z') ? 'instant' : 'floating'
}

function eventTime(property: ICAL.Property | null): ICAL.Time | null {
  if (!property) return null
  if (property.type !== 'date' && property.type !== 'date-time') malformed()
  const value = property.getFirstValue()
  if (!(value instanceof ICAL.Time) || value.isDate !== (property.type === 'date')) malformed()
  return value
}

function identityOf(
  messageId: string,
  event: ICAL.Component,
  resolveTime: CalendarTimes['resolveTime'],
): MailInvitationIdentity {
  const uidProperty = single(event, 'uid')
  const uid = uidProperty?.getFirstValue()
  if (uidProperty?.type !== 'text' || typeof uid !== 'string' || !uid.trim())
    throw new CalendarPartError('Invitation has no usable UID')
  const sequence = single(event, 'sequence')?.getFirstValue() ?? 0
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0)
    throw new CalendarPartError('Invitation has an invalid sequence')
  const recurrence = single(event, 'recurrence-id')
  const occurrence = eventTime(recurrence)
  const stamp = single(event, 'dtstamp')
  const dtstamp = eventTime(stamp)
  if (dtstamp && (dtstamp.isDate || dtstamp.zone !== ICAL.Timezone.utcTimezone)) malformed()
  return {
    messageId,
    uid,
    sequence,
    materialKey: null,
    dtstamp: dtstamp ? resolveTime(dtstamp, stamp) : null,
    recurrenceId: occurrence ? resolveTime(occurrence, recurrence) : null,
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function attendeeState(property: ICAL.Property): AttendeeState {
  const partstat = property.getParameter('partstat')
  const rsvp = property.getParameter('rsvp')
  const status = methodOf(partstat)
  const flag = methodOf(rsvp)
  if (rsvp !== undefined && flag !== 'TRUE' && flag !== 'FALSE') malformed()
  const responseStatus =
    partstat === undefined || status === 'NEEDS-ACTION'
      ? 'needsAction'
      : status === 'DELEGATED'
        ? 'delegated'
        : (Object.keys(PARTSTAT) as InviteAnswer[]).find((answer) => PARTSTAT[answer] === status)
  // An unknown explicit response is not evidence of needsAction.
  if (!responseStatus) malformed()
  return { responseStatus, rsvp: rsvp === undefined ? null : flag === 'TRUE' }
}

function calendarAddress(property: ICAL.Property | null | undefined): string | null {
  return property?.type === 'cal-address' ? mailbox(property.getFirstValue()) : null
}

function attendeeEvidence(entry: ICAL.Component) {
  const states = new Map<string, AttendeeState>()
  for (const property of entry.getAllProperties('attendee')) {
    const email = calendarAddress(property)
    if (!email) continue
    const state = attendeeState(property)
    const previous = states.get(email)
    if (
      previous &&
      (previous.responseStatus !== state.responseStatus || previous.rsvp !== state.rsvp)
    )
      throw new CalendarPartError('Invitation has conflicting attendee responses')
    states.set(email, state)
  }
  const attendees = [...states.keys()].sort()
  return {
    attendees,
    attendeeStates: Object.fromEntries(attendees.map((email) => [email, states.get(email)!])),
  }
}

function eventStatus(
  entry: ICAL.Component,
): 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED' | 'INVALID' | null {
  const properties = entry.getAllProperties('status')
  if (!properties.length) return null
  const [property] = properties
  if (properties.length !== 1 || property?.type !== 'text') return 'INVALID'
  const values = property.getValues()
  const status = typeof values[0] === 'string' ? values[0].toUpperCase() : null
  return values.length === 1 &&
    (status === 'CONFIRMED' || status === 'TENTATIVE' || status === 'CANCELLED')
    ? status
    : 'INVALID'
}

type IntervalWire = ReturnType<typeof openCalendarPart>['intervals'][number]

function eventInterval(
  entry: ICAL.Component,
  { resolveTime, recurrenceTimeBasis: timeBasis }: CalendarTimes,
  recurrence: ICAL.Property | null,
) {
  const startProperty = single(entry, 'dtstart')
  const endProperty = single(entry, 'dtend')
  const duration = single(entry, 'duration')
  if ((endProperty && duration) || (duration && (!startProperty || duration.type !== 'duration')))
    malformed()
  const startTime = eventTime(startProperty)
  const endTime = eventTime(endProperty)
  if (endTime && (!startTime || startTime.isDate !== endTime.isDate)) malformed()
  const start = startTime ? resolveTime(startTime, startProperty) : null
  const recurrenceTimeBasis = startTime ? timeBasis(startTime, startProperty) : null
  let end = endTime ? resolveTime(endTime, endProperty) : start
  if (start && end && timeKind(start) !== timeKind(end)) malformed()
  if (startTime && !endTime && (duration || startTime.isDate)) {
    const next = startTime.clone()
    const length = duration?.getFirstValue() ?? ICAL.Duration.fromSeconds(86400)
    if (
      !(length instanceof ICAL.Duration) ||
      length.isNegative ||
      (next.isDate && (length.hours || length.minutes || length.seconds))
    )
      malformed()
    // Calendar days are nominal (a DST change can move the offset). Add
    // sub-day units to the instant when known, or to the wall clock otherwise.
    next.day += length.weeks * 7 + length.days
    const seconds = length.hours * 3600 + length.minutes * 60 + length.seconds
    if (!next.isDate && start && timeKind(start) === 'floating') {
      next.second += seconds
      end = resolveTime(next, startProperty)
    } else {
      end = resolveTime(next, startProperty)
      if (!next.isDate) end = new Date(Date.parse(end) + seconds * 1000).toISOString()
    }
  }
  if (recurrence && startTime && startTime.isDate !== (recurrence.type === 'date')) malformed()
  // A timed event without an explicit end may end at its start. A CANCEL
  // can omit DTSTART too, but supplied interval fields must be coherent.
  const valid = !(endProperty || duration) || (start !== null && end !== null && end > start)
  return { start, end, recurrenceTimeBasis, allDay: startTime?.isDate ?? false, valid }
}

function eventMaterial(
  entry: ICAL.Component,
  times: CalendarTimes,
  wire: IntervalWire,
  hasExceptions: boolean,
) {
  const status = eventStatus(entry)
  const summary = single(entry, 'summary')
  const locationProperty = single(entry, 'location')
  const urlProperty = single(entry, 'url')
  const conferenceProperties = entry.getAllProperties('conference')
  const title = text(summary?.getFirstValue()) ?? 'Meeting invitation'
  const location = text(locationProperty?.getFirstValue()) ?? null
  const description = text(single(entry, 'description')?.getFirstValue())
  const htmlLink = httpsLink(urlProperty?.getFirstValue())
  const urlConference = htmlLink ? providerConferenceUrl(htmlLink) : null
  const htmlLinkSource: LinkSource = !htmlLink
    ? null
    : urlConference || googleEventUrl(htmlLink)
      ? 'provider'
      : 'mail'
  // RFC 7986 permits multiple access points, including telephone dial-in.
  // Rank recognized video links first and break ties independently of wire order.
  const conferenceLinks = conferenceProperties
    .flatMap((property) => httpsLink(property.getFirstValue()) ?? [])
    .sort()
  const providerLink =
    conferenceLinks.map(providerConferenceUrl).find((link) => link !== null) ??
    urlConference ??
    conferenceUrlIn(description ?? '') ??
    conferenceUrlIn(location ?? '')
  const conferenceUrl = providerLink ?? conferenceLinks[0] ?? null
  const conferenceLinkSource: LinkSource = providerLink ? 'provider' : conferenceUrl ? 'mail' : null
  const organizerProperty = single(entry, 'organizer')
  const email = calendarAddress(organizerProperty)
  const name = text(organizerProperty?.getParameter('cn'))
  const organizer = email ? { email, ...(name ? { name } : {}) } : null
  const { attendees, attendeeStates } = attendeeEvidence(entry)
  const recurrence = single(entry, 'recurrence-id')
  let interval: ReturnType<typeof eventInterval> | null = null
  if (!wire.invalid) {
    try {
      interval = eventInterval(entry, times, recurrence)
    } catch (error) {
      if (!(error instanceof CalendarPartError)) throw error
    }
  }
  const invalidInterval = interval?.valid !== true
  const start = interval?.start ?? null
  const end = interval?.end ?? null
  const recurrenceTimeBasis = interval?.recurrenceTimeBasis ?? null
  const rangeParam = recurrence?.getParameter('range')
  const range = typeof rangeParam === 'string' ? rangeParam.toUpperCase() : undefined
  if (rangeParam !== undefined && range !== 'THISANDFUTURE') malformed()
  const recurrenceRange: ParsedInvitation['recurrenceRange'] =
    range === 'THISANDFUTURE' ? range : null
  const rules = recurrenceLines(entry)
  const referencedZoneKeys = times.recurrenceZoneKeys(entry)
  const details = {
    title,
    location,
    htmlLink,
    htmlLinkSource,
    conferenceUrl,
    conferenceLinkSource,
    organizer,
    start,
    end,
    allDay: interval?.allDay ?? false,
    floating: start !== null && timeKind(start) === 'floating',
    recurring: hasExceptions || recurrence !== null || rules.length > 0,
  }
  const explicitFields: ExplicitFields = {
    title: summary !== null,
    start: wire.fields.some(({ name }) => name === 'DTSTART'),
    end: wire.fields.some(({ name }) => name === 'DTEND' || name === 'DURATION'),
    location: locationProperty !== null,
    conferenceUrl: conferenceProperties.length > 0 || conferenceUrl !== null,
    htmlLink: urlProperty !== null,
    recurrence: rules.length > 0,
  }
  // PARTSTAT/RSVP only inform continuity for the connected mailbox. They must
  // not change the event's material, even on an embedded occurrence exception.
  return {
    material: {
      details,
      explicitFields,
      attendees,
      description: description ?? null,
      status,
      // Distinguish invalid wire material from valid absence and from another
      // malformed rendition. Never hash a normalized substitute for it.
      ...(invalidInterval
        ? {
            invalidInterval: createHash('sha256')
              .update(JSON.stringify(wire.fields.map(({ line }) => line)))
              .digest('hex'),
          }
        : {}),
      recurrenceRange,
      rules,
      ...(referencedZoneKeys.length ? { referencedZoneKeys } : {}),
      // A single moved instance has no future schedule of its own.
      ...((hasExceptions || rules.length > 0 || recurrenceRange) && recurrenceTimeBasis
        ? { recurrenceTimeBasis }
        : {}),
    },
    recurrenceTimeBasis,
    attendeeStates,
    invalidInterval,
  }
}

function orderedFields<T>(fields: Record<string, T>): [string, T][] {
  return Object.keys(fields)
    .sort()
    .map((key) => [key, fields[key]!])
}

function recurrenceLines(entry: ICAL.Component): string[] {
  const lines: string[] = []
  for (const property of entry.getAllProperties('rrule')) {
    const [, params, type, rawRule] = property.toJSON() as [
      string,
      Record<string, unknown>,
      string,
      Record<string, unknown>,
    ]
    if (type !== 'recur' || !rawRule?.freq) malformed()
    const rule: Record<string, unknown> = { freq: rawRule.freq }
    for (const [key, value] of orderedFields(rawRule)) {
      if (
        key === 'freq' ||
        (key === 'interval' && value === 1) ||
        (key === 'wkst' && value === ICAL.Time.MONDAY)
      )
        continue
      if (key === 'byday') {
        const days = Array.isArray(value) ? value : [value]
        rule[key] = [...new Set(days.map((day: string) => day.replace(/^\+/, '')))].sort()
      } else {
        rule[key] = Array.isArray(value) ? [...value].sort() : value
      }
    }
    lines.push(
      new ICAL.Property([
        'rrule',
        Object.fromEntries(orderedFields(params)),
        type,
        rule,
      ]).toICALString(),
    )
  }

  // A list may be delivered on one line or split across properties. Combine
  // only identical parameter and value types; keep the sender's TZID and values.
  const dateLists = new Map<
    string,
    { head: [string, Record<string, unknown>, string]; values: Map<string, unknown> }
  >()
  for (const name of ['rdate', 'exdate']) {
    for (const property of entry.getAllProperties(name)) {
      const [, params, type, ...values] = property.toJSON() as [
        string,
        Record<string, unknown>,
        string,
        ...unknown[],
      ]
      const head = [name, Object.fromEntries(orderedFields(params)), type] satisfies [
        string,
        Record<string, unknown>,
        string,
      ]
      const key = JSON.stringify(head)
      const group = dateLists.get(key) ?? { head, values: new Map<string, unknown>() }
      for (const value of values) group.values.set(JSON.stringify(value), value)
      dateLists.set(key, group)
    }
  }
  for (const { head, values } of dateLists.values()) {
    const dates = [...values.keys()].sort().map((key) => values.get(key))
    lines.push(new ICAL.Property([...head, ...dates]).toICALString())
  }
  return lines.sort()
}

function materialKey(
  method: NonNullable<ParsedInvitation['method']>,
  identity: MailInvitationIdentity,
  material: ReturnType<typeof eventMaterial>['material'],
  exceptions: string[] = [],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        method,
        cancelled: method === 'CANCEL' || material.status === 'CANCELLED',
        occurrence: identity.recurrenceId,
        ...material,
        exceptions,
      }),
    )
    .digest('hex')
}

/** Inspect only calendar MIME payloads, not prose or a quoted earlier email. */
export function parseMailInvitation(
  messageId: string,
  source: string,
  mimeMethod: string | undefined,
): ParsedInvitation | null {
  const hint = methodOf(mimeMethod)
  let method: ParsedInvitation['method'] = null
  let recurrenceRange: ParsedInvitation['recurrenceRange'] = null
  let revisionMaterial: ParsedInvitation['revisionMaterial'] = null
  const embeddedOccurrences: EmbeddedOccurrence[] = []
  const unusableCancellations: Cancellation[] = []
  const details: MailInvitationDetails = {
    identity: {
      messageId,
      uid: '',
      sequence: 0,
      recurrenceId: null,
      dtstamp: null,
      materialKey: null,
    },
    title: 'Meeting invitation',
    start: null,
    end: null,
    allDay: false,
    floating: false,
    recurring: false,
    organizer: null,
    location: null,
    conferenceUrl: null,
    conferenceLinkSource: null,
    htmlLink: null,
    htmlLinkSource: null,
    cancelled: false,
    unavailableReason: null,
  }
  const unavailable = (reason: string, cancellations: Cancellation[] = []): ParsedInvitation => {
    details.unavailableReason = reason
    return {
      method,
      recurrenceRange,
      cancellations,
      unusableCancellations,
      embeddedOccurrences,
      details,
      revisionMaterial,
      request: null,
    }
  }

  try {
    const { calendar, intervals, resolveTimes } = openCalendarPart(source)
    const payload = single(calendar, 'method')
    const parsed = payload?.type === 'text' ? methodOf(payload.getFirstValue()) : undefined
    const known = (name: string | undefined): name is 'REQUEST' | 'CANCEL' | 'PUBLISH' =>
      name === 'REQUEST' || name === 'CANCEL' || name === 'PUBLISH'
    // Only the absence of both declarations is a methodless export. A bad
    // declaration cannot be treated as an export, and a REPLY is not a card.
    if (!payload && mimeMethod === undefined) method = 'EXPORT'
    else if (known(parsed) && (mimeMethod === undefined || hint === parsed)) method = parsed
    else if (known(parsed) || known(hint) || (!parsed && !hint))
      return unavailable('Calendar invitation has a missing or inconsistent method')
    else return null
    const times = resolveTimes()
    const events = calendar.getAllSubcomponents('vevent')
    if (events.length !== intervals.length) malformed()
    const parts = events.map((entry, index) => {
      const identity = identityOf(messageId, entry, times.resolveTime)
      return {
        entry,
        identity,
        ...eventMaterial(
          entry,
          times,
          intervals[index]!,
          method !== 'CANCEL' && events.length > 1 && identity.recurrenceId === null,
        ),
      }
    })
    const master = parts.find(({ identity }) => identity.recurrenceId === null)
    const representative = master ?? parts[0]
    if (
      !representative ||
      (method !== 'CANCEL' && parts.length > 1 && !master) ||
      parts.some(({ identity }) => identity.uid !== representative.identity.uid) ||
      new Set(parts.map(({ identity }) => identity.recurrenceId)).size !== parts.length
    )
      return unavailable('Invitation does not describe an unambiguous event or series')

    const { identity, material, attendeeStates, recurrenceTimeBasis } = representative
    const { organizer, start, end } = material.details
    const siblings = parts.filter((part) => part !== representative)
    const cancellations: Cancellation[] = []
    const intervalReason = 'Invitation has no usable start or end time'
    const eventMethod = method
    const retainOccurrence = (
      part: (typeof parts)[number],
      fields: CalendarRevisionFields | null,
    ) => {
      const { description, status, explicitFields, attendees, recurrenceRange } = part.material
      embeddedOccurrences.push({
        details: {
          ...part.material.details,
          identity: {
            ...part.identity,
            materialKey: materialKey(eventMethod, part.identity, part.material),
          },
          cancelled: false,
          unavailableReason: fields
            ? null
            : part.invalidInterval
              ? intervalReason
              : 'Calendar cannot verify this embedded occurrence',
        },
        revisionMaterial: { description, status, explicitFields, attendees, exceptionsKey: '[]' },
        fields,
        recurrenceRange,
      })
    }
    if (method === 'CANCEL') {
      if (!organizer) malformed()
      // A CANCEL may name several occurrences with no master and no DTSTART.
      // Prove every scope before reporting any cancellation evidence.
      const scopes = parts.map((part): Cancellation => {
        const sender = part.material.details.organizer
        if (!sender || sender.email !== organizer.email) malformed()
        if (!part.identity.dtstamp || !part.entry.hasProperty('sequence')) malformed()
        const { status, attendees } = part.material
        const eventCancelled = status === 'CANCELLED'
        // Only an absent STATUS can describe removal of the named attendees.
        if (!eventCancelled && (status || !attendees.length)) malformed()
        part.identity.materialKey = materialKey('CANCEL', part.identity, part.material)
        return {
          identity: part.identity,
          organizer: sender,
          recurrenceRange: part.material.recurrenceRange,
          eventCancelled,
          attendees,
        }
      })
      recurrenceRange = material.recurrenceRange
      Object.assign(details, material.details, { identity })
      if (parts.some((part) => part.invalidInterval)) {
        unusableCancellations.push(...scopes)
        for (const part of siblings) retainOccurrence(part, null)
        return unavailable(intervalReason)
      }
      details.cancelled = true
      return unavailable('This invitation was cancelled', scopes)
    }

    const organizerFree =
      (method === 'EXPORT' || method === 'PUBLISH') &&
      parts.every(({ entry }) => !entry.hasProperty('organizer'))
    const unstampedRequest =
      method === 'REQUEST' && parts.some(({ identity }) => identity.dtstamp === null)
    for (const part of siblings) {
      const ownOrganizer = part.material.details.organizer
      // An explicitly malformed or different organizer cannot inherit the master.
      if (
        part.entry.hasProperty('organizer') &&
        (!ownOrganizer || ownOrganizer.email !== organizer?.email)
      )
        malformed()
      const occurrence = part.identity.recurrenceId!
      if (
        part.material.status !== 'CANCELLED' ||
        part.invalidInterval ||
        representative.invalidInterval
      ) {
        const { details, status, attendees, rules, recurrenceRange } = part.material
        const kind = timeKind(occurrence)
        const basis = part.recurrenceTimeBasis
        const complete =
          ownOrganizer &&
          !representative.invalidInterval &&
          start &&
          kind === timeKind(start) &&
          kind !== 'floating' &&
          basis &&
          details.start &&
          details.end &&
          timeKind(details.start) === kind &&
          !recurrenceRange &&
          !rules.length &&
          (status === null || status === 'CONFIRMED' || status === 'TENTATIVE') &&
          (method !== 'REQUEST' || part.identity.dtstamp !== null)
        retainOccurrence(
          part,
          complete
            ? {
                attendees,
                attendeeStates: part.attendeeStates,
                recurrence: rules,
                recurrenceKind: kind,
                recurrenceTimeBasis: basis,
                calendarRecurrenceZoneMatches: times.checkRecurrenceZones(basis, [part.entry]),
              }
            : null,
        )
        continue
      }
      if (unstampedRequest) continue
      if (organizerFree) {
        // A slot named by this export cannot verify a cancellation or a
        // reinstatement. Retain the original slot so Join cannot use it blindly.
        retainOccurrence(part, null)
        continue
      }
      if (
        !organizer ||
        !start ||
        !end ||
        end < start ||
        !occurrence ||
        timeKind(occurrence) !== timeKind(start) ||
        !part.identity.dtstamp
      )
        malformed()
      const sender = ownOrganizer ?? organizer
      const cancellation = { ...part.identity }
      cancellation.materialKey = materialKey('CANCEL', cancellation, {
        ...part.material,
        details: { ...part.material.details, organizer: sender },
      })
      cancellations.push({
        identity: cancellation,
        organizer: sender,
        recurrenceRange: part.material.recurrenceRange,
        eventCancelled: true,
        attendees: part.material.attendees,
      })
    }
    const exceptions = siblings
      .map(({ identity, material }) =>
        JSON.stringify({ recurrenceId: identity.recurrenceId, ...material }),
      )
      .sort()
    identity.materialKey = materialKey(method, identity, material, exceptions)
    recurrenceRange = material.recurrenceRange
    Object.assign(details, material.details, { identity })
    revisionMaterial = {
      description: material.description,
      status: material.status,
      explicitFields: material.explicitFields,
      attendees: material.attendees,
      exceptionsKey: JSON.stringify(exceptions),
    }
    // Keep an unstamped REQUEST in revision selection, but neither authorize
    // an RSVP nor derive cancellations from that malformed delivery.
    if (unstampedRequest) return unavailable('Invitation has no usable revision timestamp')
    if (material.status === 'INVALID') {
      // Keep the organizer and ordering identity, but nothing in this
      // malformed delivery can anchor a reply or promote an embedded row.
      embeddedOccurrences.length = 0
      return unavailable('Invitation has an invalid event status')
    }
    const invalidCancelledSeries =
      material.status === 'CANCELLED' && siblings.some((part) => part.invalidInterval)
    if (method === 'REQUEST' && organizer) {
      for (const part of parts) {
        if (
          part.material.status === 'CANCELLED' &&
          (part.invalidInterval || representative.invalidInterval || invalidCancelledSeries)
        ) {
          unusableCancellations.push({
            identity: part.identity,
            organizer,
            recurrenceRange: part.material.recurrenceRange,
            eventCancelled: true,
            attendees: part.material.attendees,
          })
        }
      }
    }
    if (representative.invalidInterval || invalidCancelledSeries) return unavailable(intervalReason)
    if (material.status === 'CANCELLED') {
      // Revision selection can use this valid status for coverage once it
      // authenticates the organizer. It is not a reply parent.
      details.cancelled = true
      return unavailable('This invitation was cancelled', cancellations)
    }
    if (!organizer && !organizerFree)
      return unavailable('Invitation has no usable organizer address')
    // Retain the parsed identity and material so this REQUEST still takes
    // part in ordering and cannot revive an earlier writable revision.
    if (
      !start ||
      !end ||
      !recurrenceTimeBasis ||
      siblings.some((part) => part.invalidInterval && part.material.status !== 'CANCELLED')
    )
      return unavailable(intervalReason)
    if (recurrenceRange) return unavailable('This invitation changes multiple occurrences')
    if (organizerFree) {
      // The source hash distinguishes this delivery for MIME alternatives and
      // reader identity. Neither it nor the provider row enters RSVP history.
      if (
        details.floating ||
        parts.some(
          ({ invalidInterval, identity: { recurrenceId } }) =>
            invalidInterval ||
            (recurrenceId !== null && timeKind(recurrenceId) !== timeKind(start)),
        )
      )
        return unavailable('Calendar cannot verify this meeting time')
      details.unavailableReason = 'This calendar mail is join-only'
      return {
        method,
        navigationOnly: true,
        recurrenceRange,
        cancellations: [],
        unusableCancellations: [],
        embeddedOccurrences,
        details,
        revisionMaterial: null,
        request: null,
      }
    }
    if (!organizer) malformed()
    const replyUnavailableReason = method === 'REQUEST' ? null : 'This calendar mail is join-only'
    const replyTimes = times.replyTimes([
      representative.entry.getFirstProperty('dtstart'),
      representative.entry.getFirstProperty('recurrence-id'),
    ])
    return {
      method,
      recurrenceRange,
      cancellations,
      unusableCancellations,
      embeddedOccurrences,
      details,
      revisionMaterial,
      request: {
        attendees: material.attendees,
        attendeeStates,
        recurrence: material.rules,
        recurrenceKind: identity.recurrenceId ? timeKind(identity.recurrenceId) : null,
        recurrenceTimeBasis,
        calendarRecurrenceZoneMatches: times.checkRecurrenceZones(recurrenceTimeBasis, events),
        replyUnavailableReason: replyUnavailableReason ?? replyTimes.unavailableReason,
        reply: (attendee, answer) => {
          if (replyUnavailableReason) throw new CalendarPartError(replyUnavailableReason)
          return buildReply(identity, replyTimes, organizer.email, attendee, answer)
        },
      },
    }
  } catch (error) {
    return unavailable(
      error instanceof CalendarPartError
        ? error.message
        : 'Calendar invitation is malformed or unsupported',
    )
  }
}

/**
 * Every VEVENT of one calendar part, each read on its own with the invitation
 * rules. An invitation describes one event or series; a calendar someone
 * shares can hold several unrelated ones. Throws `CalendarPartError` when the
 * part cannot be read.
 */
export function readCalendarEvents(source: string, mimeMethod: string | undefined) {
  try {
    const { calendar, intervals, resolveTimes } = openCalendarPart(source)
    const declared = single(calendar, 'method')
    if (declared && declared.type !== 'text') malformed()
    const declaredMethod = methodOf(declared?.getFirstValue())
    const mimeDeclaration = methodOf(mimeMethod)
    if (
      (declaredMethod !== undefined && !/^(REQUEST|PUBLISH|CANCEL)$/.test(declaredMethod)) ||
      (mimeDeclaration !== undefined && !/^(REQUEST|PUBLISH|CANCEL)$/.test(mimeDeclaration)) ||
      (declaredMethod !== undefined &&
        mimeDeclaration !== undefined &&
        declaredMethod !== mimeDeclaration)
    )
      malformed()
    const method = declaredMethod ?? mimeDeclaration ?? null
    const times = resolveTimes()
    const entries = calendar.getAllSubcomponents('vevent')
    if (entries.length !== intervals.length) malformed()
    return {
      method,
      times,
      events: entries.map((entry, index) => {
        const { material, recurrenceTimeBasis, invalidInterval } = eventMaterial(
          entry,
          times,
          intervals[index]!,
          false,
        )
        return {
          entry,
          identity: identityOf('', entry, times.resolveTime),
          material,
          recurrenceTimeBasis,
          invalidInterval,
        }
      }),
    }
  } catch (error) {
    if (error instanceof CalendarPartError) throw error
    throw new CalendarPartError('Calendar event is malformed or unsupported')
  }
}

const PARTSTAT = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' } as const

function buildReply(
  identity: MailInvitationIdentity,
  times: ReturnType<CalendarTimes['replyTimes']>,
  organizer: string,
  email: string,
  answer: InviteAnswer,
): string {
  if (times.unavailableReason !== null) throw new CalendarPartError(times.unavailableReason)
  const calendar = new ICAL.Component('vcalendar')
  calendar.addPropertyWithValue('version', '2.0')
  calendar.addPropertyWithValue('prodid', '-//Holi//Mail invitation reply//EN')
  calendar.addPropertyWithValue('method', 'REPLY')
  const reply = new ICAL.Component('vevent')
  calendar.addSubcomponent(reply)
  reply.addPropertyWithValue('uid', identity.uid)
  reply.addPropertyWithValue('sequence', identity.sequence)
  reply.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
  reply.addPropertyWithValue('organizer', `mailto:${organizer}`)
  const attendee = reply.addPropertyWithValue('attendee', `mailto:${email}`)
  attendee.setParameter('partstat', PARTSTAT[answer])

  // The original RECURRENCE-ID names the organizer's slot, not the moved
  // DTSTART or the normalized instant used for Calendar lookup and Sent evidence.
  for (const property of times.properties) reply.addProperty(new ICAL.Property(property))
  return calendar
    .toString()
    .replace(/END:VCALENDAR$/, () => [...times.definitions, 'END:VCALENDAR', ''].join('\r\n'))
}

/** A sent iTIP reply can describe only this organizer, invite sequence and occurrence.
 * Its DTSTAMP belongs to the reply, not the original invitation. Null means
 * the body establishes non-relation; an unreadable body cannot do that. */
export function invitationReplyStatus(
  source: string,
  identity: Pick<MailInvitationIdentity, 'uid' | 'sequence' | 'recurrenceId'>,
  organizer: string,
  email: string,
  mimeMethod?: string,
): InviteAnswer | 'unresolved' | null {
  try {
    const { calendar: reply, intervals, resolveTimes } = openCalendarPart(source)
    if (intervals.some((interval) => interval.invalid)) return 'unresolved'
    const method = single(reply, 'method')
    if (method && method.type !== 'text') return 'unresolved'
    const declared = methodOf(method?.getFirstValue())
    if (mimeMethod !== undefined && mimeMethod !== declared) return 'unresolved'
    if (declared !== 'REPLY')
      return !method || (declared && /^[A-Z][A-Z0-9-]*$/.test(declared)) ? null : 'unresolved'
    const events = reply.getAllSubcomponents('vevent')
    if (events.length !== 1) return 'unresolved'
    const { resolveTime } = resolveTimes()
    const entry = events[0]!
    const sent = identityOf('', entry, resolveTime)
    if (
      sent.uid !== identity.uid ||
      sent.sequence !== identity.sequence ||
      sent.recurrenceId !== identity.recurrenceId
    )
      return null
    const recurrence = entry.getFirstProperty('recurrence-id')
    if (sent.dtstamp === null || recurrence?.getParameter('range') !== undefined)
      return 'unresolved'
    // Validate any supplied times even when no recurrence ID needs their zones.
    for (const key of ['dtstart', 'dtend']) {
      const property = single(entry, key)
      const time = eventTime(property)
      if (time && recurrence && property?.type !== recurrence.type) return 'unresolved'
      if (time) resolveTime(time, property)
    }
    const sender = calendarAddress(single(entry, 'organizer'))
    const attendees = entry.getAllProperties('attendee')
    const attendee = attendees.length === 1 ? calendarAddress(attendees[0]) : null
    if (!sender || !attendee) return 'unresolved'
    if (sender !== organizer || attendee !== email) return null
    const partstat = methodOf(attendees[0]!.getParameter('partstat'))
    return (
      (['accepted', 'tentative', 'declined'] as const).find(
        (answer) => PARTSTAT[answer] === partstat,
      ) ?? 'unresolved'
    )
  } catch {
    return 'unresolved'
  }
}
