import { fenceUntrusted } from '@holi/shared'
import type { CalendarEvent } from './calendar'
import type { AgentMailThread, MailThreadSummary } from './gmail'
import type { MailAddress } from './gmail-headers'

const mail = (text: string, from?: string): string =>
  fenceUntrusted(text, 'mail', from === undefined ? {} : { from })

const person = (address: MailAddress): MailAddress => ({ ...address, name: mail(address.name) })

export function fenceThreads(threads: MailThreadSummary[]): MailThreadSummary[] {
  return threads.map((t) => ({
    ...t,
    subject: mail(t.subject),
    snippet: mail(t.snippet, t.from.email),
    from: person(t.from),
  }))
}

export function fenceThread(thread: AgentMailThread): AgentMailThread {
  return {
    ...thread,
    subject: mail(thread.subject),
    messages: thread.messages.map((m) => ({
      ...m,
      from: person(m.from),
      to: m.to.map(person),
      cc: m.cc.map(person),
      bcc: m.bcc.map(person),
      attachments: m.attachments.map((a) => ({ ...a, filename: mail(a.filename) })),
      body: mail(m.body, m.from.email),
    })),
  }
}

const calendar = (text: string): string => fenceUntrusted(text, 'calendar')

export function fenceEvents(events: CalendarEvent[]): CalendarEvent[] {
  return events.map((e) => ({
    ...e,
    title: calendar(e.title),
    ...(e.location === undefined ? {} : { location: calendar(e.location) }),
    description: e.description === null ? null : calendar(e.description),
    ...(e.mine ? {} : { calendarName: calendar(e.calendarName) }),
    organizer:
      e.organizer === null || e.organizer === e.organizerEmail
        ? e.organizer
        : calendar(e.organizer),
  }))
}
