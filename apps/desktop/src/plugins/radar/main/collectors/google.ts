/**
 * Calendar and mail (docs/features/radar.md, Sources), read through the
 * Google plugin's own capabilities, so Radar holds no Google token and reads
 * only the calendars the person switched on there.
 *
 * - Calendar: the invites I have not answered, which someone waits on, and
 *   the next meeting I am in, which decides what fits in Now.
 * - Mail: each thread matching the person's search whose last message is not
 *   mine, as a message for triage to read. A thread I answered, archived or
 *   that no longer matches goes by itself.
 *
 * With Google off or not connected, both sources are off, not failing.
 */
import type { NextMeeting, PastMeeting, Signal } from '../../shared/signal'
import { TRIAGE_TEXT_LIMIT } from '../../shared/triage'
import { MINUTE, why, type Collector } from './types'

/** A capability of another plugin at the UI door (`PluginCtx.call`). */
export type CallCapability = (name: string, params: unknown) => Promise<unknown>

/** The parts of the Google plugin's answers Radar reads. */
interface Event {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  htmlLink: string
  busy: boolean
  kind: string
  mine: boolean
  myResponse: 'needsAction' | 'declined' | 'tentative' | 'accepted' | null
  organizer: string | null
  attendeeCount: number
  meetLink?: string
}

interface Address {
  name: string
  email: string
}

interface ThreadSummary {
  id: string
  subject: string
  from: Address
  date: string
  snippet: string
  answered: boolean
  messageCount: number
  webUrl: string
  important: boolean
}

export interface Thread {
  messages: { from: Address; to?: Address[]; date: string; body: string; sent?: boolean }[]
}

/** How a thread is read (`Signal.read`): `threadText`'s way. Raise it when
 *  that changes, so every thread is read again once. */
const MAIL_READ = 2

/** How long a mail I sent last may go unanswered before it is a follow-up. */
const FOLLOW_UP_AFTER_MS = 2 * 24 * 60 * MINUTE

/** Not set up, rather than failing: Google off in this vault (its
 *  capabilities are no such method) or not connected. */
function offReason(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code
  if (code === 'NOT_FOUND') return 'The Google plugin is off in this vault'
  if (code === 'UNAVAILABLE' || code === 'UNAUTHORIZED') return 'Google is not connected'
  return null
}

const nameOf = (a: Address): string => (a.name.trim() === '' ? a.email : a.name.trim())

/** A meeting I am in: timed, busy, with somebody else or a call, and not
 *  declined. */
const isMeeting = (e: Event): boolean =>
  !e.allDay &&
  e.busy &&
  e.kind === 'default' &&
  e.myResponse !== 'declined' &&
  (e.attendeeCount > 1 || e.meetLink !== undefined)

/** The meeting the next stretch of work has to end before. */
function nextMeetingOf(events: readonly Event[], now: number): NextMeeting | null {
  const next = events
    .filter((e) => isMeeting(e) && Date.parse(e.start) > now)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0]
  return next === undefined ? null : { title: next.title, start: next.start, url: next.htmlLink }
}

export function calendarCollector(call: CallCapability): Collector {
  return {
    source: 'calendar',
    everyMs: 10 * MINUTE,
    async sweep({ now }) {
      try {
        const events = (await call('google.agenda', {
          from: new Date(now).toISOString(),
          to: new Date(now + 7 * 24 * 60 * MINUTE).toISOString(),
        })) as Event[]
        // The week behind, for the time each project took in meetings.
        const past = (await call('google.agenda', {
          from: new Date(now - 7 * 24 * 60 * MINUTE).toISOString(),
          to: new Date(now).toISOString(),
        }).catch(() => [])) as Event[]
        const meetings: PastMeeting[] = past
          .filter((e) => isMeeting(e) && Date.parse(e.end) <= now)
          .map((e) => ({ title: e.title, start: e.start, end: e.end }))
        const signals = events
          .filter((e) => e.myResponse === 'needsAction' && Date.parse(e.start) > now)
          .map((e): Signal => ({
            id: `calendar:${e.id}`,
            source: 'calendar',
            kind: 'invite',
            title: `Answer the invite: ${e.title}`,
            url: e.htmlLink,
            at: new Date(now).toISOString(),
            due: e.start,
            blocking: true,
            detail: `On ${e.start.slice(0, 10)}`,
            version: e.start,
            ...(e.organizer === null ? {} : { who: e.organizer }),
          }))
        return { ok: true, signals, nextMeeting: nextMeetingOf(events, now), meetings }
      } catch (e) {
        const off = offReason(e)
        return off === null ? { ok: false, error: why(e) } : { ok: false, off }
      }
    },
  }
}

/** Where a reply's quoted history starts: Outlook's rule and header block
 *  (English or Danish), "On … wrote:" / "Den … skrev:", a forwarded or
 *  original-message line, or the first quoted `>` line. */
const QUOTE_START = [
  /^_{10,}\s*\n\s*(?:From|Fra):/m,
  /^(?:From|Fra):[^\n]*\n(?:Sent|Sendt|Date|Dato):/m,
  /^-{2,}\s*(?:Original Message|Oprindelig meddelelse|Forwarded message|Videresendt meddelelse)/im,
  /^(?:On|Den)\b[^\n]*(?:\n[^\n]*)?\b(?:wrote|skrev)[^\n]*:\s*$/m,
  /^>/m,
]

/** A message's own words: its body up to the history it quotes.
 *  @public kept for its test. */
export function ownText(body: string): string {
  const cut = Math.min(...QUOTE_START.map((re) => re.exec(body)?.index ?? body.length))
  return body.slice(0, cut).trim()
}

/** The messages triage reads of a thread: the person's own last one, then
 *  what came after it; or the last three when they have not written. */
const SINCE_MINE = 4

/**
 * A thread as text, oldest first: the person's last message, marked as
 * theirs and sent, then each message since, every one in its own words
 * without the history it quotes. What triage reads, so it lists only what
 * was asked after the person last wrote and not what they answered, and
 * what an opened item shows. Over `limit`, the oldest go first; the newest
 * message always stays, its start kept.
 */
export function threadText(thread: Thread, limit = TRIAGE_TEXT_LIMIT): string {
  const all = thread.messages
  let mine = -1
  all.forEach((m, i) => {
    if (m.sent === true) mine = i
  })
  const shown = mine === -1 ? all.slice(-3) : all.slice(mine).slice(-SINCE_MINE)
  const parts: string[] = []
  let used = 0
  for (const m of [...shown].reverse()) {
    const who = m.sent === true ? 'me (sent; what it answers is answered)' : nameOf(m.from)
    const part = `From ${who}, ${m.date}:\n${ownText(m.body)}`
    if (parts.length > 0 && used + part.length > limit) break
    parts.push(part.slice(0, limit))
    used += part.length
  }
  return parts.reverse().join('\n\n---\n\n')
}

export function mailCollector(call: CallCapability, query: () => Promise<string>): Collector {
  return {
    source: 'mail',
    everyMs: 5 * MINUTE,
    async sweep({ previous, now }) {
      try {
        const page = (await call('google.search', { query: await query() })) as {
          threads: ThreadSummary[]
        }
        const signals: Signal[] = []
        for (const t of page.threads) {
          if (t.answered) {
            // I wrote last: after a while, mine to chase.
            // (An unreadable date is never old enough.)
            if (!(now - Date.parse(t.date) >= FOLLOW_UP_AFTER_MS)) continue
            const id = `mail:sent:${t.id}`
            const version = `${t.messageCount}|${t.date}`
            const before = previous.find((p) => p.id === id && p.version === version)
            let who = before?.who
            if (before === undefined) {
              const thread = (await call('google.thread', { id: t.id }).catch(
                () => null,
              )) as Thread | null
              const to = thread?.messages.at(-1)?.to?.[0]
              if (to !== undefined) who = nameOf(to)
            }
            signals.push({
              id,
              source: 'mail',
              kind: 'follow-up',
              title: `No answer to: ${t.subject === '' ? '(no subject)' : t.subject}`,
              url: t.webUrl,
              at: t.date,
              waiting: true,
              version,
              ...(who === undefined ? {} : { who }),
            })
            continue
          }
          const version = `${t.messageCount}|${t.date}`
          const before = previous.find((p) => p.id === `mail:${t.id}`)
          const base: Signal = {
            id: `mail:${t.id}`,
            source: 'mail',
            kind: 'message',
            title: t.subject === '' ? '(no subject)' : t.subject,
            url: t.webUrl,
            at: t.date,
            who: nameOf(t.from),
            email: t.from.email,
            version,
            read: MAIL_READ,
            ...(t.important ? { urgency: 'high' as const } : {}),
          }
          if (before?.version === version && before.read === MAIL_READ) {
            // Read already, or its text is in hand: no second fetch.
            signals.push(before.text === undefined ? base : { ...base, text: before.text })
            continue
          }
          const thread = (await call('google.thread', { id: t.id }).catch(
            () => null,
          )) as Thread | null
          signals.push({ ...base, text: thread === null ? t.snippet : threadText(thread) })
        }
        return { ok: true, signals }
      } catch (e) {
        const off = offReason(e)
        return off === null ? { ok: false, error: why(e) } : { ok: false, off }
      }
    },
  }
}
