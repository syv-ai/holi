export const MAIL_LABELS = [
  'reply-needed',
  'action-needed',
  'decision-needed',
  'subscriptions',
  'notification',
  'fyi',
] as const

export type MailLabelId = (typeof MAIL_LABELS)[number]

export const MAIL_LABEL_NAMES: Record<MailLabelId, string> = {
  'reply-needed': 'Reply needed',
  'action-needed': 'Action needed',
  'decision-needed': 'Decision needed',
  subscriptions: 'Subscriptions',
  notification: 'Notification',
  fyi: 'FYI',
}

export type MailLabelState = {
  labels: MailLabelId[]
  revision: number
  subject?: string
  webUrl?: string
  task?: {
    status: 'none' | 'ready' | 'pending' | 'unavailable' | 'error'
    path?: string
    message?: string
  }
  manualOverrides?: MailLabelId[]
}

export type MailLabelPreferences = {
  enabled: MailLabelId[]
  automatic: boolean
  approvedProvider: string | null
  revision: number
}

export function isMailLabelId(value: unknown): value is MailLabelId {
  return typeof value === 'string' && (MAIL_LABELS as readonly string[]).includes(value)
}
