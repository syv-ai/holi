import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { googleConnectionId } from '../../src/plugins/google/main/connection-id'
import { GOOGLE_CLIENT_ID } from '../../src/plugins/google/main/credentials'
import { GOOGLE_SCOPES } from '../../src/plugins/google/main/session'
import {
  filenamesOf,
  headerValue,
  leaf,
  multipart,
  parseRaw,
  textOf,
  toGmail,
  type Part,
} from './google-mime'
import { type DemoAccount, type DemoEvent, type DemoMessage, type Person } from './google-fixtures'

const SYSTEM_LABELS = [
  'INBOX',
  'SENT',
  'DRAFT',
  'TRASH',
  'SPAM',
  'UNREAD',
  'STARRED',
  'IMPORTANT',
  'CATEGORY_PERSONAL',
  'CATEGORY_SOCIAL',
  'CATEGORY_PROMOTIONS',
  'CATEGORY_UPDATES',
  'CATEGORY_FORUMS',
]

const COLORS = {
  '1': '#a4bdfc',
  '2': '#7ae7bf',
  '3': '#dbadff',
  '4': '#ff887c',
  '5': '#fbd75b',
  '6': '#ffb878',
  '7': '#46d6db',
  '8': '#e1e1e1',
  '9': '#5484ed',
  '10': '#51b749',
  '11': '#dc2127',
}

type Json = Record<string, unknown>

interface Message {
  id: string
  threadId: string
  labelIds: string[]
  internalDate: number
  root: Part
}

interface HistoryRecord {
  id: number
  messageId: string
  threadId: string
  added?: true
  labelsAdded?: string[]
  labelsRemoved?: string[]
}

interface Event extends Json {
  id: string
  iCalUID: string
  status: string
  etag: string
  start: { dateTime?: string; date?: string; timeZone?: string }
  end: { dateTime?: string; date?: string; timeZone?: string }
  attendees?: (Json & { email: string; responseStatus: string })[]
}

class Mailbox {
  readonly messages = new Map<string, Message>()
  readonly drafts = new Map<string, string>()
  readonly attachments = new Map<string, Buffer>()
  readonly history: HistoryRecord[] = []
  readonly events: Event[]
  historyId = 1000
  #ids = 0

  constructor(readonly account: DemoAccount) {
    for (const [i, thread] of account.threads.entries()) {
      const threadId = this.id()
      for (const [j, message] of thread.messages.entries())
        this.store(
          threadId,
          fixtureLabels(account, thread.labels, message),
          fixtureRoot(message, thread.subject, `${i}.${j}`, j > 0 ? `${i}.${j - 1}` : null),
        )
    }
    this.events = account.events.map((event) => calendarEvent(account, event))
  }

  id(): string {
    this.#ids += 1
    return (0x19a0c0de0000 + this.#ids).toString(16)
  }

  store(threadId: string, labelIds: string[], root: Part, at = Date.now()): Message {
    const date = headerValue(root.headers, 'Date')
    const message: Message = {
      id: this.id(),
      threadId,
      labelIds,
      internalDate: date ? Date.parse(date) : at,
      root,
    }
    this.messages.set(message.id, message)
    this.record({ messageId: message.id, threadId, added: true })
    return message
  }

  record(change: Omit<HistoryRecord, 'id'>): void {
    this.historyId += 1
    this.history.push({ id: this.historyId, ...change })
  }

  relabel(message: Message, add: string[] = [], remove: string[] = []): void {
    const added = add.filter((label) => !message.labelIds.includes(label))
    const removed = remove.filter((label) => message.labelIds.includes(label))
    message.labelIds = [...message.labelIds.filter((l) => !removed.includes(l)), ...added]
    if (added.length || removed.length)
      this.record({
        messageId: message.id,
        threadId: message.threadId,
        ...(added.length ? { labelsAdded: added } : {}),
        ...(removed.length ? { labelsRemoved: removed } : {}),
      })
  }

  thread(id: string): Message[] {
    return [...this.messages.values()]
      .filter((m) => m.threadId === id)
      .sort((a, b) => a.internalDate - b.internalDate)
  }

  threads(): Message[][] {
    const ids = new Set([...this.messages.values()].map((m) => m.threadId))
    return [...ids]
      .map((id) => this.thread(id))
      .sort((a, b) => b.at(-1)!.internalDate - a.at(-1)!.internalDate)
  }

  attachmentId(data: Buffer): string {
    const id = `ANGjdJ${createHash('sha256').update(data).digest('base64url').slice(0, 40)}`
    this.attachments.set(id, data)
    return id
  }

  gmail(message: Message, format: string, metadataHeaders: string[]): Json {
    const payload = toGmail(message.root, (data) => this.attachmentId(data))
    const wanted = metadataHeaders.map((name) => name.toLowerCase())
    return {
      id: message.id,
      threadId: message.threadId,
      labelIds: message.labelIds,
      snippet: snippetOf(message.root),
      historyId: String(this.historyId),
      internalDate: String(message.internalDate),
      sizeEstimate: 2048,
      payload:
        format === 'full'
          ? payload
          : {
              partId: '',
              mimeType: payload.mimeType,
              filename: '',
              headers: payload.headers.filter(
                (h) => wanted.length === 0 || wanted.includes(h.name.toLowerCase()),
              ),
            },
    }
  }
}

function fixtureLabels(account: DemoAccount, labels: string[], message: DemoMessage): string[] {
  if (message.from.email === account.email) return ['SENT']
  return [
    'INBOX',
    ...labels.map((label) => (SYSTEM_LABELS.includes(label) ? label : labelId(label))),
    ...(message.unread ? ['UNREAD'] : []),
  ]
}

function fixtureRoot(
  message: DemoMessage,
  subject: string,
  key: string,
  replyTo: string | null,
): Part {
  const text = leaf('text/plain', message.text)
  const html = message.html ? leaf('text/html', message.html) : null
  const calendar = message.invitation
    ? leaf('text/calendar', message.invitation, { params: 'method=REQUEST' })
    : null
  const body =
    html || calendar
      ? multipart('alternative', [text, ...(html ? [html] : []), ...(calendar ? [calendar] : [])])
      : text
  const files = [
    ...(message.attachments ?? []).map((file) =>
      leaf(file.mimeType, file.content, { filename: file.filename }),
    ),
    ...(message.invitation
      ? [leaf('application/ics', message.invitation, { filename: 'invite.ics' })]
      : []),
  ]
  const root = files.length ? multipart('mixed', [body, ...files]) : body
  const id = (k: string) => `<holi-demo-${k}@mail.example>`
  return {
    ...root,
    headers: [
      { name: 'MIME-Version', value: '1.0' },
      { name: 'Date', value: rfc2822(message.at) },
      { name: 'Message-ID', value: id(key) },
      ...(replyTo ? [{ name: 'In-Reply-To', value: id(replyTo) }] : []),
      { name: 'Subject', value: replyTo ? `Re: ${subject}` : subject },
      { name: 'From', value: address(message.from) },
      { name: 'To', value: message.to.map(address).join(', ') },
      ...(message.cc?.length ? [{ name: 'Cc', value: message.cc.map(address).join(', ') }] : []),
      ...(message.headers ?? []),
      ...root.headers,
    ],
  }
}

const rfc2822 = (date: Date) => date.toUTCString().replace('GMT', '+0000')

const isoTime = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

const isoDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

function calendarEvent(account: DemoAccount, event: DemoEvent): Event {
  const id = event.id
  const self = { email: account.email, displayName: account.name, self: true }
  return {
    kind: 'calendar#event',
    etag: '"3500000000000000"',
    id,
    iCalUID: event.iCalUID ?? `${id}@google.com`,
    status: 'confirmed',
    htmlLink: `https://www.google.com/calendar/event?eid=${Buffer.from(`${id} ${account.email}`).toString('base64url')}`,
    created: new Date(Date.now() - 7 * 86_400_000).toISOString(),
    updated: new Date(Date.now() - 86_400_000).toISOString(),
    summary: event.summary,
    ...(event.description ? { description: event.description } : {}),
    ...(event.location ? { location: event.location } : {}),
    ...(event.colorId ? { colorId: event.colorId } : {}),
    creator: event.organizer ? { email: event.organizer.email } : self,
    organizer: event.organizer
      ? { email: event.organizer.email, displayName: event.organizer.name }
      : self,
    start: event.allDay
      ? { date: isoDate(event.start) }
      : { dateTime: isoTime(event.start), timeZone: account.timeZone },
    end: event.allDay
      ? { date: isoDate(event.end) }
      : { dateTime: isoTime(event.end), timeZone: account.timeZone },
    sequence: event.sequence ?? 0,
    reminders: { useDefault: true },
    eventType: 'default',
    ...(event.meet
      ? {
          hangoutLink: event.meet,
          conferenceData: {
            entryPoints: [{ entryPointType: 'video', uri: event.meet, label: event.meet.slice(8) }],
            conferenceSolution: { key: { type: 'hangoutsMeet' }, name: 'Google Meet' },
            conferenceId: event.meet.split('/').at(-1),
          },
        }
      : {}),
    ...(event.teams
      ? {
          conferenceData: {
            entryPoints: [
              { entryPointType: 'video', uri: event.teams, label: event.teams.slice(8) },
            ],
            conferenceSolution: { key: { type: 'addOn' }, name: 'Microsoft Teams' },
            conferenceId: event.teams.split('/').at(-1)!.split('?')[0],
          },
        }
      : {}),
    ...(event.guests
      ? {
          attendees: [
            ...(event.organizer
              ? [
                  {
                    email: event.organizer.email,
                    displayName: event.organizer.name,
                    organizer: true,
                    responseStatus: 'accepted',
                  },
                ]
              : [{ ...self, organizer: true, responseStatus: 'accepted' }]),
            ...event.guests.map((guest) => ({
              email: guest.email,
              displayName: guest.name,
              responseStatus: 'accepted',
            })),
            ...(event.organizer
              ? [{ ...self, responseStatus: event.response ?? 'needsAction' }]
              : []),
          ],
        }
      : {}),
  }
}

function address(person: Person): string {
  return `${person.name} <${person.email}>`
}

function labelId(name: string): string {
  return `Label_${createHash('sha256').update(name).digest('hex').slice(0, 8)}`
}

function snippetOf(root: Part): string {
  return (textOf(root, 'text/plain') ?? '').replace(/\s+/g, ' ').trim().slice(0, 140)
}

function searchText(messages: Message[]): string {
  return messages
    .map((m) =>
      [
        ...m.root.headers
          .filter((h) => ['subject', 'from', 'to', 'cc'].includes(h.name.toLowerCase()))
          .map((h) => h.value),
        textOf(m.root, 'text/plain') ?? '',
      ].join(' '),
    )
    .join(' ')
    .toLowerCase()
}

function epoch(value: string): number {
  return /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value.replace(/\//g, '-'))
}

function matches(messages: Message[], q: string, labelIds: string[], spamTrash: boolean): boolean {
  const tokens = q.match(/-?\w+:("[^"]*"|\S+)|"[^"]*"|\S+/g) ?? []
  const has = (label: string) => messages.some((m) => m.labelIds.includes(label))
  const hidden = tokens.some((t) => /in:(trash|spam)/.test(t) && !t.startsWith('-'))
  if (
    !spamTrash &&
    !hidden &&
    !labelIds.some((l) => l === 'TRASH' || l === 'SPAM') &&
    (has('TRASH') || has('SPAM'))
  )
    if (messages.every((m) => m.labelIds.includes('TRASH') || m.labelIds.includes('SPAM')))
      return false
  if (!labelIds.every((label) => messages.some((m) => m.labelIds.includes(label)))) return false
  const latest = Math.max(...messages.map((m) => m.internalDate))
  return tokens.every((token) => {
    const negate = token.startsWith('-')
    const [key, ...rest] = token.replace(/^-/, '').split(':')
    const value = rest.join(':').replace(/^"|"$/g, '').toLowerCase()
    const result = ((): boolean => {
      if (rest.length === 0)
        return searchText(messages).includes(key!.replace(/"/g, '').toLowerCase())
      switch (key) {
        case 'in':
          return value === 'anywhere'
            ? true
            : has(value === 'drafts' ? 'DRAFT' : value.toUpperCase())
        case 'is':
          return has(value.toUpperCase())
        case 'label':
          return has(
            SYSTEM_LABELS.includes(value.toUpperCase()) ? value.toUpperCase() : labelId(value),
          )
        case 'category':
          return has(`CATEGORY_${value.toUpperCase()}`)
        case 'has':
          return value === 'attachment' && messages.some((m) => filenamesOf(m.root).length > 0)
        case 'filename':
          return messages.some((m) =>
            filenamesOf(m.root).some((f) => f.toLowerCase().endsWith(value)),
          )
        case 'after':
          return latest >= epoch(value)
        case 'before':
          return latest < epoch(value)
        case 'rfc822msgid':
          return messages.some(
            (m) =>
              (headerValue(m.root.headers, 'Message-ID') ?? '')
                .toLowerCase()
                .replace(/[<>]/g, '') === value.replace(/[<>]/g, ''),
          )
        case 'from':
        case 'to':
        case 'subject':
          return messages.some((m) =>
            (headerValue(m.root.headers, key) ?? '').toLowerCase().includes(value),
          )
        default:
          return searchText(messages).includes(value)
      }
    })()
    return negate ? !result : result
  })
}

function page<T>(items: T[], url: URL, fallback: number): { items: T[]; next?: string } {
  const size = Number(url.searchParams.get('maxResults') ?? fallback)
  const start = Number(url.searchParams.get('pageToken') ?? 0)
  const next = start + size < items.length ? String(start + size) : undefined
  return { items: items.slice(start, start + size), ...(next ? { next } : {}) }
}

function overlaps(event: Event, url: URL): boolean {
  const start = Date.parse(event.start.dateTime ?? event.start.date!)
  const end = Date.parse(event.end.dateTime ?? event.end.date!)
  const min = url.searchParams.get('timeMin')
  const max = url.searchParams.get('timeMax')
  return (min === null || end > Date.parse(min)) && (max === null || start < Date.parse(max))
}

const REASONS: Record<number, string> = {
  400: 'badRequest',
  401: 'authError',
  404: 'notFound',
  412: 'conditionNotMet',
}

const refreshTokenOf = (account: DemoAccount) => `${account.accessToken}-refresh`

class Status extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function gmailRoutes(box: Mailbox, method: string, path: string[], url: URL, body: Json): unknown {
  const [kind, id, action, sub] = path
  const params = url.searchParams
  const message = (messageId: string) => {
    const found = box.messages.get(messageId)
    if (!found) throw new Status(404, 'Requested entity was not found.')
    return found
  }
  const threadOf = (threadId: string) => {
    const messages = box.thread(threadId)
    if (!messages.length) throw new Status(404, 'Requested entity was not found.')
    return messages
  }
  const labelCounts = (label: string) => {
    const threads = box.threads().filter((t) => t.some((m) => m.labelIds.includes(label)))
    const messages = [...box.messages.values()].filter((m) => m.labelIds.includes(label))
    return {
      messagesTotal: messages.length,
      messagesUnread: messages.filter((m) => m.labelIds.includes('UNREAD')).length,
      threadsTotal: threads.length,
      threadsUnread: threads.filter((t) =>
        t.some((m) => m.labelIds.includes(label) && m.labelIds.includes('UNREAD')),
      ).length,
    }
  }
  const labelResource = (label: string) => {
    const user = box.account.labels.find((name) => labelId(name) === label)
    if (!user && !SYSTEM_LABELS.includes(label)) throw new Status(404, 'Invalid label')
    return {
      id: label,
      name: user ?? label,
      type: user ? 'user' : 'system',
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
      ...labelCounts(label),
    }
  }
  const send = (raw: string, threadId?: string, labels = ['SENT']) => {
    const root = parseRaw(Buffer.from(raw, 'base64url').toString('utf8'))
    root.headers = [
      ...root.headers.filter((h) => !['from', 'date'].includes(h.name.toLowerCase())),
      { name: 'From', value: address(box.account) },
      { name: 'Date', value: rfc2822(new Date()) },
      ...(headerValue(root.headers, 'Message-ID') === undefined
        ? [{ name: 'Message-ID', value: `<${randomBytes(8).toString('hex')}@mail.gmail.com>` }]
        : []),
    ]
    const thread = threadId && box.thread(threadId).length ? threadId : box.id()
    return box.store(thread, labels, root)
  }

  if (kind === 'profile')
    return {
      emailAddress: box.account.email,
      messagesTotal: box.messages.size,
      threadsTotal: box.threads().length,
      historyId: String(box.historyId),
    }
  if (kind === 'settings' && id === 'sendAs')
    return {
      sendAs: [
        {
          sendAsEmail: box.account.email,
          displayName: box.account.name,
          isDefault: true,
          isPrimary: true,
          verificationStatus: 'accepted',
        },
      ],
    }
  if (kind === 'labels')
    return id
      ? labelResource(id)
      : { labels: [...SYSTEM_LABELS, ...box.account.labels.map(labelId)].map(labelResource) }
  if (kind === 'history') {
    const start = Number(params.get('startHistoryId'))
    const types = params.getAll('historyTypes')
    const label = params.get('labelId')
    const records = box.history
      .filter((r) => r.id > start)
      .filter((r) => !types.length || (types.includes('messageAdded') && r.added))
      .filter((r) => !label || box.messages.get(r.messageId)?.labelIds.includes(label))
    const ref = (r: HistoryRecord) => ({
      id: r.messageId,
      threadId: r.threadId,
      labelIds: box.messages.get(r.messageId)?.labelIds ?? [],
    })
    return {
      historyId: String(box.historyId),
      ...(records.length
        ? {
            history: records.map((r) => ({
              id: String(r.id),
              messages: [{ id: r.messageId, threadId: r.threadId }],
              ...(r.added ? { messagesAdded: [{ message: ref(r) }] } : {}),
              ...(r.labelsAdded
                ? { labelsAdded: [{ message: ref(r), labelIds: r.labelsAdded }] }
                : {}),
              ...(r.labelsRemoved
                ? { labelsRemoved: [{ message: ref(r), labelIds: r.labelsRemoved }] }
                : {}),
            })),
          }
        : {}),
    }
  }
  if (kind === 'threads' && !id) {
    const found = box
      .threads()
      .filter((t) =>
        matches(
          t,
          params.get('q') ?? '',
          params.getAll('labelIds'),
          params.get('includeSpamTrash') === 'true',
        ),
      )
    const { items, next } = page(found, url, 100)
    return {
      threads: items.map((t) => ({
        id: t[0]!.threadId,
        snippet: snippetOf(t.at(-1)!.root),
        historyId: String(box.historyId),
      })),
      resultSizeEstimate: found.length,
      ...(next ? { nextPageToken: next } : {}),
    }
  }
  if (kind === 'threads' && id && !action)
    return {
      id,
      historyId: String(box.historyId),
      messages: threadOf(id).map((m) =>
        box.gmail(m, params.get('format') ?? 'full', params.getAll('metadataHeaders')),
      ),
    }
  if (kind === 'threads' && action === 'modify') {
    for (const m of threadOf(id!))
      box.relabel(m, body.addLabelIds as string[], body.removeLabelIds as string[])
    return { id, messages: threadOf(id!).map((m) => ({ id: m.id, labelIds: m.labelIds })) }
  }
  if (kind === 'threads' && (action === 'trash' || action === 'untrash')) {
    for (const m of threadOf(id!))
      box.relabel(m, action === 'trash' ? ['TRASH'] : [], action === 'trash' ? [] : ['TRASH'])
    return { id }
  }
  if (kind === 'messages' && !id) {
    const found = [...box.messages.values()]
      .sort((a, b) => b.internalDate - a.internalDate)
      .filter((m) =>
        matches(
          [m],
          params.get('q') ?? '',
          params.getAll('labelIds'),
          params.get('includeSpamTrash') === 'true',
        ),
      )
    const { items, next } = page(found, url, 100)
    return {
      ...(items.length ? { messages: items.map((m) => ({ id: m.id, threadId: m.threadId })) } : {}),
      resultSizeEstimate: found.length,
      ...(next ? { nextPageToken: next } : {}),
    }
  }
  if (kind === 'messages' && id === 'send' && method === 'POST') {
    const sent = send(String(body.raw), body.threadId as string | undefined)
    return { id: sent.id, threadId: sent.threadId, labelIds: sent.labelIds }
  }
  if (kind === 'messages' && id === 'batchModify') {
    for (const messageId of body.ids as string[])
      box.relabel(message(messageId), body.addLabelIds as string[], body.removeLabelIds as string[])
    return {}
  }
  if (kind === 'messages' && id && action === 'attachments') {
    message(id)
    const data = box.attachments.get(sub!)
    if (!data) throw new Status(404, 'Requested entity was not found.')
    return { attachmentId: sub, size: data.length, data: data.toString('base64url') }
  }
  if (kind === 'messages' && id && action === 'modify') {
    box.relabel(message(id), body.addLabelIds as string[], body.removeLabelIds as string[])
    return { id, labelIds: message(id).labelIds }
  }
  if (kind === 'messages' && id && !action)
    return box.gmail(message(id), params.get('format') ?? 'full', params.getAll('metadataHeaders'))
  if (kind === 'drafts') {
    const draft = (draftId: string) => {
      const messageId = box.drafts.get(draftId)
      if (!messageId) throw new Status(404, 'Requested entity was not found.')
      return {
        id: draftId,
        message: box.gmail(
          message(messageId),
          params.get('format') ?? 'full',
          params.getAll('metadataHeaders'),
        ),
      }
    }
    const save = (draftId: string) => {
      const input = body.message as { raw: string; threadId?: string }
      const previous = box.drafts.get(draftId)
      const thread = input.threadId ?? (previous ? box.messages.get(previous)?.threadId : undefined)
      if (previous) box.messages.delete(previous)
      box.drafts.set(draftId, send(input.raw, thread, ['DRAFT']).id)
      return draft(draftId)
    }
    if (method === 'GET' && id) return draft(id)
    if (method === 'GET') {
      const { items, next } = page([...box.drafts.keys()], url, 100)
      return {
        drafts: items.map((draftId) => ({
          id: draftId,
          message: {
            id: box.drafts.get(draftId),
            threadId: box.messages.get(box.drafts.get(draftId)!)?.threadId,
          },
        })),
        resultSizeEstimate: items.length,
        ...(next ? { nextPageToken: next } : {}),
      }
    }
    if (method === 'POST' && id === 'send') {
      const draftId = String(body.id)
      const sent = message(box.drafts.get(draftId) ?? '')
      box.drafts.delete(draftId)
      box.relabel(sent, ['SENT'], ['DRAFT'])
      return { id: sent.id, threadId: sent.threadId, labelIds: sent.labelIds }
    }
    if (method === 'POST') return save(`r${box.id()}`)
    if (method === 'PUT') return save(id!)
    if (method === 'DELETE') {
      const messageId = box.drafts.get(id!)
      if (messageId) box.messages.delete(messageId)
      box.drafts.delete(id!)
      return null
    }
  }
  return undefined
}

function calendarRoutes(
  box: Mailbox,
  method: string,
  path: string[],
  url: URL,
  body: Json,
  ifMatch?: string,
): unknown {
  const primary = box.account.email
  const calendar = {
    kind: 'calendar#calendarListEntry',
    etag: '"1700000000000000"',
    id: primary,
    summary: primary,
    timeZone: box.account.timeZone,
    colorId: '14',
    backgroundColor: '#9fe1e7',
    foregroundColor: '#000000',
    selected: true,
    accessRole: 'owner',
    defaultReminders: [{ method: 'popup', minutes: 10 }],
    primary: true,
  }
  const event = (eventId: string) => {
    const found = box.events.find((e) => e.id === eventId)
    if (!found) throw new Status(404, 'Not Found')
    return found
  }
  if (path[0] === 'colors')
    return {
      kind: 'calendar#colors',
      calendar: {},
      event: Object.fromEntries(
        Object.entries(COLORS).map(([id, background]) => [
          id,
          { background, foreground: '#1d1d1d' },
        ]),
      ),
    }
  if (path[0] === 'users' && path[2] === 'calendarList') {
    if (path[3] && decodeURIComponent(path[3]) !== primary && path[3] !== 'primary')
      throw new Status(404, 'Not Found')
    return path[3] ? calendar : { kind: 'calendar#calendarList', etag: '"p1"', items: [calendar] }
  }
  if (path[0] !== 'calendars') return undefined
  const calendarId = decodeURIComponent(path[1] ?? '')
  if (calendarId !== 'primary' && calendarId !== primary) throw new Status(404, 'Not Found')
  const [, , collection, eventId, action] = path
  if (collection !== 'events') return undefined
  const params = url.searchParams
  if (!eventId && method === 'GET') {
    const uid = params.get('iCalUID')
    const found = box.events
      .filter((e) => (uid ? e.iCalUID === uid : overlaps(e, url)))
      .filter((e) => params.get('showDeleted') === 'true' || e.status !== 'cancelled')
      .sort(
        (a, b) =>
          Date.parse(a.start.dateTime ?? a.start.date!) -
          Date.parse(b.start.dateTime ?? b.start.date!),
      )
    const { items, next } = page(found, url, 250)
    return {
      kind: 'calendar#events',
      etag: '"p2"',
      summary: primary,
      updated: new Date().toISOString(),
      timeZone: box.account.timeZone,
      accessRole: 'owner',
      defaultReminders: calendar.defaultReminders,
      items,
      ...(next ? { nextPageToken: next } : {}),
    }
  }
  if (method === 'POST' && (!eventId || eventId === 'import')) {
    const id = box.id()
    const created: Event = {
      kind: 'calendar#event',
      etag: `"${Date.now()}"`,
      status: 'confirmed',
      sequence: 0,
      ...body,
      id,
      iCalUID: typeof body.iCalUID === 'string' ? body.iCalUID : `${id}@google.com`,
      htmlLink: `https://www.google.com/calendar/event?eid=${Buffer.from(`${id} ${primary}`).toString('base64url')}`,
      organizer: { email: primary, self: true },
      creator: { email: primary, self: true },
      start: body.start as Event['start'],
      end: body.end as Event['end'],
    }
    box.events.push(created)
    return created
  }
  if (eventId && action === 'instances') return { kind: 'calendar#events', items: [] }
  if (eventId && method === 'GET') return event(eventId)
  if (eventId && method === 'DELETE') {
    event(eventId).status = 'cancelled'
    return null
  }
  if (eventId && (method === 'PATCH' || method === 'PUT')) {
    const current = event(eventId)
    if (ifMatch && ifMatch !== current.etag) throw new Status(412, 'Precondition Failed')
    const { attendees, attendeesOmitted, ...rest } = body as {
      attendees?: Event['attendees']
      attendeesOmitted?: boolean
    }
    Object.assign(current, rest)
    if (attendees) {
      current.attendees = attendeesOmitted
        ? (current.attendees ?? []).map((a) => {
            const update = attendees.find((b) => b.email === a.email)
            return update ? { ...a, ...update } : a
          })
        : attendees
    }
    current.etag = `"${Date.now()}"`
    current.updated = new Date().toISOString()
    return current
  }
  return undefined
}

function peopleRoutes(box: Mailbox, path: string[]): unknown {
  const person = (p: Person) => ({
    resourceName: `people/${labelId(p.email)}`,
    names: [{ displayName: p.name }],
    emailAddresses: [{ value: p.email }],
  })
  if (path.join('/') === 'people/me/connections')
    return {
      connections: box.account.contacts.map(person),
      totalPeople: box.account.contacts.length,
    }
  if (path[0] === 'otherContacts') return { otherContacts: [] }
  if (path[0] === 'people:searchContacts') return { results: [] }
  return undefined
}

export interface GoogleStandIn {
  origin: string
  close(): Promise<void>
}

export function createGoogleStandInFetch(accounts: DemoAccount[]): typeof fetch {
  const boxes = new Map(
    accounts.map((account) => [account.accessToken, new Mailbox(account)] as const),
  )
  return async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const [host, ...path] = url.pathname.split('/').filter(Boolean)
    const text = await request.text()
    try {
      if (host === 'oauth2.googleapis.com' && path[0] === 'token') {
        const refresh = new URLSearchParams(text).get('refresh_token')
        const account = accounts.find((a) => refreshTokenOf(a) === refresh)
        return account
          ? Response.json({ access_token: account.accessToken, expires_in: 3600 })
          : Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      if (host === 'oauth2.googleapis.com') return Response.json({})
      const token = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '')
      const box = boxes.get(token)
      if (!box)
        return Response.json(
          { error: { code: 401, message: 'Invalid Credentials' } },
          { status: 401 },
        )
      const body = (
        text && (request.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : {}
      ) as Json
      const found =
        host === 'gmail.googleapis.com' && path.slice(0, 4).join('/') === 'gmail/v1/users/me'
          ? gmailRoutes(box, request.method, path.slice(4), url, body)
          : host === 'www.googleapis.com' && path[0] === 'calendar'
            ? calendarRoutes(
                box,
                request.method,
                path.slice(2),
                url,
                body,
                request.headers.get('if-match') ?? undefined,
              )
            : host === 'people.googleapis.com'
              ? peopleRoutes(box, path.slice(1))
              : undefined
      if (found === undefined)
        throw new Status(404, `Unhandled ${request.method} ${host}/${path.join('/')}`)
      return found === null ? new Response(null, { status: 204 }) : Response.json(found)
    } catch (error) {
      const status = error instanceof Status ? error.status : 500
      return Response.json(
        {
          error: {
            code: status,
            message: String((error as Error).message),
            errors: [{ reason: REASONS[status] ?? 'backendError' }],
          },
        },
        { status },
      )
    }
  }
}

export async function startGoogleStandIn(accounts: DemoAccount[]): Promise<GoogleStandIn> {
  const fetchStandIn = createGoogleStandInFetch(accounts)
  const server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const url = new URL(req.url ?? '/', 'http://stand-in')
      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers))
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
      const response = await fetchStandIn(
        new Request(url, {
          method: req.method,
          headers,
          body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : Buffer.concat(chunks),
        }),
      )
      res.writeHead(response.status, Object.fromEntries(response.headers.entries()))
      res.end(Buffer.from(await response.arrayBuffer()))
    })().catch((error: unknown) => {
      console.error('[google stand-in]', error)
      reply(res, 500, { error: { code: 500, message: String(error), errors: [] } })
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(
    status,
    body === undefined ? {} : { 'Content-Type': 'application/json; charset=UTF-8' },
  )
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

export async function writeGoogleProfile(
  profile: string,
  byVault: Record<string, DemoAccount>,
): Promise<void> {
  const client = { id: GOOGLE_CLIENT_ID, source: 'shipped' as const }
  const grants = Object.fromEntries(
    Object.values(byVault).map((account) => [
      googleConnectionId('$grant', client.id, account.sub),
      {
        sub: account.sub,
        email: account.email,
        accessToken: account.accessToken,
        refreshToken: refreshTokenOf(account),
        expiresAt: Date.now() + 365 * 86_400_000,
        scopes: [...GOOGLE_SCOPES],
        client,
      },
    ]),
  )
  const links = Object.fromEntries(
    Object.entries(byVault).map(([vault, account]) => {
      const connection = googleConnectionId(vault, client.id, account.sub)
      return [vault, { accounts: [connection], defaultSub: connection }]
    }),
  )
  const data = Buffer.from(JSON.stringify(grants)).toString('base64')
  await writeFile(join(profile, 'google-auth.enc'), JSON.stringify({ v: 1, data }))
  await writeFile(join(profile, 'google-vault-accounts.json'), JSON.stringify(links, null, 2))
}
