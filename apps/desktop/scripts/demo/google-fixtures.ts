import { googleInvite, teamsInvite } from './google-ics'
import type { Header } from './google-mime'

export interface Person {
  name: string
  email: string
}

export interface DemoMessage {
  from: Person
  to: Person[]
  cc?: Person[]
  at: Date
  text: string
  html?: string
  unread?: boolean
  headers?: Header[]
  attachments?: { filename: string; mimeType: string; content: string }[]
  invitation?: string
}

interface DemoThread {
  subject: string
  labels: string[]
  messages: DemoMessage[]
}

export interface DemoEvent {
  id: string
  summary: string
  start: Date
  end: Date
  allDay?: boolean
  description?: string
  location?: string
  colorId?: string
  meet?: string
  teams?: string
  organizer?: Person
  guests?: Person[]
  response?: 'needsAction' | 'accepted' | 'tentative' | 'declined'
  iCalUID?: string
  sequence?: number
}

export interface DemoAccount extends Person {
  sub: string
  accessToken: string
  timeZone: string
  labels: string[]
  contacts: Person[]
  threads: DemoThread[]
  events: DemoEvent[]
}

const MONDAY = (() => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  today.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  return today
})()

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

function on(week: number, day: (typeof DAYS)[number], time: string): Date {
  const [hours, minutes] = time.split(':').map(Number)
  const date = new Date(MONDAY)
  date.setDate(date.getDate() + week * 7 + DAYS.indexOf(day))
  date.setHours(hours!, minutes!)
  return date
}

function ago(days: number, time: string): Date {
  const [hours, minutes] = time.split(':').map(Number)
  const date = new Date()
  date.setDate(date.getDate() - days)
  date.setHours(hours!, minutes!, 0, 0)
  return date > new Date() ? new Date(Date.now() - (days + 1) * 3_600_000) : date
}

const ADA: Person = { name: 'Ada Holm', email: 'ada@syv.ai' }
const GRACE: Person = { name: 'Grace Lind', email: 'grace@syv.ai' }
const NORA: Person = { name: 'Nora Hale', email: 'nora@acme.example' }
const LIAM: Person = { name: 'Liam Berg', email: 'liam@northwind.example' }
const OSKAR: Person = { name: 'Oskar Vik', email: 'oskar@birchwood.example' }
const SOFIE: Person = { name: 'Sofie Dahl', email: 'sofie@nordlys.example' }
const MIKKEL: Person = { name: 'Mikkel Lund', email: 'mikkel.lund@halvorsen.example' }
const BO: Person = { name: 'Bo Nygaard', email: 'bo.nygaard@halvorsen.example' }
const CARLA: Person = { name: 'Carla Mendes', email: 'carla.mendes@halvorsen.example' }
const PAPERLINE: Person = { name: 'Paperline', email: 'billing@paperline.example' }
const FIELDNOTES: Person = { name: 'Fieldnotes', email: 'hello@fieldnotes.example' }

const TEAMS_LINK =
  'https://teams.microsoft.com/l/meetup-join/19%3ameeting_ZTk0YjQ1NWQtNmYxOC00YjM1LTg0YzQtOWE4ZDJhN2MzZTE5%40thread.v2/0?context=%7b%22Tid%22%3a%224f6b2c1e-0d3a-4b8e-9c7f-1a2b3c4d5e6f%22%7d'

const ROADMAP_REVIEW: DemoEvent = {
  id: '3k9v2q7h1m4n8p0r5s6t7u8w9x',
  iCalUID: '3k9v2q7h1m4n8p0r5s6t7u8w9x@google.com',
  summary: 'Roadmap review',
  start: on(1, 'tue', '10:00'),
  end: on(1, 'tue', '10:30'),
  description:
    'Quarterly roadmap review.\n\nJoin with Google Meet: https://meet.google.com/qrs-tuvw-xyz',
  location: 'Northwind HQ, Room 4',
  meet: 'https://meet.google.com/qrs-tuvw-xyz',
  organizer: LIAM,
  guests: [],
}

const DELIVERY_PLAN: DemoEvent = {
  id: '040000008200e00074c5b7101a82e00800000000c0a9d8e7f66bdb0100000000',
  iCalUID:
    '040000008200E00074C5B7101A82E00800000000C0A9D8E7F66BDB01000000000000000010000000A1B2C3D4E5F60718293A4B5C6D7E8F90',
  summary: 'Q1 delivery plan',
  start: on(1, 'wed', '14:00'),
  end: on(1, 'wed', '15:00'),
  location: 'Microsoft Teams Meeting',
  description: [
    "Hi all, let's walk through the Q1 delivery plan.",
    '',
    '________________________________________________________________________________',
    'Microsoft Teams Need help?<https://aka.ms/JoinTeamsMeeting?omkt=en-US>',
    `Join the meeting now<${TEAMS_LINK}>`,
    'Meeting ID: 312 845 976 201',
    'Passcode: Qx7Lm2',
    '________________________________________________________________________________',
    '',
  ].join('\n'),
  teams: 'https://teams.microsoft.com/meet/312845976201?p=Qx7Lm2',
  organizer: MIKKEL,
  guests: [BO, CARLA],
}

const SUPPLIER_CHECK_IN: DemoEvent = {
  id: '040000008200e00074c5b7101a82e00800000000d1b0e9f8077cdb0100000000',
  iCalUID:
    '040000008200E00074C5B7101A82E00800000000D1B0E9F8077CDB01000000000000000010000000B2C3D4E5F60718293A4B5C6D7E8F9001',
  summary: 'Supplier check-in',
  start: on(1, 'thu', '15:00'),
  end: on(1, 'thu', '15:30'),
  location: 'Microsoft Teams Meeting',
  description: [
    'Monthly check-in on deliveries and open orders.',
    '',
    '________________________________________________________________________________',
    `Join the meeting now<${TEAMS_LINK}>`,
    '________________________________________________________________________________',
    '',
  ].join('\n'),
  organizer: CARLA,
  guests: [BO],
  sequence: 1,
}

const BUDGET_REVIEW: DemoEvent = {
  id: '040000008200e00074c5b7101a82e00800000000e2c1f0a9188ddb0100000000',
  iCalUID:
    '040000008200E00074C5B7101A82E00800000000E2C1F0A9188DDB01000000000000000010000000C3D4E5F60718293A4B5C6D7E8F900112',
  summary: 'Budget review',
  start: on(1, 'fri', '11:00'),
  end: on(1, 'fri', '11:45'),
  location: 'Microsoft Teams Meeting',
  description: [
    'Walk through the Q1 budget before it goes to the board.',
    '',
    '________________________________________________________________________________',
    `Join the meeting now<${TEAMS_LINK}>`,
    '________________________________________________________________________________',
    '',
  ].join('\n'),
  organizer: BO,
  guests: [CARLA],
}

const standups: DemoEvent[] = [0, 1].flatMap((week) =>
  (['mon', 'tue', 'wed', 'thu', 'fri'] as const).map((day) => ({
    id: `standup${week}${day}`,
    summary: 'Team standup',
    start: on(week, day, '09:15'),
    end: on(week, day, '09:30'),
    meet: 'https://meet.google.com/abc-defg-hij',
    guests: [GRACE],
  })),
)

export const ADA_GOOGLE: DemoAccount = {
  ...ADA,
  sub: 'demo-ada-holm',
  accessToken: 'holi-demo-google-ada',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  labels: ['Customers', 'Finance'],
  contacts: [GRACE, NORA, LIAM, OSKAR, SOFIE, MIKKEL],
  threads: [
    {
      subject: 'Proposal for the spring pilot',
      labels: ['CATEGORY_PERSONAL', 'IMPORTANT', 'Customers'],
      messages: [
        {
          from: NORA,
          to: [ADA],
          at: ago(0, '08:42'),
          unread: true,
          text: 'Hi Ada,\n\nAttached is the revised proposal for the spring pilot. We moved the start to March and trimmed the second phase, as we discussed.\n\nCould you look it over before Thursday?\n\nBest,\nNora',
          attachments: [
            {
              filename: 'acme-spring-pilot.pdf',
              mimeType: 'application/pdf',
              content: pdf('Spring pilot proposal'),
            },
          ],
        },
      ],
    },
    {
      subject: `Invitation: Roadmap review @ ${ROADMAP_REVIEW.start.toDateString()} (${ADA.email})`,
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: LIAM,
          to: [ADA],
          at: ago(0, '07:55'),
          unread: true,
          text: 'Liam Berg has invited you to Roadmap review.\n\nNorthwind HQ, Room 4\nJoin with Google Meet: https://meet.google.com/qrs-tuvw-xyz',
          invitation: googleInvite(ROADMAP_REVIEW, ago(0, '07:55'), [ADA]),
        },
      ],
    },
    {
      subject: 'Q1 delivery plan',
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: MIKKEL,
          to: [ADA, BO],
          at: ago(1, '10:15'),
          text: "Hi all, let's walk through the Q1 delivery plan.\n\nMicrosoft Teams meeting\nJoin the meeting now",
          invitation: teamsInvite(DELIVERY_PLAN, ago(1, '10:15'), [ADA, BO], TEAMS_LINK),
        },
        {
          from: MIKKEL,
          to: [ADA, BO, CARLA],
          at: ago(0, '08:41'),
          unread: true,
          text: "Hi all, let's walk through the Q1 delivery plan.\n\nMicrosoft Teams meeting\nJoin the meeting now",
          invitation: teamsInvite(DELIVERY_PLAN, ago(0, '08:41'), [ADA, BO, CARLA], TEAMS_LINK),
        },
      ],
    },
    {
      subject: 'Supplier check-in',
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: CARLA,
          to: [ADA, BO],
          at: ago(1, '16:20'),
          text: 'Monthly check-in on deliveries and open orders.\n\nMicrosoft Teams meeting\nJoin the meeting now',
          invitation: teamsInvite(
            {
              ...SUPPLIER_CHECK_IN,
              start: on(1, 'thu', '13:00'),
              end: on(1, 'thu', '13:30'),
              sequence: 0,
            },
            ago(1, '16:20'),
            [ADA, BO],
            TEAMS_LINK,
          ),
        },
      ],
    },
    {
      subject: 'Budget review',
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: BO,
          to: [ADA, CARLA],
          at: ago(1, '17:05'),
          text: 'Walk through the Q1 budget before it goes to the board.\n\nMicrosoft Teams meeting\nJoin the meeting now',
          invitation: teamsInvite(
            { ...BUDGET_REVIEW, start: on(1, 'fri', '10:00'), end: on(1, 'fri', '10:45') },
            ago(1, '17:05'),
            [ADA, CARLA],
            TEAMS_LINK,
          ),
        },
      ],
    },
    {
      subject: 'Workshop agenda for Thursday',
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: ADA,
          to: [OSKAR],
          at: ago(1, '14:20'),
          text: 'Hi Oskar,\n\nHere is the agenda for Thursday: a short round of introductions, then two hours on the delivery flow, and lunch.\n\nDoes that work for your team?\n\nAda',
        },
        {
          from: OSKAR,
          to: [ADA],
          at: ago(0, '09:05'),
          unread: true,
          text: 'Works for us. We will bring the floor plans. Could we start at 9:30 instead of 9?\n\nOskar',
        },
      ],
    },
    {
      subject: "Notes from Tuesday's sync",
      labels: [],
      messages: [
        {
          from: ADA,
          to: [GRACE],
          at: ago(2, '16:05'),
          text: 'Grace,\n\nShort notes from the sync: Nordlys wants the site visit moved, Acme is reviewing the proposal, and we owe Birchwood an agenda.\n\nAda',
        },
      ],
    },
    {
      subject: 'Nordlys site visit',
      labels: ['CATEGORY_PERSONAL', 'STARRED', 'Customers'],
      messages: [
        {
          from: SOFIE,
          to: [ADA],
          at: ago(3, '11:30'),
          text: 'Hi Ada, could we move the site visit to the week after? Our warehouse is closed for inventory.\n\nSofie',
        },
        {
          from: ADA,
          to: [SOFIE],
          at: ago(3, '13:10'),
          text: 'Of course. Wednesday the week after works for us.\n\nAda',
        },
        {
          from: SOFIE,
          to: [ADA],
          at: ago(2, '09:00'),
          text: 'Wednesday it is. I have put it in the calendar.\n\nSofie',
        },
      ],
    },
    {
      subject: 'Lunch on Friday?',
      labels: ['CATEGORY_PERSONAL'],
      messages: [
        {
          from: GRACE,
          to: [ADA],
          at: ago(1, '12:02'),
          text: 'The new place by the harbour opens on Friday. Want to try it?',
        },
      ],
    },
    {
      subject: 'Your December invoice',
      labels: ['CATEGORY_UPDATES', 'Finance'],
      messages: [
        {
          from: PAPERLINE,
          to: [ADA],
          at: ago(2, '06:00'),
          text: 'Your invoice for December is attached. Amount due: 240.00 EUR, payable by the 31st.',
          attachments: [
            {
              filename: 'invoice-december.pdf',
              mimeType: 'application/pdf',
              content: pdf('Invoice, December'),
            },
          ],
        },
      ],
    },
    {
      subject: 'Five small habits for calmer weeks',
      labels: ['CATEGORY_PROMOTIONS'],
      messages: [
        {
          from: FIELDNOTES,
          to: [ADA],
          at: ago(3, '07:30'),
          headers: [
            { name: 'List-Unsubscribe', value: '<https://fieldnotes.example/unsubscribe>' },
          ],
          text: 'This week: five small habits for calmer weeks, from planning on Fridays to a shorter inbox.',
          html: '<h1>Five small habits for calmer weeks</h1><p>This week: from planning on Fridays to a shorter inbox.</p>',
        },
      ],
    },
  ],
  events: [
    ...standups,
    {
      id: 'planning0',
      summary: 'Planning with Grace',
      start: on(0, 'mon', '10:00'),
      end: on(0, 'mon', '11:00'),
      guests: [GRACE],
    },
    {
      id: 'acmekickoff',
      summary: 'Acme pilot kickoff',
      start: on(0, 'tue', '13:00'),
      end: on(0, 'tue', '14:00'),
      location: 'Acme, Harbour Street 12',
      colorId: '5',
      organizer: NORA,
      guests: [GRACE],
      response: 'accepted',
    },
    {
      id: 'designreview',
      summary: 'Design review',
      start: on(0, 'wed', '11:00'),
      end: on(0, 'wed', '12:00'),
      meet: 'https://meet.google.com/xyz-abcd-efg',
      guests: [GRACE],
    },
    {
      id: 'birchwood',
      summary: 'Workshop with Birchwood',
      start: on(0, 'thu', '09:30'),
      end: on(0, 'thu', '12:00'),
      location: 'Birchwood office',
      colorId: '2',
      organizer: OSKAR,
      guests: [GRACE],
      response: 'accepted',
    },
    {
      id: 'focus0',
      summary: 'Focus time',
      start: on(0, 'thu', '14:00'),
      end: on(0, 'thu', '16:00'),
      colorId: '8',
    },
    {
      id: 'weekly0',
      summary: 'Weekly review',
      start: on(0, 'fri', '15:00'),
      end: on(0, 'fri', '15:45'),
    },
    {
      id: 'planning1',
      summary: 'Planning with Grace',
      start: on(1, 'mon', '10:00'),
      end: on(1, 'mon', '11:00'),
      guests: [GRACE],
    },
    ROADMAP_REVIEW,
    DELIVERY_PLAN,
    SUPPLIER_CHECK_IN,
    BUDGET_REVIEW,
    {
      id: 'nordlysvisit',
      summary: 'Nordlys site visit',
      start: on(1, 'wed', '00:00'),
      end: on(1, 'thu', '00:00'),
      allDay: true,
      colorId: '10',
    },
    {
      id: 'focus1',
      summary: 'Focus time',
      start: on(1, 'thu', '14:00'),
      end: on(1, 'thu', '16:00'),
      colorId: '8',
    },
    {
      id: 'weekly1',
      summary: 'Weekly review',
      start: on(1, 'fri', '15:00'),
      end: on(1, 'fri', '15:45'),
    },
  ],
}

function pdf(title: string): string {
  const stream = `BT /F1 24 Tf 72 720 Td (${title}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}
