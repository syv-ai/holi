export type TaskStatus = string
export type Priority = 'low' | 'medium' | 'high' | 'urgent'
export type DocKind = 'note' | 'daily'

export interface LineRange {
  startLine: number
  endLine: number
}

export interface VaultEntry {
  remote: string
  path: string
  name: string
  lastOpenedAt: string
}

export interface DocMeta {
  path: string
  kind: DocKind
  updatedAt: string
  contentVersion?: string
}

export interface FileMeta {
  path: string
  updatedAt: string
  contentVersion?: string
}

export function fileRefreshToken(
  file: Pick<FileMeta, 'updatedAt' | 'contentVersion'> | undefined,
): string | undefined {
  if (!file) return undefined
  if (file.contentVersion === undefined) return file.updatedAt
  return JSON.stringify([file.updatedAt, file.contentVersion])
}

export interface Collaborator {
  accountId: number
  login: string
  avatarUrl?: string
  permission: 'admin' | 'maintain' | 'write' | 'triage' | 'read'
}

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly'
export type RecurrenceWeekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

export interface Recurrence {
  frequency: RecurrenceFrequency
  interval: number
  weekdays?: RecurrenceWeekday[]
  endDate?: string
}

export type TaskSource = {
  provider: string
  account: string
  vault: string
} & (
  | { kind: 'mail-thread'; id: string }
  | {
      kind: 'calendar-event'
      id: string
      calendarId: string
      start: string
      allDay: boolean
      recurrenceId?: string
    }
)

export interface Task {
  path: string
  title: string
  status: TaskStatus
  due?: string
  start?: string
  priority?: Priority
  estimate?: string
  tags: string[]
  assignees: string[]
  reminder?: string
  recurrence?: Recurrence
  order?: number
  description: string
  source?: TaskSource
  extra?: Record<string, unknown>
}

export function taskArea(task: Pick<Task, 'path'>): string {
  const cut = task.path.lastIndexOf('/')
  return cut === -1 ? '' : task.path.slice(0, cut)
}

export interface BrokenFile {
  path: string
  error: string
}

export interface ClaimedItem {
  path: string
}

export interface ClaimedFiles<T extends ClaimedItem = ClaimedItem> {
  items: T[]
  broken: BrokenFile[]
}

export interface SnapshotClaim {
  match(path: string): boolean
  parse(text: string, path: string): ClaimedItem
  normalize?(text: string): string
  checkNoteWrite?(path: string, current: string | null, next: string): void
}

export interface VaultSnapshot {
  docs: DocMeta[]
  claimed: Record<string, ClaimedFiles>
  files: FileMeta[]
  dirs: string[]
  icons: Record<string, string>
  ignored: string[]
}

export const emptyVaultSnapshot = (): VaultSnapshot => ({
  docs: [],
  claimed: {},
  files: [],
  dirs: [],
  icons: {},
  ignored: [],
})

export function claimedFiles(snapshot: VaultSnapshot, id: string): ClaimedFiles {
  return snapshot.claimed[id] ?? { items: [], broken: [] }
}
