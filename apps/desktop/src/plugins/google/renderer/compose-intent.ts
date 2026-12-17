import { mailHtmlToMarkdown, quoteAsMarkdown } from './mail-unmarkdown'
import type { MailAddress, ThreadMessage } from './mail-types'

export type ComposeIntent =
  | { kind: 'new'; to?: MailAddress[] }
  | {
      kind: 'reply'
      threadId: string
      subject: string
      parent: ThreadMessage
      all: boolean
    }
  | { kind: 'forward'; threadId: string; subject: string; parent: ThreadMessage }

export interface ComposeDraft {
  to: MailAddress[]
  cc: MailAddress[]
  subject: string
  body: string
}

function prefixed(subject: string, prefix: string): string {
  const trimmed = subject.trim()
  if (new RegExp(`^${prefix}:`, 'i').test(trimmed)) return trimmed
  return trimmed === '' ? `${prefix}:` : `${prefix}: ${trimmed}`
}

function pickAddresses(candidates: MailAddress[], taken: Set<string>): MailAddress[] {
  const out: MailAddress[] = []
  for (const address of candidates) {
    if (address.email === '') continue
    const key = address.email.toLowerCase()
    if (taken.has(key)) continue
    taken.add(key)
    out.push(address)
  }
  return out
}

function attributionDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' })
}

function parentAsMarkdown(parent: ThreadMessage): string {
  if (parent.html !== null && parent.html !== '') return mailHtmlToMarkdown(parent.html)
  return parent.body
}

function displayName(address: MailAddress): string {
  return address.name !== '' ? address.name : address.email
}

function replyBody(parent: ThreadMessage): string {
  const quoted = quoteAsMarkdown(parentAsMarkdown(parent))
  const attribution = `On ${attributionDate(parent.date)}, ${displayName(parent.from)} wrote:`
  return `\n\n---\n${attribution}\n\n${quoted}`
}

function forwardBody(parent: ThreadMessage, subject: string): string {
  const lines = [
    '---------- Forwarded message ----------',
    `From: ${displayName(parent.from)} <${parent.from.email}>`,
    `Date: ${attributionDate(parent.date)}`,
    `Subject: ${subject}`,
    `To: ${parent.to
      .map((a) => a.email)
      .filter((email) => email !== '')
      .join(', ')}`,
  ]
  return `\n\n${lines.join('\n')}\n\n${quoteAsMarkdown(parentAsMarkdown(parent))}`
}

export function replyAllAddsRecipients(parent: ThreadMessage, self: string[]): boolean {
  const senderOnly = composeFrom(
    { kind: 'reply', threadId: '', subject: '', parent, all: false },
    self,
  )
  const replyAll = composeFrom(
    { kind: 'reply', threadId: '', subject: '', parent, all: true },
    self,
  )
  const senderRecipients = new Set(
    [...senderOnly.to, ...senderOnly.cc].map(({ email }) => email.toLowerCase()),
  )
  return [...replyAll.to, ...replyAll.cc].some(
    ({ email }) => !senderRecipients.has(email.toLowerCase()),
  )
}

export function composeFrom(intent: ComposeIntent, self: string[]): ComposeDraft {
  if (intent.kind === 'new')
    return { to: pickAddresses(intent.to ?? [], new Set()), cc: [], subject: '', body: '' }

  if (intent.kind === 'forward') {
    return {
      to: [],
      cc: [],
      subject: prefixed(intent.subject, 'Fwd'),
      body: forwardBody(intent.parent, intent.subject),
    }
  }

  const { parent } = intent
  const to = pickAddresses([parent.from], new Set())
  const taken = new Set([
    ...self.map((address) => address.toLowerCase()),
    ...to.map((address) => address.email.toLowerCase()),
  ])
  const cc = intent.all ? pickAddresses([...parent.to, ...parent.cc], taken) : []

  return { to, cc, subject: prefixed(intent.subject, 'Re'), body: replyBody(parent) }
}
