/**
 * Whether a Google account is connected to the open vault, in one place.
 *
 * Settings (where it changes) and the nav menu (which shows Mail and Agenda
 * only once Google is connected) must not disagree about it, so both read
 * these atoms. They are derived from the open vault and a refresh nonce:
 * a vault switch asks again by itself, and so does `refreshGoogleAtom`, which
 * the Connections section sets after every change it makes. A subscriber to
 * the shared atoms owns the request; no particular React hook must be mounted.
 *
 * **Three states, not two.** An undefined account means there is no
 * authoritative answer for this vault yet: the shared subscription has not
 * completed a read, or bounded retries failed (`readError` distinguishes the
 * latter). Without this state the nav menu could not tell "no account" from
 * "no answer", and would flash its items on every launch.
 */
import { atom, useAtomValue, useSetAtom, useStore, type Atom } from 'jotai'
import { unwrap } from 'jotai/utils'
import { activeRemoteAtom, activeRemoteRevisionValueAtom, readyVaultAtom } from '@/plugin-api'
import { googleCap } from './google-cap'
import type { GoogleAccount } from '../main/session'

export type { GoogleAccount }

/** An account connected on this machine, as the picker needs it. */
interface Connection {
  /** The vault this answer is for. */
  remote: string | null
  account: GoogleAccount | null
  /**
   * Scopes this build needs that the connected grant does not carry.
   * **Connected and insufficient is a real state**, produced by a widened
   * `GOOGLE_SCOPES`: the stored refresh token keeps working and only the new
   * calls fail.
   */
  missingScopes: string[]
  /** Google refused this vault's grant, and it has neither connected again
   *  nor let go. */
  needsReconnect: boolean
  /** The account the open vault uses, or null. */
  currentSub: string | null
  defaultSub: string | null
  accounts: Array<GoogleAccount & { sub: string; missingScopes: string[] }>
}

interface LifecycleState {
  generation: number
  cancelRequests: Set<() => void>
}

/** Invalidates in-flight account-scoped actions even across A→B→A refreshes. */
export const googleAccountRevisionAtom = atom(0)
const lifecycleAtom = atom<LifecycleState | null>(null)
type ReadyVault = NonNullable<ReturnType<typeof readyVaultAtom.read>>

interface CachedConnection {
  ready: ReadyVault
  connection: Connection
  request: number
  lifecycle: number
}

// Atom state belongs to each Jotai store, so this preserves only the latest
// successful remote in that store without sharing results across windows.
const lastGoodConnectionAtom = atom<CachedConnection | undefined>(undefined)
lifecycleAtom.onMount = (set) => {
  let mountedState!: LifecycleState
  set((previous) => {
    mountedState = {
      generation: (previous?.generation ?? 0) + 1,
      cancelRequests: new Set(),
    }
    return mountedState
  })
  return () => {
    // The lifecycle state is local to the Jotai store. Its request owners are
    // canceled whether fetching or waiting, without touching another store.
    for (const cancel of mountedState.cancelRequests) cancel()
  }
}

// Initial request plus at most two retries: 250 ms and then 1 second. When
// those three reads fail, Connections exposes Retry; there is no polling.
const retryDelays = [250, 1_000]

/**
 * Ask main again: after a connect, a disconnect or a change of account.
 * @public exported for its test
 */
export const refreshGoogleAtom = atom(null, (_get, set) =>
  set(googleAccountRevisionAtom, (n) => n + 1),
)

interface ConnectionRead {
  ready?: ReadyVault
  remote: string | null
  connection?: Connection
  request: number
  error: boolean
}

const connectionAtom = atom(
  async (get, { signal, setSelf }): Promise<ConnectionRead> => {
    const remote = get(activeRemoteAtom)
    const ready = get(readyVaultAtom)
    const request = get(googleAccountRevisionAtom)
    const lifecycle = get(lifecycleAtom)
    const cached = get(lastGoodConnectionAtom)
    if (ready === null) return { remote, request, error: false }
    if (
      cached?.ready === ready &&
      lifecycle !== null &&
      cached?.request === request &&
      cached.lifecycle === lifecycle.generation &&
      cached.connection.remote === remote
    ) {
      return { remote, ready, connection: cached.connection, request, error: false }
    }
    if (remote === null || lifecycle === null) return { remote, request, error: false }

    const owner = new AbortController()
    const cancel = () => owner.abort()
    lifecycle.cancelRequests.add(cancel)
    const abortOnRefresh = () => owner.abort()
    signal.addEventListener('abort', abortOnRefresh, { once: true })
    try {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const status = await googleCap.status(remote)
          if (
            owner.signal.aborted ||
            signal.aborted ||
            get(readyVaultAtom) !== ready ||
            get(lifecycleAtom) !== lifecycle
          ) {
            return { remote, request, error: false }
          }
          const connection: Connection = {
            remote,
            account: status.account,
            missingScopes: status.missingScopes,
            needsReconnect: status.needsReconnect === true,
            currentSub: status.currentSub,
            defaultSub: status.defaultSub,
            accounts: status.accounts,
          }
          // Keep the cache in this Jotai store's shared request lifecycle, rather
          // than relying on a mounted React consumer to observe the result.
          setSelf({
            cacheConnection: { ready, connection, request, lifecycle: lifecycle.generation },
          })
          return { remote, ready, connection, request, error: false }
        } catch {
          // An abandoned request belongs to an earlier lifecycle. In particular,
          // do not schedule a retry after its last subscriber has gone away.
          if (
            owner.signal.aborted ||
            signal.aborted ||
            get(readyVaultAtom) !== ready ||
            get(lifecycleAtom) !== lifecycle
          ) {
            return { remote, request, error: false }
          }
          const delay = retryDelays[attempt]
          if (delay === undefined || !(await waitForRetry(delay, owner.signal))) {
            if (
              owner.signal.aborted ||
              signal.aborted ||
              get(readyVaultAtom) !== ready ||
              get(lifecycleAtom) !== lifecycle
            ) {
              return { remote, request, error: false }
            }
            const lastGood = get(lastGoodConnectionAtom)
            return {
              remote,
              ready,
              connection: lastGood?.ready === ready ? lastGood.connection : undefined,
              request,
              error: true,
            }
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', abortOnRefresh)
      lifecycle.cancelRequests.delete(cancel)
    }
  },
  (get, set, action: { cacheConnection: CachedConnection }) => {
    const { connection } = action.cacheConnection
    const remote = connection.remote
    if (
      remote !== null &&
      (connection.defaultSub !== null || connection.accounts.length > 0) &&
      get(selectedAccountsAtom)[remote] === undefined
    ) {
      set(selectedAccountsAtom, (selections) => ({
        ...selections,
        [remote]: connection.defaultSub,
      }))
    }
    set(lastGoodConnectionAtom, action.cacheConnection)
  },
)

function waitForRetry(delay: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (shouldRetry: boolean) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', onAbort)
      resolve(shouldRetry)
    }
    const onAbort = () => finish(false)
    const timeout = setTimeout(() => finish(true), delay)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/** The last answer while a refresh is in flight, so a refresh never flashes
 *  the nav menu's items away; `undefined` before the first. */
const heldConnectionReadAtom = unwrap(
  connectionAtom as unknown as Atom<Promise<ConnectionRead>>,
  (previous) => previous,
)

/** The held answer, if it is for the open vault: another vault's answer is
 *  not this one's, so a switch reads as "not asked yet" until it lands. */
const currentConnectionReadAtom = atom((get): ConnectionRead | undefined => {
  const held = get(heldConnectionReadAtom)
  const ready = get(readyVaultAtom)
  return ready !== null && held?.ready === ready ? held : undefined
})

interface MailContinuity {
  remoteRevision: number
  accountRevision: number
  account: string | null
  epoch: object
  pending: number
  lost: boolean
}

const mailContinuityState = atom<MailContinuity | null>(null)

/** One Mail-only epoch for the current vault link. Any list can lose
 * continuity for a reader opened from any page, not just that list's rows. */
export const mailContinuityAtom = atom(
  (get) => {
    const state = get(mailContinuityState)
    return state &&
      state.remoteRevision === get(activeRemoteRevisionValueAtom) &&
      state.accountRevision === get(googleAccountRevisionAtom) &&
      state.account === (get(selectedGoogleAccountIdAtom) ?? null)
      ? state
      : null
  },
  (get, set, action: 'lost' | 'reset') => {
    const before = get(mailContinuityAtom)
    if (action === 'lost' && (before?.lost || before?.pending)) return
    const actor = {
      remoteRevision: get(activeRemoteRevisionValueAtom),
      accountRevision: get(googleAccountRevisionAtom),
      account: get(selectedGoogleAccountIdAtom) ?? null,
    }
    set(mailContinuityState, {
      ...actor,
      epoch: {},
      pending: action === 'reset' ? (before?.pending ?? 0) + 1 : 0,
      lost: !before?.pending || before.lost,
    })
    if (action !== 'reset') return
    let finished = false
    return (published: boolean) => {
      if (finished) return
      finished = true
      const current = get(mailContinuityAtom)
      if (
        current?.remoteRevision === actor.remoteRevision &&
        current.accountRevision === actor.accountRevision &&
        current.account === actor.account
      ) {
        // Older attempts cannot settle the newest epoch on their own.
        set(mailContinuityState, {
          ...current,
          pending: current.pending - 1,
          lost: current.lost && !published,
        })
      }
    }
  },
)

/** `undefined`: not asked yet. `null`: asked, nothing connected. */
const selectedAccountsAtom = atom<Record<string, string | null>>({})

const selectedAccountConnectionAtom = atom((get) => {
  const connection = get(currentConnectionReadAtom)?.connection
  if (!connection) return undefined
  const selected = get(selectedAccountsAtom)[connection.remote ?? '']
  const sub = selected === undefined ? connection.defaultSub : selected
  const account = connection.accounts.find((entry) => entry.sub === sub)
  // A removed explicit selection remains unavailable; never fall back to default.
  if (selected !== undefined && !account)
    return { ...connection, account: null, currentSub: selected }
  return {
    ...connection,
    account: account ?? null,
    currentSub: account?.sub ?? connection.defaultSub,
    missingScopes: account?.missingScopes ?? connection.missingScopes,
  }
})

const googleAccountAtom = atom(
  (get): GoogleAccount | null | undefined => get(selectedAccountConnectionAtom)?.account,
)

/** Mail and the agenda show once Google is connected; "not asked yet" hides
 *  them too, so they never flash in. The shared subscription owns retries and
 *  last-success retention; it does not depend on `useGoogleAccount` mounting. */
export const googleConnectedAtom = atom((get) => get(googleAccountAtom) != null)

/** Selected account identity for consumers that must not mix account snapshots. */
export const selectedGoogleAccountIdAtom = atom((get) => {
  const connection = get(selectedAccountConnectionAtom)
  return connection?.currentSub
})

export interface GoogleAccountState {
  /** `undefined`: no authoritative answer yet; `null`: confirmed disconnected. */
  account: GoogleAccount | null | undefined
  /** The initial read or an explicit refresh is still in progress. */
  loading: boolean
  /** All bounded reads failed; this is not an authoritative disconnected result. */
  readError: boolean
  missingScopes: string[]
  needsReconnect: boolean
  /** The account the open vault uses, or null. */
  currentSub: string | null
  defaultSub: string | null
  accounts: Connection['accounts']
  /** Choose an already-connected account for this vault locally. */
  selectAccount: (sub: string) => void
  /** Re-read every part from main. */
  refresh: () => void
  refreshAndWait: () => Promise<void>
}

const selectGoogleAccountAtom = atom(null, (get, set, sub: string) => {
  const connection = get(currentConnectionReadAtom)?.connection
  if (!connection || !connection.accounts.some((entry) => entry.sub === sub)) return
  const remote = connection.remote ?? ''
  if (get(selectedAccountsAtom)[remote] === sub) return
  set(selectedAccountsAtom, (selections) => ({ ...selections, [remote]: sub }))
  set(googleAccountRevisionAtom, (revision) => revision + 1)
})

export function useGoogleAccount(): GoogleAccountState {
  const result = useAtomValue(currentConnectionReadAtom)
  const request = useAtomValue(googleAccountRevisionAtom)
  const refresh = useSetAtom(refreshGoogleAtom)
  const selectAccount = useSetAtom(selectGoogleAccountAtom)
  const store = useStore()
  const refreshAndWait = async () => {
    store.set(refreshGoogleAtom)
    await store.get(connectionAtom)
  }
  const connection = useAtomValue(selectedAccountConnectionAtom)
  return {
    account: connection?.account,
    loading:
      result === undefined ||
      result.request !== request ||
      (connection === undefined && !result.error),
    readError: result?.error ?? false,
    missingScopes: connection?.missingScopes ?? [],
    needsReconnect: connection?.needsReconnect ?? false,
    currentSub: connection?.currentSub ?? null,
    defaultSub: connection?.defaultSub ?? null,
    accounts: connection?.accounts ?? [],
    selectAccount,
    refresh,
    refreshAndWait,
  }
}
