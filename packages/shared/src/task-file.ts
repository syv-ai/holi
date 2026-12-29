import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { parseStamp } from './dates'
import { isEstimate } from './estimate'
import { fileSlug } from './file-slug'
import { firstHeading } from './headings'
import { FrontmatterError, splitFrontmatter } from './frontmatter'
import { cleanLogins, hasLogin, mentionedLogins, sameLogin } from './logins'
import { isLocalOnlyPath } from './path-safety'
import { claimedFiles, type ClaimedFiles, type SnapshotClaim, type VaultSnapshot } from './types'
import type {
  Priority,
  Recurrence,
  RecurrenceFrequency,
  RecurrenceWeekday,
  Task,
  TaskSource,
  TaskStatus,
} from './types'

export class TaskFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskFileError'
  }
}

export const TASK_PREFIX = 'task.'

const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'urgent']
const FREQUENCIES: RecurrenceFrequency[] = ['daily', 'weekly', 'monthly', 'yearly']
const WEEKDAYS: RecurrenceWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const KNOWN_KEYS = new Set([
  'status',
  'start',
  'due',
  'priority',
  'estimate',
  'tags',
  'assignees',
  'reminder',
  'recurrence',
  'order',
  'holiSource',
])

const SLUG_MAX = 60
const SLUG_FALLBACK = 'task'

export function taskSlug(title: string): string {
  return fileSlug(title, { max: SLUG_MAX, fallback: SLUG_FALLBACK })
}

const PRIVATE_SUFFIX = '.local.md'

export function taskFileName(title: string, shared: boolean): string {
  return `${TASK_PREFIX}${taskSlug(title)}${shared ? '.md' : PRIVATE_SUFFIX}`
}

export function taskFilePath(folder: string, title: string, shared: boolean): string {
  const name = taskFileName(title, shared)
  return folder === '' ? name : `${folder}/${name}`
}

export function isTaskFilePath(rel: string): boolean {
  const base = rel.split('/').at(-1) ?? ''
  return base.startsWith(TASK_PREFIX) && base.endsWith('.md')
}

export function sharedTaskPath(rel: string): string | null {
  if (!rel.endsWith(PRIVATE_SUFFIX)) return null
  const shared = `${rel.slice(0, -PRIVATE_SUFFIX.length)}.md`
  return isTaskFilePath(shared) && !isLocalOnlyPath(shared) ? shared : null
}

export function isPrivateTask(rel: string): boolean {
  return sharedTaskPath(rel) !== null
}

export function isBoardTaskPath(rel: string): boolean {
  return isTaskFilePath(rel) && (!isLocalOnlyPath(rel) || isPrivateTask(rel))
}

export function privateTaskPath(rel: string): string | null {
  if (!isTaskFilePath(rel) || isLocalOnlyPath(rel)) return null
  return `${rel.slice(0, -'.md'.length)}${PRIVATE_SUFFIX}`
}

export function titleFromTaskPath(rel: string): string {
  const base = rel.split('/').at(-1) ?? ''
  const stem = base
    .slice(TASK_PREFIX.length)
    .replace(/\.md$/, '')
    .replace(/\.local$/, '')
  const words = stem.replace(/-+/g, ' ').trim()
  return words === '' ? SLUG_FALLBACK : words.charAt(0).toUpperCase() + words.slice(1)
}

export function serializeTaskFile(
  task: Omit<Task, 'path' | 'title'> & { path?: string; title?: string },
): string {
  const front: Record<string, unknown> = { status: task.status }

  if (task.start !== undefined) front.start = task.start
  if (task.due !== undefined) front.due = task.due
  if (task.priority !== undefined) front.priority = task.priority
  if (task.estimate !== undefined) front.estimate = task.estimate
  if (task.tags.length) front.tags = task.tags
  if (task.assignees.length) front.assignees = task.assignees
  if (task.reminder !== undefined) front.reminder = task.reminder
  if (task.recurrence !== undefined) front.recurrence = compactRecurrence(task.recurrence)
  if (task.order !== undefined) front.order = task.order
  if (task.source !== undefined) front.holiSource = task.source
  for (const [key, value] of Object.entries(task.extra ?? {})) front[key] = value

  const body = task.description.trim()
  const yaml = stringifyYaml(front)
  return body === '' ? `---\n${yaml}---\n` : `---\n${yaml}---\n\n${body}\n`
}

export function parseTaskFile(text: string, path: string): Task {
  let split: ReturnType<typeof splitFrontmatter>
  try {
    split = splitFrontmatter(text)
  } catch (err) {
    if (err instanceof FrontmatterError) throw new TaskFileError(err.message)
    throw err
  }
  const { yaml, body } = split

  let front: Record<string, unknown> = {}
  if (yaml !== null) {
    let raw: unknown
    try {
      raw = parseYaml(yaml)
    } catch (err) {
      throw new TaskFileError(`frontmatter is not valid YAML: ${(err as Error).message}`)
    }
    if (raw !== null && raw !== undefined) {
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw new TaskFileError('frontmatter must be a YAML map')
      }
      front = raw as Record<string, unknown>
    }
  }

  const task: Task = {
    path,
    title: firstHeading(body) ?? titleFromTaskPath(path),
    status: front.status === undefined ? 'todo' : readStatus(front.status),
    tags: [],
    assignees: [],
    description: body,
  }

  for (const key of [
    'start',
    'due',
    'priority',
    'estimate',
    'tags',
    'assignees',
    'reminder',
    'recurrence',
    'order',
  ] as const) {
    const value = front[key]
    if (value === undefined || value === null) continue
    Object.assign(task, { [key]: PATCH_READERS[key]!(value) })
  }

  if (front.holiSource !== undefined) task.source = readTaskSource(front.holiSource)

  const extra = Object.fromEntries(Object.entries(front).filter(([k]) => !KNOWN_KEYS.has(k)))
  if (Object.keys(extra).length > 0) task.extra = extra

  return task
}

function readTaskSource(value: unknown): TaskSource {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TaskFileError('source must be an object')
  }
  const source = value as Record<string, unknown>
  const nonempty = (key: string) => {
    const item = source[key]
    if (typeof item !== 'string' || item.trim() === '') {
      throw new TaskFileError(`source.${key} must be a non-empty string`)
    }
    return item
  }
  const provider = nonempty('provider')
  const account = nonempty('account')
  const vault = nonempty('vault')
  const id = nonempty('id')
  if (source.kind === 'mail-thread') return { kind: 'mail-thread', provider, account, vault, id }
  if (source.kind === 'calendar-event') {
    const calendarId = nonempty('calendarId')
    const start = nonempty('start')
    if (!Number.isFinite(Date.parse(start))) throw new TaskFileError('source.start must be a date')
    if (typeof source.allDay !== 'boolean') {
      throw new TaskFileError('source.allDay must be a boolean')
    }
    if (source.recurrenceId !== undefined && typeof source.recurrenceId !== 'string') {
      throw new TaskFileError('source.recurrenceId must be a string')
    }
    return {
      kind: 'calendar-event',
      provider,
      account,
      vault,
      id,
      calendarId,
      start,
      allDay: source.allDay,
      ...(source.recurrenceId === undefined ? {} : { recurrenceId: source.recurrenceId }),
    }
  }
  throw new TaskFileError('source.kind must be mail-thread or calendar-event')
}

export type TaskPatch = Partial<
  Pick<
    Task,
    | 'status'
    | 'start'
    | 'due'
    | 'priority'
    | 'estimate'
    | 'tags'
    | 'assignees'
    | 'reminder'
    | 'recurrence'
    | 'order'
    | 'description'
  >
>

const PATCH_READERS: Record<string, (v: unknown) => unknown> = {
  status: readStatus,
  due: (v) => readStamp(v, 'due'),
  start: (v) => readStamp(v, 'start'),
  priority: (v) => enumOf(v, PRIORITIES, 'priority'),
  estimate: (v) => {
    if (typeof v !== 'string' || !isEstimate(v)) {
      throw new TaskFileError(
        `estimate must be a number and m, h, d or w (30m, 2d), got: ${JSON.stringify(v)}`,
      )
    }
    return v
  },
  tags: (v) => {
    if (
      !Array.isArray(v) ||
      v.some((t) => typeof t !== 'string' && !(typeof t === 'number' && Number.isFinite(t)))
    ) {
      throw new TaskFileError('tags must be a list of strings or finite numbers')
    }
    return v.map(String)
  },
  assignees: (v) => {
    const raw = typeof v === 'string' ? [v] : v
    if (!Array.isArray(raw) || raw.some((a) => typeof a !== 'string')) {
      throw new TaskFileError('assignees must be a list of GitHub usernames')
    }
    return cleanLogins(raw as string[])
  },
  reminder: (v) => {
    if (typeof v !== 'string') throw new TaskFileError('reminder must be a string')
    return v
  },
  recurrence: parseRecurrence,
  order: (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
  description: (v) => {
    if (typeof v !== 'string') throw new TaskFileError('description must be a string')
    return v
  },
}

const CLEARABLE = new Set(['start', 'due', 'priority', 'estimate', 'reminder', 'recurrence'])

function readStatus(v: unknown): TaskStatus {
  if (typeof v !== 'string' || v.trim() === '' || /[\r\n]/.test(v)) {
    throw new TaskFileError(`status must be a word, got: ${JSON.stringify(v)}`)
  }
  return v.trim()
}

function readStamp(v: unknown, field: string): string {
  if (typeof v !== 'string' || parseStamp(v) === null) {
    throw new TaskFileError(
      `${field} must be YYYY-MM-DD or YYYY-MM-DDTHH:MM, got: ${JSON.stringify(v)}`,
    )
  }
  return v
}

export function isAssignedTo(task: Pick<Task, 'assignees'>, login: string | null): boolean {
  return login !== null && hasLogin(task.assignees, login)
}

export function remindsViewer(task: Pick<Task, 'assignees'>, login: string | null): boolean {
  return task.assignees.length === 0 || isAssignedTo(task, login)
}

export interface TaskMentioned {
  title: string
  passage: string
}

export function taskMentionAdded(
  before: string | null,
  after: string,
  path: string,
  login: string,
): TaskMentioned | null {
  let task: Task
  try {
    task = parseTaskFile(after, path)
  } catch (err) {
    if (err instanceof TaskFileError) return null
    throw err
  }
  const names = (text: string) => mentionedLogins(text).includes(login.toLowerCase())
  const passage = task.description.split('\n').find(names)
  if (passage === undefined) return null
  if (before !== null && names(descriptionOf(before))) return null
  return { title: task.title, passage: passage.trim() }
}

function descriptionOf(text: string): string {
  try {
    return splitFrontmatter(text).body
  } catch (err) {
    if (err instanceof FrontmatterError) return text
    throw err
  }
}

const AT_LOGIN = /(^|\s)@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?=$|[\s.,;:!?)])/g

export function assigneesInTitle(
  title: string,
  members: readonly string[],
): { title: string; assignees: string[] } {
  const assignees: string[] = []
  const rest = title.replace(AT_LOGIN, (whole, lead: string, login: string) => {
    const member = members.find((m) => sameLogin(m, login))
    if (member === undefined) return whole
    if (!hasLogin(assignees, member)) assignees.push(member)
    return lead
  })
  const tidied = rest
    .replace(/\s+([.,;:!?)])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return { title: tidied, assignees }
}

export function parseTaskPatch(raw: unknown): TaskPatch {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TaskFileError('patch must be an object')
  }
  const patch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const read = PATCH_READERS[key]
    if (read === undefined) throw new TaskFileError(`unknown field: ${key}`)
    if (value === null) {
      if (!CLEARABLE.has(key)) throw new TaskFileError(`${key} cannot be cleared`)
      patch[key] = undefined
      continue
    }
    patch[key] = read(value)
  }
  return patch as TaskPatch
}

function enumOf<T extends string>(value: unknown, allowed: T[], field: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new TaskFileError(
      `${field} must be one of ${allowed.join(' | ')}, got: ${JSON.stringify(value)}`,
    )
  }
  return value as T
}

function parseRecurrence(value: unknown): Recurrence {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskFileError('recurrence must be a map')
  }
  const rec = value as Record<string, unknown>
  const frequency = enumOf(rec.frequency, FREQUENCIES, 'recurrence.frequency')

  const interval = rec.interval ?? 1
  if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 1) {
    throw new TaskFileError(
      `recurrence.interval must be an integer >= 1, got: ${JSON.stringify(rec.interval)}`,
    )
  }

  const out: Recurrence = { frequency, interval }

  if (rec.weekdays !== undefined && rec.weekdays !== null) {
    if (!Array.isArray(rec.weekdays)) {
      throw new TaskFileError('recurrence.weekdays must be a list')
    }
    const days = rec.weekdays.map((d) => enumOf(d, WEEKDAYS, 'recurrence.weekdays[]'))
    if (days.length) out.weekdays = days
  }
  if (rec.endDate !== undefined && rec.endDate !== null) {
    if (typeof rec.endDate !== 'string' || !DATE_RE.test(rec.endDate)) {
      throw new TaskFileError(
        `recurrence.endDate must be YYYY-MM-DD, got: ${JSON.stringify(rec.endDate)}`,
      )
    }
    out.endDate = rec.endDate
  }
  return out
}

function compactRecurrence(rec: Recurrence): Record<string, unknown> {
  const out: Record<string, unknown> = { frequency: rec.frequency, interval: rec.interval }
  if (rec.weekdays?.length) out.weekdays = rec.weekdays
  if (rec.endDate !== undefined) out.endDate = rec.endDate
  return out
}

export const TASKS_CLAIM = 'tasks'

export const taskClaim: SnapshotClaim = {
  match: isBoardTaskPath,
  parse: (text, path) => parseTaskFile(text, path),
  normalize(text) {
    try {
      return serializeTaskFile(parseTaskFile(text, 'task.x.md'))
    } catch {
      return text
    }
  },
  checkNoteWrite: sameTaskFields,
}

function taskFields(path: string, text: string): string {
  try {
    return serializeTaskFile({ ...parseTaskFile(text, path), description: '' })
  } catch (err) {
    throw new TaskFileError(`${path}: ${(err as Error).message}`)
  }
}

function sameTaskFields(path: string, current: string | null, text: string): void {
  if (current === null) {
    throw new TaskFileError(`a task is created with tasks.create: ${path}`)
  }
  if (taskFields(path, text) !== taskFields(path, current)) {
    throw new TaskFileError(
      `a task's fields change with tasks.update; docs.write keeps its frontmatter as it is: ${path}`,
    )
  }
}

export function snapshotTasks(snapshot: VaultSnapshot): ClaimedFiles<Task> {
  return claimedFiles(snapshot, TASKS_CLAIM) as ClaimedFiles<Task>
}
