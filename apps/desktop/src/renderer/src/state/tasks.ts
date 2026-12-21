import type { Task, TaskStatus } from '@holi/shared'
import {
  isClosedStatus,
  isOverdue,
  movesThatShare,
  privateTaskPath,
  sharedTaskPath,
  snapshotTasks,
  stampDate,
} from '@holi/shared'
import { atom } from 'jotai'
import { flushSync } from 'react-dom'
import { flushAllBuffers, freezeBuffers } from '@/lib/buffer-registry'
import { capClient, type UiCapability } from '@/lib/cap-client'
import { confirmShareAtom } from './share-confirm'
import { shellWorkspaceAtom } from './shell-tabs'
import { closeTabsWhere } from './shell-workspace'
import { tabPath } from './tab-descriptor'
import { trpc } from '@/lib/trpc'
import { activeStatusesAtom, isClosedAtom } from './planning'
import { nowAtom, todayAtom } from './clock'
import {
  activeRemoteAtom,
  loadSnapshotAtom,
  openedRemoteAtom,
  renameNoteAtom,
  snapshotAtom,
} from './vaults'

export const snapshotTasksAtom = atom((get) => snapshotTasks(get(snapshotAtom)))

export const tasksAtom = atom<Map<string, Task>>(
  (get) => new Map(get(snapshotTasksAtom).items.map((t) => [t.path, t])),
)

export const taskTagsAtom = atom((get) =>
  [...new Set(get(snapshotTasksAtom).items.flatMap((t) => t.tags))].sort((a, b) =>
    a.localeCompare(b),
  ),
)

export const taskProjectsAtom = atom((get) => {
  const dirs = get(snapshotAtom).dirs
  const all = new Set<string>()
  for (const dir of dirs) {
    if (dir !== '' && !dir.split('/').some((part) => part.startsWith('.'))) all.add(dir)
  }
  for (const task of get(snapshotTasksAtom).items) {
    const slash = task.path.lastIndexOf('/')
    const folder = slash === -1 ? '' : task.path.slice(0, slash)
    if (folder !== '' && !folder.split('/').some((part) => part.startsWith('.'))) all.add(folder)
  }
  return [...all].sort((a, b) => a.localeCompare(b))
})

export const brokenTasksAtom = atom((get) => get(snapshotTasksAtom).broken)

export const openTaskCountAtom = atom((get) => {
  const isClosed = get(isClosedAtom)
  return get(snapshotTasksAtom).items.filter((t) => !isClosed(t.status)).length
})

export const taskDueAttentionAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  if (!remote || get(openedRemoteAtom) !== remote) return null

  const statuses = get(activeStatusesAtom)
  if (statuses === null) return null

  const tasks = get(snapshotTasksAtom).items
  const isClosed = (status: string) => isClosedStatus(statuses, status)
  const now = get(nowAtom)
  const today = get(todayAtom)
  let open = 0
  let overdue = 0
  let dueToday = 0

  for (const task of tasks) {
    if (isClosed(task.status)) continue
    open += 1
    if (task.due === undefined || stampDate(task.due) === null) continue
    if (isOverdue(task.due, now)) overdue += 1
    else if (stampDate(task.due) === today) dueToday += 1
  }

  return { open, overdue, dueToday, due: overdue + dueToday }
})

type TaskVerbs = {
  'tasks.create': UiCapability<
    {
      title: string
      folder?: string
      shared?: boolean
      status?: string
      description?: string
      extra?: Record<string, unknown>
    },
    { path: string }
  >
  'tasks.update': UiCapability<{ path: string; patch: Record<string, unknown> }, Task>
  'tasks.move': UiCapability<
    { path: string; folder: string; status?: string; order?: number; share?: boolean },
    Task
  >
  'tasks.delete': UiCapability<{ path: string }, unknown>
}

const tasksCap = capClient<TaskVerbs>('tasks')

export const createTaskAtom = atom(
  null,
  async (
    get,
    set,
    input: {
      title: string
      status: TaskStatus
      folder: string
      description?: string
      shared?: boolean
      extra?: Partial<
        Pick<
          Task,
          | 'due'
          | 'start'
          | 'priority'
          | 'estimate'
          | 'tags'
          | 'assignees'
          | 'reminder'
          | 'recurrence'
        >
      >
    },
  ) => {
    const remote = get(activeRemoteAtom)
    if (!remote) return null
    const { path } = await tasksCap.create(remote, input)
    await set(loadSnapshotAtom)
    return path
  },
)

export const patchTaskAtom = atom(
  null,
  async (get, set, path: string, patch: Record<string, unknown>) => {
    const remote = get(activeRemoteAtom)
    if (!remote) return
    await tasksCap.update(remote, { path, patch })
    await set(loadSnapshotAtom)
  },
)

export const rankTasksAtom = atom(
  null,
  async (get, set, ranks: { path: string; order: number }[]) => {
    const remote = get(activeRemoteAtom)
    if (!remote || ranks.length === 0) return
    await Promise.all(
      ranks.map(({ path, order }) => tasksCap.update(remote, { path, patch: { order } })),
    )
    await set(loadSnapshotAtom)
  },
)

export const setTaskStatusAtom = atom(null, (_get, set, path: string, status: TaskStatus) =>
  set(patchTaskAtom, path, { status }),
)

export const moveTaskAtom = atom(
  null,
  async (
    get,
    set,
    path: string,
    folder: string,
    status?: TaskStatus,
    order?: number,
  ): Promise<string | null> => {
    const remote = get(activeRemoteAtom)
    if (!remote) return null
    const name = path.slice(path.lastIndexOf('/') + 1)
    const move = { from: path, to: folder === '' ? name : `${folder}/${name}` }
    const share = movesThatShare([move]).length > 0
    if (share && !(await set(confirmShareAtom, { remote, moves: [move] }))) return null
    if (get(activeRemoteAtom) !== remote) return null
    const moved = await tasksCap.move(remote, {
      path,
      folder,
      ...(share ? { share } : {}),
      ...(status === undefined ? {} : { status }),
      ...(order === undefined ? {} : { order }),
    })
    await set(loadSnapshotAtom)
    return moved.path
  },
)

export const deleteTasksAtom = atom(null, async (get, set, paths: readonly string[]) => {
  const remote = get(activeRemoteAtom)
  if (!remote || paths.length === 0) return

  await flushAllBuffers()
  await trpc.sync.commitNow.mutate()
  const release = freezeBuffers()
  const deleted: string[] = []
  try {
    await flushAllBuffers()
    const results = await Promise.allSettled(
      paths.map(async (path) => {
        await tasksCap.delete(remote, { path })
        deleted.push(path)
      }),
    )
    if (deleted.length > 0) {
      const gone = new Set(deleted)
      flushSync(() => {
        set(shellWorkspaceAtom, (workspace) =>
          closeTabsWhere(workspace, (key) => gone.has(tabPath(key) ?? '')),
        )
      })
    }
    await set(loadSnapshotAtom)
    if (results.some((result) => result.status === 'rejected')) {
      throw results.find((result) => result.status === 'rejected')?.reason
    }
    await trpc.sync.commitNow.mutate()
  } finally {
    release()
  }
})

export const shareTaskAtom = atom(null, async (_get, set, path: string) => {
  const to = sharedTaskPath(path)
  if (to === null) return null
  if ((await set(renameNoteAtom, { from: path, to })) === 'declined') return null
  return to
})

export const makeTaskPrivateAtom = atom(null, async (_get, set, path: string) => {
  const to = privateTaskPath(path)
  if (to === null) return null
  await set(renameNoteAtom, { from: path, to, localLinksOnly: true })
  return to
})
