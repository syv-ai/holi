import { atom, type createStore } from 'jotai'
import { toast } from 'sonner'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom } from './vaults'

type UnreadResponse = {
  paths: string[]
  receipt: string | null
  histories: { path: string; complete: boolean; history: string }[]
}

type UnreadSnapshot = { paths: ReadonlySet<string>; receipt: string | null }
const NONE: ReadonlySet<string> = new Set()
const unreadByVaultAtom = atom<ReadonlyMap<string, UnreadSnapshot>>(new Map())
const generationsAtom = atom<ReadonlyMap<string, number>>(new Map())
const refreshSignalAtom = atom(0)

export function invalidateUnread(store: ReturnType<typeof createStore>, remote: string): void {
  if (store.get(activeRemoteAtom) === remote) store.set(refreshSignalAtom, (value) => value + 1)
}
export const unreadAtom = atom((get): ReadonlySet<string> => {
  const remote = get(activeRemoteAtom)
  return remote === null ? NONE : (get(unreadByVaultAtom).get(remote)?.paths ?? NONE)
})

const bumpAtom = atom(null, (get, set, remote: string) => {
  const all = new Map(get(generationsAtom))
  const generation = (all.get(remote) ?? 0) + 1
  all.set(remote, generation)
  set(generationsAtom, all)
  return generation
})
const putAtom = atom(null, (_get, set, remote: string, value: UnreadResponse) =>
  set(unreadByVaultAtom, (all) =>
    new Map(all).set(remote, { paths: new Set(value.paths), receipt: value.receipt }),
  ),
)

export const markReadAtom = atom(null, async (get, set, path: string) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const receipt = get(unreadByVaultAtom).get(remote)?.receipt
  if (receipt == null) return
  const generation = set(bumpAtom, remote)
  try {
    const marked = await trpc.files.markRead.mutate({ remote, path, receipt })
    if (marked) await refreshUnread(remote, set, get, generation)
  } catch (error) {
    toast.error('Couldn’t mark changes as read.', {
      description: error instanceof Error ? error.message : String(error),
    })
  }
})

type Getter = Parameters<Parameters<typeof atom>[1]>[0]
type Setter = Parameters<Parameters<typeof atom>[1]>[1]
async function refreshUnread(remote: string, set: Setter, get: Getter, generation: number) {
  const value = (await trpc.files.unread.query({ remote })) as UnreadResponse
  if (get(generationsAtom).get(remote) === generation) set(putAtom, remote, value)
}

/** Keeps the current vault's captured unread view fresh without overlapping requests. */
export function subscribeToUnread(store: ReturnType<typeof createStore>): () => void {
  let requested = false
  let running = false
  let stopped = false
  const refresh = () => {
    requested = true
    if (running) return
    running = true
    void (async () => {
      while (requested && !stopped) {
        requested = false
        const remote = store.get(activeRemoteAtom)
        if (remote === null) continue
        const generation = store.set(bumpAtom, remote)
        try {
          const value = (await trpc.files.unread.query({ remote })) as UnreadResponse
          if (
            !stopped &&
            store.get(activeRemoteAtom) === remote &&
            store.get(generationsAtom).get(remote) === generation
          )
            store.set(putAtom, remote, value)
        } catch (error) {
          console.warn('[unread] load failed:', error)
        }
      }
      running = false
    })()
  }
  const offRemote = store.sub(activeRemoteAtom, refresh)
  const offSignal = store.sub(refreshSignalAtom, refresh)
  const offSnapshot = window.holi.vault.onSnapshot(({ remote }) => {
    if (store.get(activeRemoteAtom) === remote) refresh()
  })
  const offCommitted = window.holi.vault.onCommitted(({ remote }) => {
    if (store.get(activeRemoteAtom) === remote) refresh()
  })
  refresh()
  return () => {
    stopped = true
    offRemote()
    offSignal()
    offSnapshot()
    offCommitted()
  }
}
