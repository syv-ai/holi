import { MAIL_LABELS, MAIL_LABEL_NAMES } from '../../shared/mail-labels'

export type MailFolder = 'inbox' | 'starred' | 'sent' | 'drafts'

export const MAILBOXES: { id: Exclude<MailFolder, 'starred'>; label: string }[] = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'sent', label: 'Sent' },
  { id: 'drafts', label: 'Drafts' },
]

export const MAIL_LABEL_FILTERS = [
  { value: null, label: 'All labels' },
  ...MAIL_LABELS.map((value) => ({ value, label: MAIL_LABEL_NAMES[value] })),
]

export const CATEGORIES = [
  { value: null, label: 'All tabs' },
  { value: 'primary', label: 'Primary' },
  { value: 'social', label: 'Social' },
  { value: 'promotions', label: 'Promotions' },
  { value: 'updates', label: 'Updates' },
  { value: 'forums', label: 'Forums' },
] as const

export function initialsOf(name: string, email = ''): string {
  const source = name.trim() !== '' ? name : email
  const words = source
    .replace(/[<>"']/g, '')
    .split(/[\s@._-]+/)
    .filter((word) => word !== '')
  const letters = words.length >= 2 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}

export function fileSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

const NO_REPLY = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|notifications?)$/i

export function isNoReply(email: string): boolean {
  const at = email.lastIndexOf('@')
  return NO_REPLY.test(at === -1 ? email : email.slice(0, at))
}
