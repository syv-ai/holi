import type { MailLabelId } from '../shared/mail-labels'

export type MailLabelThreadPage = {
  threadId: string
  labels: MailLabelId[]
  subject?: string
  webUrl?: string
}

export function filterMailLabelThreads<T extends MailLabelThreadPage>(
  threads: T[],
  label: MailLabelId,
) {
  return threads.filter((thread) => thread.labels.includes(label))
}

export type MailLabelListFilter = {
  mailbox: 'inbox' | 'sent' | 'all'
  unread?: boolean
  starred?: boolean
}

export function matchesMailLabelListFilter(
  thread: { labels: string[]; unread: boolean; starred: boolean },
  filter: MailLabelListFilter,
): boolean {
  if (filter.mailbox === 'inbox' && !thread.labels.includes('INBOX')) return false
  if (filter.mailbox === 'sent' && !thread.labels.includes('SENT')) return false
  if (filter.unread !== undefined && thread.unread !== filter.unread) return false
  if (filter.starred !== undefined && thread.starred !== filter.starred) return false
  return true
}
