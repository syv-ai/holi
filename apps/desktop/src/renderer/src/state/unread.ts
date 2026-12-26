import { atom, type createStore } from 'jotai'
import { toast } from '@/lib/toast'
import { trpc } from '@/lib/trpc'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  historyEpochsAtom,
  openedRemoteAtom,
} from './vaults'
import { sessionAtom } from './session'
import { subscriptionEpochAtom } from './subscriptions'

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
export const unreadErrorAtom = atom<string | null>(null)
const unreadLoadingAtom = atom(true)
export const unreadReadyAtom = atom((get) => {
  const remote = get(activeRemoteAtom)
  return (
    remote !== null &&
    get(openedRemoteAtom) === remote &&
    !get(unreadLoadingAtom) &&
    get(unreadByVaultAtom).has(remote)
  )
})

function invalidate(store: ReturnType<typeof createStore>, remote: string) {
  const all = new Map(store.get(generationsAtom))
  all.set(remote, (all.get(remote) ?? 0) + 1)
  store.set(generationsAtom, all)
}
export function invalidateUnread(store: ReturnType<typeof createStore>, remote: string): void {
  if (store.get(activeRemoteAtom) !== remote) return
  invalidate(store, remote)
  store.set(refreshSignalAtom, (value) => value + 1)
}
export const unreadAtom = atom((get): ReadonlySet<string> => {
  const remote = get(activeRemoteAtom)
  return remote === null ? NONE : (get(unreadByVaultAtom).get(remote)?.paths ?? NONE)
})
const bumpAtom = atom(null, (get, set, remote: string) => {
  const all = new Map(get(generationsAtom))
  all.set(remote, (all.get(remote) ?? 0) + 1)
  set(generationsAtom, all)
})
const putAtom = atom(null, (_get, set, remote: string, value: UnreadResponse) =>
  set(unreadByVaultAtom, (all) =>
    new Map(all).set(remote, { paths: new Set(value.paths), receipt: value.receipt }),
  ),
)

export const markReadAtom = atom(null, async (get, set, path: string) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const captured = get(unreadByVaultAtom).get(remote)
  if (captured === undefined || captured.receipt === null) return
  try {
    await trpc.files.markRead.mutate({ remote, path, receipt: captured.receipt })
  } catch (error) {
    toast.error('Couldn’t mark changes as read.', {
      description: error instanceof Error ? error.message : String(error),
    })
  } finally {
    if (get(activeRemoteAtom) === remote) {
      set(bumpAtom, remote)
      set(refreshSignalAtom, (value) => value + 1)
    }
  }
})

export function subscribeToUnread(store: ReturnType<typeof createStore>): () => void {
  let requested = false
  let running = false
  let stopped = false
  let requestToken = 0
  const refresh = () => {
    const remote = store.get(activeRemoteAtom)
    if (
      store.get(sessionAtom) == null ||
      remote === null ||
      store.get(openedRemoteAtom) !== remote
    ) {
      requestToken += 1
      store.set(unreadLoadingAtom, true)
      return
    }
    invalidate(store, remote)
    requestToken += 1
    store.set(unreadLoadingAtom, true)
    requested = true
    if (running) return
    let staleRetries = 0
    let waitingForRefresh = false
    running = true
    void (async () => {
      while (requested && !stopped) {
        requested = false
        const remoteAtStart = store.get(activeRemoteAtom)
        if (
          store.get(sessionAtom) == null ||
          remoteAtStart === null ||
          store.get(openedRemoteAtom) !== remoteAtStart
        )
          continue
        waitingForRefresh = false
        const token = store.get(generationsAtom).get(remoteAtStart) ?? 0
        const request = requestToken
        try {
          const value = (await trpc.files.unread.query({ remote: remoteAtStart })) as UnreadResponse
          if (
            !stopped &&
            request === requestToken &&
            store.get(activeRemoteAtom) === remoteAtStart &&
            store.get(openedRemoteAtom) === remoteAtStart &&
            (store.get(generationsAtom).get(remoteAtStart) ?? 0) === token
          ) {
            store.set(putAtom, remoteAtStart, value)
            store.set(
              unreadErrorAtom,
              value.histories.some((entry) => !entry.complete)
                ? 'Some change history is unavailable.'
                : null,
            )
            store.set(unreadLoadingAtom, false)
          }
        } catch (error) {
          if (
            !stopped &&
            request === requestToken &&
            store.get(activeRemoteAtom) === remoteAtStart
          ) {
            if (
              error instanceof Error &&
              error.message === 'The unread view changed; retry.' &&
              (error as Error & { data?: { code?: string } }).data?.code === 'PRECONDITION_FAILED'
            ) {
              waitingForRefresh = true
              if (staleRetries++ < 1) requested = true
            } else {
              store.set(
                unreadErrorAtom,
                error instanceof Error ? error.message : 'Could not load change history.',
              )
            }
          }
        }
      }
      if (!stopped) {
        const remote = store.get(activeRemoteAtom)
        store.set(
          unreadLoadingAtom,
          waitingForRefresh ||
            store.get(sessionAtom) == null ||
            remote === null ||
            store.get(openedRemoteAtom) !== remote,
        )
      }
      running = false
    })()
  }
  const retire = () => {
    store.set(unreadLoadingAtom, true)
    store.set(unreadErrorAtom, null)
    refresh()
  }
  const offRemote = store.sub(activeRemoteAtom, retire)
  const offOpened = store.sub(openedRemoteAtom, refresh)
  const offSignal = store.sub(refreshSignalAtom, refresh)
  const offSnapshot = window.holi.vault.onSnapshot(({ remote }) => {
    if (store.get(activeRemoteAtom) === remote) refresh()
  })
  const offCommitted = window.holi.vault.onCommitted(({ remote }) => {
    if (store.get(activeRemoteAtom) === remote) refresh()
  })
  const offRevision = store.sub(activeRemoteRevisionValueAtom, refresh)
  const offHistory = store.sub(historyEpochsAtom, refresh)
  const offSubscription = store.sub(subscriptionEpochAtom, retire)
  const offSession = store.sub(sessionAtom, retire)
  retire()
  return () => {
    stopped = true
    offRemote()
    offOpened()
    offSignal()
    offSnapshot()
    offCommitted()
    offRevision()
    offHistory()
    offSubscription()
    offSession()
  }
}
