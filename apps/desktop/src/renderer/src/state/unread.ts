/**
 * The files someone else changed since this person last looked, which the
 * tree shows in bold (docs/features/file-tree.md). Main keeps the set
 * (`main/vault/unread.ts`): it marks what a pull brings in and clears what the
 * UI report says is shown. Here is only the open vault's copy of it.
 */
import { atom, type createStore } from 'jotai'
import { toast } from 'sonner'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom } from './vaults'

const NONE: ReadonlySet<string> = new Set()

/** Remote → its unread paths, as main last told us. */
const unreadByVaultAtom = atom<ReadonlyMap<string, ReadonlySet<string>>>(new Map())

/** The open vault's unread paths. */
export const unreadAtom = atom((get): ReadonlySet<string> => {
  const remote = get(activeRemoteAtom)
  return remote === null ? NONE : (get(unreadByVaultAtom).get(remote) ?? NONE)
})

const putUnreadAtom = atom(null, (_get, set, remote: string, paths: readonly string[]) =>
  set(unreadByVaultAtom, (all) => new Map(all).set(remote, new Set(paths))),
)

/** The ⋯ menu's Mark all as read: cleared here at once, then in main. */
export const markAllReadAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const was = get(unreadAtom)
  set(putUnreadAtom, remote, [])
  try {
    await trpc.files.markAllRead.mutate({ remote })
  } catch (error) {
    set(putUnreadAtom, remote, [...was])
    toast.error('Couldn’t mark the files as read.', {
      description: error instanceof Error ? error.message : String(error),
    })
  }
})

/**
 * Hear main's set for the life of the app, and ask for the open vault's when
 * it changes. A push that lands while the ask is out wins over its answer.
 */
export function subscribeToUnread(store: ReturnType<typeof createStore>): () => void {
  let pushes = 0
  const offPush = window.holi.vault.onUnread(({ remote, paths }) => {
    pushes += 1
    store.set(putUnreadAtom, remote, paths)
  })
  const load = (): void => {
    const remote = store.get(activeRemoteAtom)
    if (remote === null) return
    const asked = pushes
    trpc.files.unread
      .query({ remote })
      .then((paths) => {
        if (pushes === asked && Array.isArray(paths)) store.set(putUnreadAtom, remote, paths)
      })
      .catch((error: unknown) => console.warn('[unread] load failed:', error))
  }
  load()
  const offRemote = store.sub(activeRemoteAtom, load)
  return () => {
    offPush()
    offRemote()
  }
}
