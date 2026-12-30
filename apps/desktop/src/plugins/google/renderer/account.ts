import { atom, useAtomValue, useSetAtom, useStore, type Atom } from 'jotai'
import { unwrap } from 'jotai/utils'
import { activeRemoteAtom, activeRemoteRevisionValueAtom, readyVaultAtom } from '@/plugin-api'
import { googleCap } from './google-cap'
import type { GoogleAccount } from '../main/session'

export type { GoogleAccount }

interface Connection {
  remote: string | null
  account: GoogleAccount | null
  missingScopes: string[]
  needsReconnect: boolean
  currentSub: string | null
  defaultSub: string | null
  accounts: Array<GoogleAccount & { sub: string; clientId?: string; missingScopes: string[] }>
}

interface LifecycleState {
  generation: number
  cancelRequests: Set<() => void>
}

export const googleAccountRevisionAtom = atom(0)
export const googleAccountLeaveRevisionAtom = atom(0)
type GoogleAccountLeaveGuard = {
  owner: object
  kind?: 'mail' | 'calendar'
  prepare: (isCurrent: () => boolean) => boolean | Promise<boolean>
}
const googleAccountLeaveGuardsAtom = atom<GoogleAccountLeaveGuard[]>([])
export const registerGoogleAccountLeaveGuardAtom = atom(
  null,
  (_get, set, guard: GoogleAccountLeaveGuard) => {
    set(googleAccountLeaveGuardsAtom, (guards) => [...guards, guard])
    set(googleAccountLeaveRevisionAtom, (revision) => revision + 1)
    let registered = true
    return () => {
      if (!registered) return
      registered = false
      set(googleAccountLeaveGuardsAtom, (guards) => guards.filter((entry) => entry !== guard))
      set(googleAccountLeaveRevisionAtom, (revision) => revision + 1)
    }
  },
)
const lifecycleAtom = atom<LifecycleState | null>(null)
type ReadyVault = NonNullable<ReturnType<typeof readyVaultAtom.read>>

interface CachedConnection {
  ready: ReadyVault
  connection: Connection
  request: number
  lifecycle: number
}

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
    for (const cancel of mountedState.cancelRequests) cancel()
  }
}

const retryDelays = [250, 1_000]

/** @public */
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
          setSelf({
            cacheConnection: { ready, connection, request, lifecycle: lifecycle.generation },
          })
          return { remote, ready, connection, request, error: false }
        } catch {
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

const heldConnectionReadAtom = unwrap(
  connectionAtom as unknown as Atom<Promise<ConnectionRead>>,
  (previous) => previous,
)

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
        set(mailContinuityState, {
          ...current,
          pending: current.pending - 1,
          lost: current.lost && !published,
        })
      }
    }
  },
)

const selectedAccountsAtom = atom<Record<string, string | null>>({})

const selectedAccountConnectionAtom = atom((get) => {
  const connection = get(currentConnectionReadAtom)?.connection
  if (!connection) return undefined
  const selected = get(selectedAccountsAtom)[connection.remote ?? '']
  const sub = selected === undefined ? connection.defaultSub : selected
  const account = connection.accounts.find((entry) => entry.sub === sub)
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

export const googleConnectedAtom = atom((get) => get(googleAccountAtom) != null)

export const selectedGoogleAccountIdAtom = atom((get) => {
  const connection = get(selectedAccountConnectionAtom)
  return connection?.currentSub
})

const mailServiceAccountStateAtom = atom<Record<string, string | null>>({})
export const mailServiceAccountAtom = atom(
  (get) => {
    const remote = get(activeRemoteAtom)
    return remote === null ? undefined : get(mailServiceAccountStateAtom)[remote]
  },
  async (get, set, request: { account: string | null; isCurrent: () => boolean }) => {
    const guards = get(googleAccountLeaveGuardsAtom).filter((guard) => guard.kind === 'mail')
    const revision = get(googleAccountLeaveRevisionAtom)
    const valid = () =>
      request.isCurrent() &&
      get(googleAccountLeaveRevisionAtom) === revision &&
      guards.every((guard) => get(googleAccountLeaveGuardsAtom).includes(guard))
    for (const guard of guards) {
      if (!valid() || !(await guard.prepare(valid)) || !valid()) return false
    }
    let connection = get(currentConnectionReadAtom)?.connection
    if (!connection) {
      set(refreshGoogleAtom)
      try {
        await get(connectionAtom)
      } catch {
        return false
      }
      connection = get(currentConnectionReadAtom)?.connection
    }
    if (
      !valid() ||
      connection?.remote !== get(activeRemoteAtom) ||
      (request.account !== null &&
        !connection.accounts.some((entry) => entry.sub === request.account))
    )
      return false
    const remote = connection.remote
    if (remote === null) return false
    set(mailServiceAccountStateAtom, (selections) => ({ ...selections, [remote]: request.account }))
    set(googleAccountRevisionAtom, (value) => value + 1)
    return true
  },
)
export const calendarServiceAccountAtom = atom(
  (get) => {
    const remote = get(activeRemoteAtom)
    return remote === null ? undefined : get(calendarServiceAccountStateAtom)[remote]
  },
  async (get, set, request: { account: string | null; isCurrent: () => boolean }) => {
    const guards = get(googleAccountLeaveGuardsAtom).filter((guard) => guard.kind === 'calendar')
    const revision = get(googleAccountLeaveRevisionAtom)
    const valid = () =>
      request.isCurrent() &&
      get(googleAccountLeaveRevisionAtom) === revision &&
      guards.every((guard) => get(googleAccountLeaveGuardsAtom).includes(guard))
    for (const guard of guards) {
      if (!valid() || !(await guard.prepare(valid)) || !valid()) return false
    }
    let connection = get(currentConnectionReadAtom)?.connection
    if (!connection) {
      set(refreshGoogleAtom)
      try {
        await get(connectionAtom)
      } catch {
        return false
      }
      connection = get(currentConnectionReadAtom)?.connection
    }
    if (
      !valid() ||
      connection?.remote !== get(activeRemoteAtom) ||
      (request.account !== null &&
        !connection.accounts.some((entry) => entry.sub === request.account))
    )
      return false
    const remote = connection.remote
    if (remote === null) return false
    set(calendarServiceAccountStateAtom, (selections) => ({
      ...selections,
      [remote]: request.account,
    }))
    set(googleAccountRevisionAtom, (value) => value + 1)
    return true
  },
)
const calendarServiceAccountStateAtom = atom<Record<string, string | null>>({})
export const mailSelectedAccountIdAtom = atom((get) => {
  const selected = get(mailServiceAccountAtom)
  return selected === undefined ? get(selectedGoogleAccountIdAtom) : selected
})
export const calendarSelectedAccountIdAtom = atom((get) => {
  const selected = get(calendarServiceAccountAtom)
  return selected === undefined ? get(selectedGoogleAccountIdAtom) : selected
})

export interface GoogleAccountState {
  account: GoogleAccount | null | undefined
  loading: boolean
  readError: boolean
  missingScopes: string[]
  needsReconnect: boolean
  currentSub: string | null
  defaultSub: string | null
  accounts: Connection['accounts']
  selectAccount: (sub: string) => void
  refresh: () => void
  refreshAndWait: () => Promise<void>
}

const selectGoogleAccountAtom = atom(null, (get, set, sub: string) => {
  const connection = get(currentConnectionReadAtom)?.connection
  if (!connection || !connection.accounts.some((entry) => entry.sub === sub)) return false
  const remote = connection.remote ?? ''
  if (get(selectedAccountsAtom)[remote] !== sub) {
    set(selectedAccountsAtom, (selections) => ({ ...selections, [remote]: sub }))
    set(googleAccountRevisionAtom, (revision) => revision + 1)
  }
  return true
})

export const selectGoogleAccountGuardedAtom = atom(
  null,
  async (
    get,
    set,
    request: {
      sub: string
      isCurrent: () => boolean
      validate?: () => Promise<boolean>
    },
  ): Promise<boolean> => {
    const remote = get(activeRemoteAtom)
    const remoteRevision = get(activeRemoteRevisionValueAtom)
    const accountRevision = get(googleAccountRevisionAtom)
    const guards = get(googleAccountLeaveGuardsAtom)
    const valid = () =>
      request.isCurrent() &&
      get(activeRemoteAtom) === remote &&
      get(activeRemoteRevisionValueAtom) === remoteRevision &&
      get(googleAccountRevisionAtom) === accountRevision &&
      get(googleAccountLeaveRevisionAtom) === leaveRevision &&
      guards.every((guard) => get(googleAccountLeaveGuardsAtom).includes(guard))
    const leaveRevision = get(googleAccountLeaveRevisionAtom)
    for (const guard of guards) {
      if (!valid() || !(await guard.prepare(valid)) || !valid()) return false
    }
    if (request.validate && (!(await request.validate()) || !valid())) return false
    if (!valid()) return false
    return set(selectGoogleAccountAtom, request.sub)
  },
)

export function useGoogleAccount(
  kind: 'mail' | 'calendar' | 'default' = 'mail',
): GoogleAccountState {
  const result = useAtomValue(currentConnectionReadAtom)
  const request = useAtomValue(googleAccountRevisionAtom)
  const calendarSub = useAtomValue(calendarServiceAccountAtom)
  const mailSub = useAtomValue(mailServiceAccountAtom)
  const refresh = useSetAtom(refreshGoogleAtom)
  const selectAccount = useSetAtom(selectGoogleAccountAtom)
  const store = useStore()
  const refreshAndWait = async () => {
    store.set(refreshGoogleAtom)
    await store.get(connectionAtom)
  }
  const defaultConnection = useAtomValue(selectedAccountConnectionAtom)
  const serviceSub = kind === 'calendar' ? calendarSub : kind === 'mail' ? mailSub : undefined
  const connection =
    serviceSub !== undefined
      ? defaultConnection && serviceSub !== null
        ? {
            ...defaultConnection,
            account: defaultConnection.accounts.find((entry) => entry.sub === serviceSub) ?? null,
            currentSub: serviceSub,
            missingScopes:
              defaultConnection.accounts.find((entry) => entry.sub === serviceSub)?.missingScopes ??
              [],
          }
        : defaultConnection
          ? { ...defaultConnection, account: null, currentSub: null, missingScopes: [] }
          : undefined
      : defaultConnection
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
