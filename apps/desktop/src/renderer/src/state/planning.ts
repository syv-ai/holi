import {
  DEFAULT_STATUSES,
  isClosedStatus,
  parseStatusesFile,
  STATUSES_FILE,
  type StatusDef,
} from '@holi/shared'
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { useEffect } from 'react'
import {
  boardColumns,
  EMPTY_PLANNING_FILTER,
  type PlanningFilter,
  type PlanningSort,
} from '@/lib/planning'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, activeRemoteRevisionValueAtom, snapshotAtom } from './vaults'

export type Loadable<T> =
  | { state: 'loading' }
  | { state: 'ready'; value: T; warnings: string[] }
  | { state: 'error'; message: string }

export const statusesFileAtom = atom<Loadable<StatusDef[]>>({ state: 'loading' })
type StatusesRead = {
  remote: string
  revision: number
  stamp: string | null
  retry: number
  file: Loadable<StatusDef[]>
}
const statusesReadAtom = atom<StatusesRead | null>(null)
/** @public */
export const recordStatusesReadAtom = atom(null, (_get, set, read: StatusesRead) =>
  set(statusesReadAtom, read),
)

export const statusesAtom = atom<readonly StatusDef[]>((get) => {
  const file = get(statusesFileAtom)
  return file.state === 'ready' ? file.value : DEFAULT_STATUSES
})

export const isClosedAtom = atom((get) => {
  const statuses = get(statusesAtom)
  return (status: string) => isClosedStatus(statuses, status)
})

const statusesStampAtom = atom(
  (get) => get(snapshotAtom).files.find((f) => f.path === STATUSES_FILE)?.updatedAt ?? null,
)

const retryAtom = atom(0)
export const retryPlanningFilesAtom = atom(null, (_get, set) => set(retryAtom, (n) => n + 1))

export const activeStatusesAtom = atom<readonly StatusDef[] | null>((get) => {
  const remote = get(activeRemoteAtom)
  const revision = get(activeRemoteRevisionValueAtom)
  const stamp = get(statusesStampAtom)
  const retry = get(retryAtom)
  const read = get(statusesReadAtom)
  if (
    !remote ||
    !read ||
    read.remote !== remote ||
    read.revision !== revision ||
    read.stamp !== stamp ||
    read.retry !== retry
  )
    return null
  if (read.file.state === 'loading') return null
  return read.file.state === 'ready' ? read.file.value : DEFAULT_STATUSES
})

async function readText(remote: string, path: string, exists: boolean): Promise<string | null> {
  if (!exists) return null
  return trpc.notes.read.query({ remote, path })
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function usePlanningFiles(): void {
  const remote = useAtomValue(activeRemoteAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const stamp = useAtomValue(statusesStampAtom)
  const retry = useAtomValue(retryAtom)
  const setStatuses = useSetAtom(statusesFileAtom)
  const recordStatusesRead = useSetAtom(recordStatusesReadAtom)

  useEffect(() => {
    if (remote === null) return
    let live = true
    recordStatusesRead({
      remote,
      revision: remoteRevision,
      stamp,
      retry,
      file: { state: 'loading' },
    })
    const settle = (file: Loadable<StatusDef[]>) => {
      if (!live) return
      setStatuses(file)
      recordStatusesRead({
        remote,
        revision: remoteRevision,
        stamp,
        retry,
        file,
      })
    }
    readText(remote, STATUSES_FILE, stamp !== null)
      .then((text) => {
        const { statuses, warnings } = parseStatusesFile(text)
        settle({ state: 'ready', value: statuses, warnings })
      })
      .catch((err: unknown) => settle({ state: 'error', message: message(err) }))
    return () => {
      live = false
    }
  }, [remote, remoteRevision, stamp, retry, setStatuses, recordStatusesRead])
}

export type PlanningLayout = 'board' | 'list' | 'table' | 'stats'

export const planningLayoutAtom = atom<PlanningLayout>('board')
export const planningFilterAtom = atom<PlanningFilter>(EMPTY_PLANNING_FILTER)
export const planningSortAtom = atom<PlanningSort>('manual')

const hiddenBoardColumnsAtom = atomWithStorage<Record<string, readonly string[]>>(
  'holi:planning:hiddenColumns',
  {},
  {
    getItem(key, initial) {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return initial
        return Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, string[]] =>
              Array.isArray(entry[1]) && entry[1].every((id) => typeof id === 'string'),
          ),
        )
      } catch {
        return initial
      }
    },
    setItem(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value))
      } catch {}
    },
    removeItem(key) {
      localStorage.removeItem(key)
    },
  },
  { getOnInit: true },
)

export const boardColumnsAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  const hidden = remote === null ? [] : (get(hiddenBoardColumnsAtom)[remote] ?? [])
  return boardColumns(get(statusesAtom), hidden)
})

export const toggleBoardColumnAtom = atom(null, (get, set, id: string, shown: boolean) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const visible = new Set(get(boardColumnsAtom).map((status) => status.id))
  if (shown) visible.add(id)
  else visible.delete(id)
  const hidden = get(statusesAtom)
    .map((status) => status.id)
    .filter((status) => !visible.has(status))
  set(hiddenBoardColumnsAtom, (all) => ({ ...all, [remote]: hidden }))
})
