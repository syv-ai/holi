import type { DemoEvent, Person } from './google-fixtures'

const ROMANCE_STANDARD_TIME = [
  'BEGIN:VTIMEZONE',
  'TZID:Romance Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T030000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
]

const text = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')

const utc = (date: Date) =>
  date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

function paris(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  )
  return `${parts.year}${parts.month}${parts.day}T${parts.hour}${parts.minute}${parts.second}`
}

const calendar = (lines: string[]) => [...lines, ''].join('\r\n')

export function googleInvite(event: DemoEvent, stamp: Date, attendees: Person[]): string {
  const organizer = event.organizer!
  return calendar([
    'BEGIN:VCALENDAR',
    'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `DTSTART:${utc(event.start)}`,
    `DTEND:${utc(event.end)}`,
    `DTSTAMP:${utc(stamp)}`,
    `ORGANIZER;CN=${organizer.name}:mailto:${organizer.email}`,
    `UID:${event.iCalUID}`,
    ...[organizer, ...attendees].map(
      (person) =>
        `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=${
          person === organizer ? 'ACCEPTED' : 'NEEDS-ACTION'
        };RSVP=TRUE;CN=${person.name};X-NUM-GUESTS=0:mailto:${person.email}`,
    ),
    ...(event.meet ? [`X-GOOGLE-CONFERENCE:${event.meet}`] : []),
    `DESCRIPTION:${text(event.description ?? '')}`,
    ...(event.location ? [`LOCATION:${text(event.location)}`] : []),
    `SEQUENCE:${event.sequence ?? 0}`,
    'STATUS:CONFIRMED',
    `SUMMARY:${text(event.summary)}`,
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ])
}

export function teamsInvite(
  event: DemoEvent,
  stamp: Date,
  attendees: Person[],
  teams: string,
): string {
  const organizer = event.organizer!
  return calendar([
    'BEGIN:VCALENDAR',
    'METHOD:REQUEST',
    'PRODID:Microsoft Exchange Server 2010',
    'VERSION:2.0',
    ...ROMANCE_STANDARD_TIME,
    'BEGIN:VEVENT',
    `ORGANIZER;CN=${organizer.name}:mailto:${organizer.email}`,
    ...attendees.map(
      (person) =>
        `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=${person.name}:mailto:${person.email}`,
    ),
    `DESCRIPTION;LANGUAGE=en-US:${text(event.description ?? '')}`,
    `UID:${event.iCalUID}`,
    `SUMMARY;LANGUAGE=en-US:${text(event.summary)}`,
    `DTSTART;TZID=Romance Standard Time:${paris(event.start)}`,
    `DTEND;TZID=Romance Standard Time:${paris(event.end)}`,
    'CLASS:PUBLIC',
    'PRIORITY:5',
    `DTSTAMP:${utc(stamp)}`,
    'TRANSP:OPAQUE',
    'STATUS:CONFIRMED',
    `SEQUENCE:${event.sequence ?? 0}`,
    `LOCATION;LANGUAGE=en-US:${text(event.location ?? '')}`,
    `X-MICROSOFT-CDO-APPT-SEQUENCE:${event.sequence ?? 0}`,
    'X-MICROSOFT-CDO-BUSYSTATUS:TENTATIVE',
    'X-MICROSOFT-CDO-INTENDEDSTATUS:BUSY',
    'X-MICROSOFT-CDO-ALLDAYEVENT:FALSE',
    'X-MICROSOFT-CDO-IMPORTANCE:1',
    'X-MICROSOFT-CDO-INSTTYPE:0',
    `X-MICROSOFT-SKYPETEAMSMEETINGURL:${teams}`,
    'X-MICROSOFT-DONOTFORWARDMEETING:FALSE',
    'X-MICROSOFT-DISALLOW-COUNTER:FALSE',
    'X-MICROSOFT-ISRESPONSEREQUESTED:TRUE',
    'BEGIN:VALARM',
    'DESCRIPTION:REMINDER',
    'TRIGGER;RELATED=START:-PT15M',
    'ACTION:DISPLAY',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ])
}
