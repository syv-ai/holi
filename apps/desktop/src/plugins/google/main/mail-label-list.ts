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
