/**
 * The vault's statuses (docs/features/planning.md): its committed
 * `.holi/statuses.yaml`, the board's columns.
 *
 * Read through main like any vault file and re-read whenever the snapshot
 * says the file changed, so a teammate's edit, the agent's, or one made in
 * the editor reaches the view the way a task edit does. A file that does not
 * exist is the defaults, not an error.
 *
 * Vault-scoped and loaded once from Shell (`usePlanningFiles`): the sidebar's
 * Board count needs the statuses before the planning view is ever opened.
 */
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

/** A file read through main: not yet, read (with what in it was not
 *  understood), or failed. */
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
/** @public exported for state and sidebar tests. */
export const recordStatusesReadAtom = atom(null, (_get, set, read: StatusesRead) =>
  set(statusesReadAtom, read),
)

/** The vault's statuses, in board order: the defaults until the file is read,
 *  or when it could not be. */
export const statusesAtom = atom<readonly StatusDef[]>((get) => {
  const file = get(statusesFileAtom)
  return file.state === 'ready' ? file.value : DEFAULT_STATUSES
})

/** Whether a status is finished, by the vault's own statuses. */
export const isClosedAtom = atom((get) => {
  const statuses = get(statusesAtom)
  return (status: string) => isClosedStatus(statuses, status)
})

/** When the statuses file last changed on disk, or null when it is not
 *  there: what a re-read keys on. */
const statusesStampAtom = atom(
  (get) => get(snapshotAtom).files.find((f) => f.path === STATUSES_FILE)?.updatedAt ?? null,
)

/** Bumped by Retry, so a failed read is asked again with nothing changed. */
const retryAtom = atom(0)
export const retryPlanningFilesAtom = atom(null, (_get, set) => set(retryAtom, (n) => n + 1))

/** The active vault's definitions only after its matching read has settled. */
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

/** Read the statuses file whenever the vault, or the file, changes. Mounted
 *  once, in the app shell. */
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

// ------------------------------------------------------------- view state
//
// Kept here rather than in the view, so leaving the Board tab and coming back
// finds the same layout, search, filter and order. Per session, not per vault:
// a filter by person still means that person in the next vault.

/** How the view draws the tasks; Stats is the counts over them. */
export type PlanningLayout = 'board' | 'list' | 'table' | 'stats'

export const planningLayoutAtom = atom<PlanningLayout>('board')
export const planningFilterAtom = atom<PlanningFilter>(EMPTY_PLANNING_FILTER)
export const planningSortAtom = atom<PlanningSort>('manual')

// ---------------------------------------------------------- board columns
//
// Which columns the board shows is one person's view of the vault, so it is
// kept on this machine, per vault (a vault's statuses are its own), like the
// tabs a vault had open. Not a vault setting: those are files a Settings row
// writes, and this is a toggle in the board's own menu. What is kept is the
// statuses hidden, so a status the vault adds later shows until it is hidden.

/** Each vault's hidden statuses, by `owner/repo`. */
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
      } catch {
        // Storage refused: the choice lasts this session.
      }
    },
    removeItem(key) {
      localStorage.removeItem(key)
    },
  },
  { getOnInit: true },
)

/** The board's columns in the active vault (`boardColumns`). */
export const boardColumnsAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  const hidden = remote === null ? [] : (get(hiddenBoardColumnsAtom)[remote] ?? [])
  return boardColumns(get(statusesAtom), hidden)
})

/** Show or hide one status's column in the active vault. */
export const toggleBoardColumnAtom = atom(null, (get, set, id: string, shown: boolean) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  // Rebuilt from what shows now, so an id the vault dropped is forgotten.
  const visible = new Set(get(boardColumnsAtom).map((s) => s.id))
  if (shown) visible.add(id)
  else visible.delete(id)
  const hidden = get(statusesAtom)
    .map((s) => s.id)
    .filter((status) => !visible.has(status))
  set(hiddenBoardColumnsAtom, (all) => ({ ...all, [remote]: hidden }))
})
