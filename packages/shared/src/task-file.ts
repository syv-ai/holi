/**
 * The task file format: `task.<name>.md`, YAML frontmatter + a markdown body
 * that *is* the task's description (docs/features/tasks.md).
 *
 * **The title is the body's first heading**, at any level, and there is no
 * `title:` key, so there is no second place for the name to drift from.
 * `firstHeading` is the whole rule, and the filename is the fallback for a body
 * that has none.
 *
 * The file is the task: there is no record behind it, so this module is simply
 * how a `Task` is spelled on disk.
 *
 *   - parse:     file -> Task   (runs on every task in the vault, on every scan)
 *   - serialize: Task -> file   (a full rewrite; there is nothing to patch)
 *
 * Two deliberately forgiving rules:
 *
 *   - **Frontmatter is optional, and so is every key in it.** The identity is
 *     the filename, so a file the agent created with one `Write` is a valid task.
 *   - **Unknown keys are carried, never rejected** (`Task.extra`).
 *
 * It still throws `TaskFileError` for a value that is *present and wrong* (a
 * priority outside the vocabulary, a due date that is not a date): absent means
 * "not set", malformed means "you meant something and it did not land", and
 * only the second is worth interrupting for.
 */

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
  TaskStatus,
} from './types'

export class TaskFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskFileError'
  }
}

/** The filename marker. One glob (`**\/task.*.md`) finds every task in a vault,
 * and no note can become one by accident, which is why the marker is in the
 * name rather than in frontmatter a copy-paste could carry. */
export const TASK_PREFIX = 'task.'

const PRIORITIES: Priority[] = ['low', 'medium', 'high', 'urgent']
const FREQUENCIES: RecurrenceFrequency[] = ['daily', 'weekly', 'monthly', 'yearly']
const WEEKDAYS: RecurrenceWeekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** The keys this version understands. Everything else in the frontmatter lands in
 * `Task.extra` and is written back verbatim. */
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
])

const SLUG_MAX = 60
const SLUG_FALLBACK = 'task'

/** `Review the Q2 doc` -> `review-the-q2-doc`, by the shared file-name rule
 *  (`fileSlug`): lower case, dashes, æ ø å written out. Never empty, never
 *  edge-dashed, and never a `/` or `..` that would move the task into another
 *  lane or out of the vault. */
export function taskSlug(title: string): string {
  return fileSlug(title, { max: SLUG_MAX, fallback: SLUG_FALLBACK })
}

/** The end of a private task's name, `task.<name>.local.md`: the `.local.`
 * marker keeps the file on this machine (`isLocalOnlyPath`), so it is never
 * committed and never reaches anyone else's board. */
const PRIVATE_SUFFIX = '.local.md'

/** A new task's filename. `shared` says whether it syncs: a private task
 * carries the `.local.` marker. Every caller names it, because private is a
 * default of the ways a task is created, not of the format. */
export function taskFileName(title: string, shared: boolean): string {
  return `${TASK_PREFIX}${taskSlug(title)}${shared ? '.md' : PRIVATE_SUFFIX}`
}

/** The canonical path for a new task in `folder` ('' = the vault root). */
export function taskFilePath(folder: string, title: string, shared: boolean): string {
  const name = taskFileName(title, shared)
  return folder === '' ? name : `${folder}/${name}`
}

/** Is this file a task? The name decides, and nothing else does. */
export function isTaskFilePath(rel: string): boolean {
  const base = rel.split('/').at(-1) ?? ''
  return base.startsWith(TASK_PREFIX) && base.endsWith('.md')
}

/**
 * Where a private task goes to be shared with the vault: its name without the
 * marker (`task.fix-login.local.md` to `task.fix-login.md`). Null for anything
 * that is not a private task: a shared one, or a task file in a local folder,
 * or one whose marker is somewhere other than the end of its name.
 */
export function sharedTaskPath(rel: string): string | null {
  if (!rel.endsWith(PRIVATE_SUFFIX)) return null
  const shared = `${rel.slice(0, -PRIVATE_SUFFIX.length)}.md`
  return isTaskFilePath(shared) && !isLocalOnlyPath(shared) ? shared : null
}

/**
 * Is this a private task: `task.<name>.local.md`, in a folder that syncs? Only
 * the file's own name makes a task private, and a rename of it shares it. A
 * task file inside a `.local.` folder is no task at all (`isBoardTaskPath`).
 */
export function isPrivateTask(rel: string): boolean {
  return sharedTaskPath(rel) !== null
}

/**
 * Is this a file the board takes: a shared task, or a private one. Any other
 * local file named like a task (one in a `.local.` folder, a personal space the
 * watcher does not walk) stays a plain local file, as every local file is.
 */
export function isBoardTaskPath(rel: string): boolean {
  return isTaskFilePath(rel) && (!isLocalOnlyPath(rel) || isPrivateTask(rel))
}

/** Where a shared task goes to be made private: its name with the marker
 * (`task.fix-login.md` to `task.fix-login.local.md`). Null for a task that is
 * private already. */
export function privateTaskPath(rel: string): string | null {
  if (!isTaskFilePath(rel) || isLocalOnlyPath(rel)) return null
  return `${rel.slice(0, -'.md'.length)}${PRIVATE_SUFFIX}`
}

/**
 * `projects/q2/task.fix-login.md` -> `Fix login`.
 *
 * The fallback title, for a body that carries no heading. Only the first
 * character is capitalised: the slug has lost the original casing, and
 * title-casing would turn `task.fix-the-ci.md` into "Fix The Ci".
 */
export function titleFromTaskPath(rel: string): string {
  const base = rel.split('/').at(-1) ?? ''
  // The privacy marker is not part of the name.
  const stem = base
    .slice(TASK_PREFIX.length)
    .replace(/\.md$/, '')
    .replace(/\.local$/, '')
  const words = stem.replace(/-+/g, ' ').trim()
  return words === '' ? SLUG_FALLBACK : words.charAt(0).toUpperCase() + words.slice(1)
}

export function serializeTaskFile(
  // `title` is accepted and ignored: it is the body's first heading, so there is
  // nothing to write. Optional rather than required so a caller building a file
  // from scratch is not made to invent a field the format does not have.
  task: Omit<Task, 'path' | 'title'> & { path?: string; title?: string },
): string {
  // Key order is fixed so an unchanged task always serializes byte-identically.
  // The editor's watcher tells its own save from a foreign write by comparing
  // text, so an unstable serializer would make every rewrite look foreign.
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
  // Last, always: the known keys keep their fixed order so an unknown one cannot
  // reorder the file out from under the byte-stability rule above.
  for (const [key, value] of Object.entries(task.extra ?? {})) front[key] = value

  const body = task.description.trim()
  const yaml = stringifyYaml(front)
  return body === '' ? `---\n${yaml}---\n` : `---\n${yaml}---\n\n${body}\n`
}

/**
 * Parse a task file. `path` supplies the identity and the fallback title, so it
 * is required.
 */
export function parseTaskFile(text: string, path: string): Task {
  let split: ReturnType<typeof splitFrontmatter>
  try {
    split = splitFrontmatter(text)
  } catch (err) {
    // A broken fence is a broken task, reported like any other bad value.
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

  // The same readers a patch goes through (PATCH_READERS), so a file and an edit
  // are held to one vocabulary. Absent *and* null both mean "not set": a key
  // written as `due:` with nothing after it is an empty field, not a malformed one.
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

  const extra = Object.fromEntries(Object.entries(front).filter(([k]) => !KNOWN_KEYS.has(k)))
  if (Object.keys(extra).length > 0) task.extra = extra

  return task
}

/**
 * A field edit, on its way to a file. `undefined` for a key that is *present*
 * means "clear it", which is why the caller must merge by spreading rather than
 * by testing each value for undefined.
 */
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

/** The fields a patch may name, and how each one reads. Sharing these readers
 * with `parseTaskFile` is the point: an edit and a hand-written file are held to
 * the same vocabulary, so the board cannot write a file it would then refuse. */
const PATCH_READERS: Record<string, (v: unknown) => unknown> = {
  status: readStatus,
  // A stamp: the time is optional, and its absence is meaningful. The
  // validity rules live in `dates.ts` and must not be restated here.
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
    if (!Array.isArray(v) || v.some((t) => typeof t !== 'string')) {
      throw new TaskFileError('tags must be a list of strings')
    }
    return v
  },
  // Lenient like `reminder`: a hand-written `assignees: mads` or `@mads` is
  // what someone meant, and a typo must not break the whole task. A login that
  // names nobody is inert, the way an unknown tag is.
  assignees: (v) => {
    const raw = typeof v === 'string' ? [v] : v
    if (!Array.isArray(raw) || raw.some((a) => typeof a !== 'string')) {
      throw new TaskFileError('assignees must be a list of GitHub usernames')
    }
    return cleanLogins(raw as string[])
  },
  reminder: (v) => {
    // Deliberately NOT checked against the stamp shape: these readers are shared
    // with `parseTaskFile`, so a strict reader would make a hand-written
    // `reminder: 1d` break the whole task. An unparseable reminder is inert
    // (docs/features/tasks.md): it costs a notification, not a task.
    if (typeof v !== 'string') throw new TaskFileError('reminder must be a string')
    return v
  },
  recurrence: parseRecurrence,
  // Lenient, like `reminder` and for the same reason: these readers are shared
  // with `parseTaskFile`, so throwing here would break a whole task over a sort
  // key. Junk reads as no rank, and no rank sorts last.
  order: (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
  description: (v) => {
    if (typeof v !== 'string') throw new TaskFileError('description must be a string')
    return v
  },
}

/** The fields with a meaningful empty state. `null` on one of these clears it;
 * `null` anywhere else is a bug in the caller, not a value. */
const CLEARABLE = new Set(['start', 'due', 'priority', 'estimate', 'reminder', 'recurrence'])

/**
 * A status as the file says it: any word on one line. Which words a vault
 * uses is `.holi/statuses.yaml`'s to say (`statuses.ts`), and a word it does
 * not list still shows and is never rewritten, so the file format holds only
 * that there is a word.
 */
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

/** Whether `login` is among the task's assignees. */
export function isAssignedTo(task: Pick<Task, 'assignees'>, login: string | null): boolean {
  return login !== null && hasLogin(task.assignees, login)
}

/**
 * Whether the person signed in as `login` is reminded of the task: everyone
 * when it has no assignees, only them when it has some. Signed out (`null`),
 * an assigned task reminds no one here.
 */
export function remindsViewer(task: Pick<Task, 'assignees'>, login: string | null): boolean {
  return task.assignees.length === 0 || isAssignedTo(task, login)
}

/** A task whose description newly names the person (`taskMentionAdded`). */
export interface TaskMentioned {
  title: string
  /** The description's first line that names them. */
  passage: string
}

/**
 * Whether the task file `after` newly mentions `login`: its description names
 * `@login` and the same file's text `before` (null for a new task) did not. A
 * mention that was already there, or was taken out, is no news. The grammar is
 * a comment's (`mentionedLogins`); only the description is read, never a key.
 * Null for a file that does not parse as a task.
 */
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

/** A task file's body, or the whole text when its frontmatter fence is broken. */
function descriptionOf(text: string): string {
  try {
    return splitFrontmatter(text).body
  } catch (err) {
    if (err instanceof FrontmatterError) return text
    throw err
  }
}

/** A GitHub login after an `@`, at the start or after a space. */
const AT_LOGIN = /(^|\s)@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?=$|[\s.,;:!?)])/g

/**
 * `Send the tilbud @bo` → assigned to bo, titled "Send the
 * tilbud". Only logins of the vault's members count, so an `@` that is not a
 * person (`@home`, `5 @ 10`) stays in the title as written.
 */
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
  // A removed login leaves no gap before the punctuation that followed it.
  const tidied = rest
    .replace(/\s+([.,;:!?)])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return { title: tidied, assignees }
}

/**
 * Validate a field edit before it becomes a file write.
 *
 * Deliberately **stricter than the file parser**: an unknown key throws here,
 * where the parser carries it into `Task.extra`. The parser must tolerate keys
 * from a hand-edited file; a patch comes from our own UI, so an unrecognised
 * key is a typo, and silently dropping it would look like the edit did not take.
 */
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
      // Present-and-undefined. The merge spreads, so this unsets the field.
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
    // An empty selection is stored as absent, never as []: nextWeeklyWeekday
    // returns null on an empty set, so a literal empty list would silently stop
    // the recurrence rather than mean "no weekday constraint".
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

/** Always spell out `interval`, and drop empty optionals, so a recurrence
 * serializes the same bytes whether or not the writer stated the default. */
function compactRecurrence(rec: Recurrence): Record<string, unknown> {
  const out: Record<string, unknown> = { frequency: rec.frequency, interval: rec.interval }
  if (rec.weekdays?.length) out.weekdays = rec.weekdays
  if (rec.endDate !== undefined) out.endDate = rec.endDate
  return out
}

/** The plugin id task files are claimed under in the snapshot. */
export const TASKS_CLAIM = 'tasks'

/**
 * Task files as a snapshot claim: the name decides, `parseTaskFile` reads one,
 * and its canonical form is its frontmatter in the order `serializeTaskFile`
 * writes it. Unparseable means not ours to touch: a value that is present and
 * wrong is a thing to surface, not to rewrite.
 */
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

/** A task's frontmatter, as the task parser reads it, to compare two texts by. */
function taskFields(path: string, text: string): string {
  try {
    return serializeTaskFile({ ...parseTaskFile(text, path), description: '' })
  } catch (err) {
    throw new TaskFileError(`${path}: ${(err as Error).message}`)
  }
}

/**
 * A note write to a task file (a vault app's `docs.write`) changes its body
 * only. Its fields go through `tasks.update`, where done is completion and
 * every value is checked; a whole-file write could set a bare `status: done`
 * and end a recurring series, or a value the board cannot read. A new task is
 * `tasks.create`'s.
 */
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

/** The tasks and broken task files in `snapshot`. */
export function snapshotTasks(snapshot: VaultSnapshot): ClaimedFiles<Task> {
  return claimedFiles(snapshot, TASKS_CLAIM) as ClaimedFiles<Task>
}
