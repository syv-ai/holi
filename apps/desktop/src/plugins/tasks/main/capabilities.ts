import { readFile } from 'node:fs/promises'
import { completeTask, hasLogin, isClosedStatus, isOverdue } from '@holi/shared'
import {
  isPrivateTask,
  isTaskFilePath,
  parseTaskFile,
  parseTaskPatch,
  serializeTaskFile,
  sharedTaskPath,
  snapshotTasks,
  taskFilePath,
  type TaskPatch,
  taskSlug,
} from '@holi/shared'
import { setFirstHeading, type VaultRelPath, vaultRelPath } from '@holi/shared'
import { type Task, type TaskSource } from '@holi/shared'
import {
  absPathFor,
  cap,
  completionStatuses,
  readVaultStatuses,
  type CapabilityContext,
  CapabilityError,
  flagParam,
  knownPath,
  paramsObject,
  pathParams,
  readableOrNull,
  removeDocFile,
  refuseLinked,
  refuseUnconfirmedShare,
  renameNote,
  UnconfirmedShareError,
  stringParam,
  lockPath,
  typedVaultPath,
  withFileLock,
  withFileLocks,
  writableFile,
  writablePath,
  writeAtomic,
} from '../../../main/plugin-api'
import { readTaskText, taskDoneOp } from './task-done'

export const TASKS_NAMESPACES = ['tasks'] as const

export interface TaskCapabilitiesDeps {
  today(): string
}

export interface CreateTaskInput {
  title: string
  folder?: string
  shared?: boolean
  status?: string
  description?: string
  source?: TaskSource
  extra?: Record<string, unknown>
}

const CREATE_FIELDS = [
  'start',
  'due',
  'priority',
  'estimate',
  'tags',
  'assignees',
  'reminder',
  'recurrence',
]

function patchOf(raw: unknown): TaskPatch {
  try {
    return parseTaskPatch(raw)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', (err as Error).message)
  }
}

function safe(path: string): VaultRelPath {
  try {
    return vaultRelPath(path)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', (err as Error).message)
  }
}

function optionalString(p: Record<string, unknown>, key: string): string | undefined {
  const value = p[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new CapabilityError('BAD_REQUEST', `${key} must be text`)
  return value
}

async function readTask(root: string, rel: VaultRelPath): Promise<Task> {
  const text = await readTaskText(root, rel)
  if (text === null) throw new CapabilityError('NOT_FOUND', rel)
  try {
    return parseTaskFile(text, rel)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', `${rel}: ${(err as Error).message}`)
  }
}

function appTaskPath(path: string): VaultRelPath {
  const rel = safe(path)
  const judged = isPrivateTask(rel) ? sharedTaskPath(rel) : rel
  if (judged === null) throw new CapabilityError('FORBIDDEN', path)
  try {
    writablePath(judged)
  } catch {
    throw new CapabilityError('FORBIDDEN', path)
  }
  if (!isTaskFilePath(rel)) throw new CapabilityError('BAD_REQUEST', `${rel} is not a task file`)
  return rel
}

async function createTaskFile(
  ctx: CapabilityContext,
  folder: string,
  title: string,
  shared: boolean,
  text: string,
): Promise<VaultRelPath> {
  const slug = taskSlug(title)
  for (let n = 1; n <= 1000; n++) {
    const name = n === 1 ? slug : `${slug}-${n}`
    const rel = safe(taskFilePath(folder, name, shared))
    const twin = safe(taskFilePath(folder, name, !shared))
    const abs =
      ctx.bundle !== null
        ? await writableFile(ctx, appTaskPath(rel))
        : await lockPath(ctx.root, rel)
    const created = await withFileLock(abs, async () => {
      if ((await readFile(abs, 'utf8').catch(() => null)) !== null) return false
      if ((await readFile(absPathFor(ctx.root, twin), 'utf8').catch(() => null)) !== null) {
        return false
      }
      await writeAtomic(ctx.root, rel, text, ctx.assertCurrent)
      return true
    })
    if (created) return rel
  }
  throw new CapabilityError('BAD_REQUEST', `too many tasks named like: ${title}`)
}

export interface MoveTaskInput {
  path: string
  folder: string
  status?: string
  order?: number
  share?: boolean
}

export const taskCapabilities = (deps: TaskCapabilitiesDeps) => {
  const patched = async (root: string, task: Task, patch: TaskPatch): Promise<Task> => {
    const next = { ...task, ...patch }
    if (patch.status === undefined) return next
    const statuses = await readVaultStatuses(root)
    if (!isClosedStatus(statuses, patch.status)) return next
    return {
      ...next,
      ...completeTask(next, deps.today(), completionStatuses(statuses, patch.status)),
    }
  }

  return {
    'tasks.create': cap({
      doors: ['ui', 'app', 'cli'],
      cli: {
        args: ['title', 'folder?'],
        flags: ['shared'],
        summary: 'add a task in a folder (the vault root); private to this machine unless --shared',
      },
      writes: true,
      params: (raw): CreateTaskInput => {
        const p = paramsObject(raw)
        const extra = p.extra ?? {}
        if (typeof extra !== 'object' || extra === null || Array.isArray(extra)) {
          throw new CapabilityError('BAD_REQUEST', 'extra must be an object')
        }
        const input: CreateTaskInput = {
          title: stringParam(p, 'title'),
          shared: flagParam(p, 'shared'),
          extra: extra as Record<string, unknown>,
        }
        const folder = optionalString(p, 'folder')
        const status = optionalString(p, 'status')
        const description = optionalString(p, 'description')
        if (folder !== undefined) input.folder = folder
        if (status !== undefined) input.status = status
        if (description !== undefined) input.description = description
        if (p.source !== undefined) input.source = p.source as TaskSource
        return input
      },
      run: async (ctx, input): Promise<{ path: string }> => {
        const patch = patchOf({
          ...Object.fromEntries(
            Object.entries(input.extra ?? {}).filter(([key]) => CREATE_FIELDS.includes(key)),
          ),
          status: input.status ?? 'todo',
        })
        const text = serializeTaskFile({
          ...patch,
          status: patch.status ?? 'todo',
          tags: patch.tags ?? [],
          assignees: patch.assignees ?? [],
          description: setFirstHeading(input.description ?? '', input.title),
          ...(input.source === undefined ? {} : { source: input.source }),
        })
        try {
          parseTaskFile(text, 'task.source.md')
        } catch (err) {
          throw new CapabilityError('BAD_REQUEST', (err as Error).message)
        }
        const rel = await createTaskFile(
          ctx,
          input.folder ?? '',
          input.title,
          input.shared === true,
          text,
        )
        return { path: rel }
      },
      text: (r) => (isPrivateTask(r.path) ? `private: ${r.path}` : `shared: ${r.path}`),
    }),

    'tasks.list': cap({
      doors: ['app', 'cli'],
      cli: {
        args: [],
        flags: ['overdue', 'open'],
        values: ['assignee', 'due'],
        summary:
          'list tasks; --due today and --overdue filter by due date; --assignee <login> and --open filter assignments and status',
      },
      params: (raw): { due?: string; overdue?: boolean; assignee?: string; open?: boolean } => {
        const p = paramsObject(raw)
        const due = optionalString(p, 'due')
        if (due !== undefined && due !== 'today') {
          throw new CapabilityError('BAD_REQUEST', 'due must be today')
        }
        const overdue = flagParam(p, 'overdue')
        const assignee = optionalString(p, 'assignee')
        const open = flagParam(p, 'open')
        return { due, overdue, assignee, open }
      },
      run: async (ctx, filters): Promise<Task[]> => {
        const tasks = snapshotTasks(await ctx.snapshot()).items
        const readable =
          ctx.bundle === null ? tasks : tasks.filter((t) => readableOrNull(t.path) !== null)
        const today = deps.today()
        const statuses = await readVaultStatuses(ctx.root)
        const now = new Date()
        const localNow = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
        return readable.filter((task) => {
          if (filters.assignee !== undefined && !hasLogin(task.assignees, filters.assignee))
            return false
          if (filters.open && isClosedStatus(statuses, task.status)) return false
          if (filters.due === 'today' && task.due?.slice(0, 10) !== today) return false
          if (
            filters.overdue &&
            (!task.due || isClosedStatus(statuses, task.status) || !isOverdue(task.due, localNow))
          )
            return false
          return true
        })
      },
      text: (tasks) =>
        tasks
          .map(
            (t) =>
              `${t.status}\t${t.title}\t${t.path}${t.due ? `\tdue ${t.due}` : ''}${isPrivateTask(t.path) ? '\tprivate' : ''}`,
          )
          .join('\n'),
    }),

    'tasks.complete': cap({
      doors: ['app', 'cli'],
      cli: {
        args: ['path'],
        summary: 'complete a task file; a recurring one rolls forward to its next occurrence',
      },
      writes: true,
      params: pathParams,
      run: async (ctx, { path }) => {
        const rel = await knownPath(ctx, typedVaultPath(ctx.root, path))
        const abs =
          ctx.bundle !== null
            ? await writableFile(ctx, appTaskPath(rel))
            : await lockPath(ctx.root, rel)
        const result = await withFileLock(abs, () =>
          taskDoneOp(ctx.root, rel, deps.today(), ctx.assertCurrent),
        )
        if (!result.ok) throw new CapabilityError('BAD_REQUEST', result.error)
        return result
      },
      text: (r) => (r.status === 'done' ? `done: ${r.path}` : `next: ${r.path} due ${r.due}`),
    }),

    'tasks.update': cap({
      doors: ['ui', 'app'],
      writes: true,
      params: (raw): { path: string; patch: TaskPatch } => {
        const p = paramsObject(raw)
        return { path: stringParam(p, 'path'), patch: patchOf(p.patch ?? {}) }
      },
      run: async (ctx, { path, patch }): Promise<Task> => {
        let rel: VaultRelPath
        let abs: string
        if (ctx.bundle !== null) {
          if ('description' in patch) {
            throw new CapabilityError(
              'BAD_REQUEST',
              "a task's text is not a field: write it as a note (docs.write)",
            )
          }
          rel = appTaskPath(path)
          abs = await writableFile(ctx, rel)
        } else {
          rel = safe(path)
          abs = await lockPath(ctx.root, rel)
        }
        return withFileLock(abs, async () => {
          const next = await patched(ctx.root, await readTask(ctx.root, rel), patch)
          await writeAtomic(ctx.root, rel, serializeTaskFile(next), ctx.assertCurrent)
          return next
        })
      },
    }),

    'tasks.move': cap({
      doors: ['ui'],
      writes: true,
      params: (raw): MoveTaskInput => {
        const p = paramsObject(raw)
        const folder = p.folder
        if (typeof folder !== 'string')
          throw new CapabilityError('BAD_REQUEST', 'folder is required')
        const input: MoveTaskInput = { path: stringParam(p, 'path'), folder }
        const status = optionalString(p, 'status')
        if (status !== undefined) input.status = status
        if (p.order !== undefined) input.order = p.order as number
        if (p.share === true) input.share = true
        return input
      },
      run: async (ctx, input): Promise<Task> => {
        const from = safe(input.path)
        const basename = from.slice(from.lastIndexOf('/') + 1)
        const to = safe(input.folder ? `${input.folder}/${basename}` : basename)
        for (const rel of [from, to]) await refuseLinked(ctx.root, rel)
        const fieldPatch = {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.order !== undefined ? { order: input.order } : {}),
        }
        const hasPatch = Object.keys(fieldPatch).length > 0

        if (to === from && !hasPatch) return readTask(ctx.root, to)
        if (
          to !== from &&
          (await readFile(absPathFor(ctx.root, to), 'utf8').catch(() => null)) !== null
        ) {
          throw new CapabilityError('CONFLICT', `already exists: ${to}`)
        }
        const share = input.share === true
        if (to !== from) {
          await refuseUnconfirmedShare(ctx.root, share, [{ from, to }]).catch((error: unknown) => {
            throw error instanceof UnconfirmedShareError
              ? new CapabilityError('FORBIDDEN', error.message)
              : error
          })
        }
        if (hasPatch) {
          await withFileLock(await lockPath(ctx.root, from), async () => {
            const next = await patched(
              ctx.root,
              await readTask(ctx.root, from),
              patchOf(fieldPatch),
            )
            await writeAtomic(ctx.root, from, serializeTaskFile(next))
          })
        }
        if (to !== from) await renameNote(ctx.root, from, to, { share })
        return readTask(ctx.root, to)
      },
    }),

    'tasks.delete': cap({
      doors: ['ui'],
      writes: true,
      params: pathParams,
      run: async (ctx, { path }) => {
        const rel = safe(path)
        await withFileLocks(ctx.root, [rel], async () => {
          await refuseLinked(ctx.root, rel)
          await removeDocFile(ctx.root, rel)
        })
        return { ok: true as const }
      },
    }),
  }
}
