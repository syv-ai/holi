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
const unreadGenerationsAtom = atom<ReadonlyMap<string, number>>(new Map())

/** The open vault's unread paths. */
export const unreadAtom = atom((get): ReadonlySet<string> => {
  const remote = get(activeRemoteAtom)
  return remote === null ? NONE : (get(unreadByVaultAtom).get(remote) ?? NONE)
})

const putUnreadAtom = atom(null, (_get, set, remote: string, paths: readonly string[]) =>
  set(unreadByVaultAtom, (all) => new Map(all).set(remote, new Set(paths))),
)

const bumpGenerationAtom = atom(null, (get, set, remote: string) => {
  const generations = new Map(get(unreadGenerationsAtom))
  const generation = (generations.get(remote) ?? 0) + 1
  generations.set(remote, generation)
  set(unreadGenerationsAtom, generations)
  return generation
})

/** The ⋯ menu's Mark all as read: cleared here at once, then in main. */
export const markAllReadAtom = atom(null, async (get, set) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const was = get(unreadAtom)
  const generation = set(bumpGenerationAtom, remote)
  set(putUnreadAtom, remote, [])
  try {
    await trpc.files.markAllRead.mutate({ remote })
  } catch (error) {
    if (get(unreadGenerationsAtom).get(remote) === generation) {
      const current = get(unreadByVaultAtom).get(remote) ?? NONE
      set(putUnreadAtom, remote, [...new Set([...was, ...current])])
    }
    toast.error('Couldn’t mark the files as read.', {
      description: error instanceof Error ? error.message : String(error),
    })
  }
})

/**
 * Hear main's set for the life of the app, and ask for the open vault's when
 * it changes. Generations are per vault: other vault activity cannot discard
 * this answer, and a push or mutation invalidates only its vault's query.
 */
export function subscribeToUnread(store: ReturnType<typeof createStore>): () => void {
  const offPush = window.holi.vault.onUnread(({ remote, paths }) => {
    store.set(bumpGenerationAtom, remote)
    store.set(putUnreadAtom, remote, paths)
  })
  const load = (): void => {
    const remote = store.get(activeRemoteAtom)
    if (remote === null) return
    const asked = store.set(bumpGenerationAtom, remote)
    trpc.files.unread
      .query({ remote })
      .then((paths) => {
        if (
          (store.get(unreadGenerationsAtom).get(remote) ?? 0) === asked &&
          Array.isArray(paths)
        )
          store.set(putUnreadAtom, remote, paths)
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
