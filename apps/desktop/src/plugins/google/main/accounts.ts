import { createHash } from 'node:crypto'
import { googleConnectionId } from './connection-id'
import { VaultAccountLinkError } from './vault-accounts'
import { GoogleSession, type AccountRef, type GoogleAccount, GOOGLE_SCOPES } from './session'
import { startLoopbackFlow, type Listen, type LoopbackFlow } from './loopback-flow'
import {
  resolveClient,
  type GoogleClient,
  type GoogleClientSource,
  type GoogleClientStore,
} from './credentials'
import type { GoogleAccounts, GoogleTokenStore, StoredGoogleAuth } from './token-store'
import type { VaultAccountsStore } from './vault-accounts'

const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

interface ConnectedAccount extends GoogleAccount {
  clientId?: string
  sub: string
}

type GoogleConnectionState = 'connected' | 'missing-scope' | 'needs-reconnect' | 'not-connected'

export interface GoogleAccountsOverview {
  remote: string
  state: GoogleConnectionState
  accounts: Array<ConnectedAccount & { missingScopes: string[] }>
  defaultSub: string | null
  account:
    | (ConnectedAccount & {
        missingScopes: string[]
        otherVaults: number
      })
    | null
  client: { id: string; source: GoogleClientSource }
}

type GoogleAccountBinding = {
  session: GoogleSession
  revision: string
  isCurrent(): boolean
}

export interface GoogleAccountsManager {
  list(remote: string): ConnectedAccount[]
  legacyConnection(
    remote: string,
    connectionId?: string,
  ): { accountSub: string; connectionId: string } | null
  sessionFor(remote: string, connectionId?: string): Promise<GoogleSession | null>
  sessionForSub(sub: string): GoogleSession | null
  bindingFor(remote: string, connectionId?: string): Promise<GoogleAccountBinding | null>
  connect(remote: string): Promise<LoopbackFlow>
  cancelConnect(remote: string): void
  link(remote: string, sub: string): Promise<void>
  forgetExpired(remote: string): Promise<void>
  unlinkVault(remote: string, connectionId?: string): Promise<void>
  overview(remote: string): Promise<GoogleAccountsOverview>
  removeAccount(remote: string, sub: string): Promise<void>
  onChange(
    cb: (
      sub: string | null,
      reason: 'connected' | 'expired' | 'removed' | 'unlinked',
      remote?: string,
    ) => void | Promise<void>,
  ): () => void
  client(remote: string): Promise<{ id: string; source: GoogleClientSource }>
  setClient(remote: string, own: GoogleClient | null): Promise<void>
}

export interface GoogleAccountsDeps {
  store: GoogleTokenStore
  vaults: VaultAccountsStore
  listen: Listen
  openBrowser: (url: string) => Promise<void>
  clients?: GoogleClientStore
  env?: NodeJS.ProcessEnv
  fetch?: typeof globalThis.fetch
  now?: () => number
}

export async function createGoogleAccounts(
  deps: GoogleAccountsDeps,
): Promise<GoogleAccountsManager> {
  let accounts: GoogleAccounts = await deps.store.read()
  const revocationFences = await deps.store.readRevocationFences()
  const subjectDigest = (subject: string) => createHash('sha256').update(subject).digest('hex')
  const fenced = (auth: StoredGoogleAuth) => revocationFences.has(subjectDigest(auth.sub))
  const usable = (auth: StoredGoogleAuth | undefined): auth is StoredGoogleAuth =>
    auth !== undefined && auth.pendingConsent !== true && !fenced(auth)
  const sessions = new Map<string, GoogleSession>()
  const listeners = new Set<
    (
      sub: string | null,
      reason: 'connected' | 'expired' | 'removed' | 'unlinked',
      remote?: string,
    ) => void | Promise<void>
  >()
  let connectRequest = 0
  let requestingRemote: string | null = null
  let connecting: {
    id: symbol
    clientId: string
    remote: string
    settled: Promise<void>
    flow: LoopbackFlow | null
    cancel: () => void
  } | null = null
  const accountEpochs = new Map<string, number>()
  const accountEpoch = (sub: string) => accountEpochs.get(sub) ?? 0
  const advanceAccountEpoch = (sub: string) => {
    const next = accountEpoch(sub) + 1
    accountEpochs.set(sub, next)
    return next
  }
  const clientEpochs = new Map<string, number>()
  const clientChanges = new Map<string, number>()
  let switching: Promise<void> | null = null
  const own: GoogleClient | null = (await deps.clients?.read()) ?? null
  const vaultClients = new Map<string, GoogleClient | null>()
  const loadedVaultClients = new Set<string>()
  const ensureVaultClient = async (remote: string): Promise<void> => {
    if (loadedVaultClients.has(remote)) return
    const client = await deps.clients?.readVault(remote)
    if (loadedVaultClients.has(remote)) return
    vaultClients.set(remote, client ?? null)
    loadedVaultClients.add(remote)
  }
  const currentClient = (remote: string) =>
    resolveClient(vaultClients.get(remote) ?? null, deps.env)
  const emit = async (
    sub: string | null,
    reason: 'connected' | 'expired' | 'removed' | 'unlinked' = 'connected',
  ) => {
    const ids =
      sub === null
        ? [null]
        : [...connections.values()]
            .filter((connection) => connection.grant === sub)
            .map((connection) => connection.id)
    for (const id of ids) await notify(id, reason)
  }

  let writes: Promise<void> = Promise.resolve()
  let revoking: Promise<void> | null = null
  const serialize = (operation: () => Promise<void>): Promise<void> => {
    const write = writes.then(operation)
    writes = write.catch(() => undefined)
    return write
  }
  const legacyClient = resolveClient(own, deps.env)
  const grantClient = (auth: StoredGoogleAuth) => auth.client ?? legacyClient
  const issuingClient = (auth: StoredGoogleAuth, remote: string) =>
    auth.issuingClients?.[remote] ?? grantClient(auth)
  type Connection = {
    remote: string
    grant: string
    id: string
    session?: GoogleSession
    physical?: GoogleSession
  }
  const connections = new Map<string, Connection>()
  const vaultEpochs = new Map<string, number>()
  const notify = async (
    id: string | null,
    reason: 'connected' | 'expired' | 'removed' | 'unlinked',
    remote = id ? connections.get(id)?.remote : undefined,
  ) => {
    await Promise.all([...listeners].map((cb) => cb(id, reason, remote)))
  }
  const physicalKey = (auth: StoredGoogleAuth) =>
    googleConnectionId('$grant', grantClient(auth).id, auth.sub)
  const pinned = Object.fromEntries(
    Object.values(accounts).map((auth) => [
      physicalKey(auth),
      { ...auth, client: grantClient(auth) },
    ]),
  )
  if (
    Object.entries(accounts).some(
      ([key, auth]) => key !== physicalKey(auth) || auth.client === undefined,
    )
  ) {
    await deps.store.write(pinned)
    accounts = pinned
  }
  const links = await deps.vaults.all()
  for (const [remote, record] of Object.entries(links)) {
    for (const selected of record.accounts) {
      const candidates = Object.entries(accounts).filter(
        ([, auth]) =>
          usable(auth) &&
          (googleConnectionId(remote, grantClient(auth).id, auth.sub) === selected ||
            auth.sub === selected),
      )
      if (candidates.length !== 1) continue
      const [grant, auth] = candidates[0]!
      const id = googleConnectionId(remote, grantClient(auth).id, auth.sub)
      if (selected === auth.sub) {
        const migrated = {
          ...accounts,
          [grant]: {
            ...auth,
            legacyVaults: auth.legacyVaults?.includes(remote)
              ? auth.legacyVaults
              : [...(auth.legacyVaults ?? []), remote],
          },
        }
        await deps.store.write(migrated)
        accounts = migrated
        await deps.vaults.migrateLegacy(remote, selected, id)
      }
      if (deps.clients && !(await deps.clients.hasVault(remote)))
        await deps.clients.writeVault(remote, own)
      await ensureVaultClient(remote)
      connections.set(id, { remote, grant, id })
    }
  }
  const retireGrantLinks = async (grant: string, reason: 'expired' | 'removed') => {
    for (const [id, connection] of [...connections]) {
      if (connection.grant !== grant) continue
      connections.delete(id)
      if (reason === 'expired') await deps.vaults.expireAccount(id)
      else await deps.vaults.unlinkConnection(connection.remote, id)
      await notify(id, reason, connection.remote)
    }
  }
  const persist = (change: (current: GoogleAccounts) => GoogleAccounts): Promise<void> =>
    serialize(async () => {
      const next = change(accounts)
      if (next === accounts) return
      await deps.store.write(next)
      accounts = next
    })
  const pendingGrants = new Map<
    string,
    { refreshToken: string; clientId: string; subject: string; epoch: number; owner: symbol }
  >()
  const revokeUnusedGrant = async (
    refreshToken: string,
    subject: string,
    owner: symbol,
  ): Promise<void> => {
    for (;;) {
      let later: Promise<void> | undefined
      await serialize(async () => {
        if (connecting !== null && connecting.id !== owner) {
          later = connecting.settled
          return
        }
        if (Object.values(accounts).some((auth) => auth.refreshToken === refreshToken)) return
        if (Object.values(accounts).some((auth) => auth.sub === subject)) return
        if (
          [...pendingGrants].some(
            ([sub, grant]) =>
              (grant.refreshToken === refreshToken || grant.subject === subject) &&
              grant.epoch === accountEpoch(sub) &&
              grant.owner !== owner,
          )
        )
          return
        await revokeWithFence(refreshToken, subject)
      })
      if (later === undefined) return
      await later
    }
  }

  const refFor = (sub: string): AccountRef => {
    const grantEpoch = accountEpoch(sub)
    return {
      read: () =>
        accountEpoch(sub) === grantEpoch && usable(accounts[sub]) ? accounts[sub]! : null,
      generation: () => accountEpoch(sub),
      async write(auth, expectedGeneration) {
        if (!usable(accounts[sub]) || accountEpoch(sub) !== expectedGeneration) return
        await persist((latest) =>
          !usable(latest[sub]) || accountEpoch(sub) !== expectedGeneration
            ? latest
            : {
                ...latest,
                [sub]: {
                  ...latest[sub],
                  accessToken: auth.accessToken,
                  expiresAt: auth.expiresAt,
                  refreshToken: auth.refreshToken,
                  scopes: auth.scopes,
                },
              },
        )
      },
      async remove() {
        if (accountEpoch(sub) !== grantEpoch) return
        await dropTokens(sub)
        await retireGrantLinks(sub, 'removed')
      },
      async expire(expectedGeneration) {
        let removed = false
        await persist((current) => {
          const row = current[sub]
          if (row === undefined || accountEpoch(sub) !== expectedGeneration) return current
          const next = { ...current }
          delete next[sub]
          removed = true
          return next
        })
        if (!removed) return
        advanceAccountEpoch(sub)
        sessions.delete(sub)
        await retireGrantLinks(sub, 'expired')
      },
    }
  }

  const dropTokens = async (sub: string): Promise<void> => {
    advanceAccountEpoch(sub)
    await persist((current) => {
      const next = { ...current }
      delete next[sub]
      return next
    })
    sessions.delete(sub)
  }

  const physicalSession = (sub: string): GoogleSession | null => {
    if (!usable(accounts[sub])) return null
    let session = sessions.get(sub)
    if (session === undefined) {
      session = new GoogleSession({
        account: refFor(sub),
        canPersist: () => deps.store.isEncryptionAvailable(),
        client: () => grantClient(accounts[sub]!),
        fetch: deps.fetch,
        now: deps.now,
      })
      sessions.set(sub, session)
    }
    return session
  }

  const scopedSession = (remote: string, id: string): GoogleSession | null => {
    const connection = connections.get(id)
    if (!connection || connection.remote !== remote) return null
    const physical = physicalSession(connection.grant)
    if (!physical) return null
    if (connection.physical !== physical) {
      connection.physical = physical
      connection.session = physical.scoped(
        connection.id,
        () => connections.get(id) === connection,
        () => unlinkVault(remote, id),
        () => issuingClient(accounts[connection.grant]!, remote),
      )
    }
    return connection.session ?? null
  }
  const unlinkVault = async (remote: string, requestedId?: string): Promise<void> => {
    if (connecting?.remote === remote) cancelFlow()
    vaultEpochs.set(remote, (vaultEpochs.get(remote) ?? 0) + 1)
    const id = requestedId ?? (await deps.vaults.subFor(remote)) ?? undefined
    if (id === undefined) {
      const record = (await deps.vaults.all())[remote]
      if (!record || record.accounts.length === 0) {
        await deps.vaults.unlinkVault(remote)
      } else {
        await deps.vaults.forgetExpired(remote)
      }
      return
    }
    const previous = connections.get(id)
    if (!previous || previous.remote !== remote) {
      await deps.vaults.unlinkConnection(remote, id)
      return
    }
    connections.delete(id)
    try {
      await deps.vaults.unlinkConnection(remote, id)
    } catch (error) {
      connections.set(id, previous)
      throw error
    }
    await notify(previous.id, 'unlinked', remote)
  }
  return {
    list: (remote) => {
      const entries = [...connections.values()]
        .filter((connection) => connection.remote === remote)
        .flatMap((connection) => {
          const auth = accounts[connection.grant]
          return usable(auth) ? [{ sub: connection.id, email: auth.email }] : []
        })
      return entries.map((entry) =>
        entries.some((other) => other.sub !== entry.sub && other.email === entry.email)
          ? { ...entry, clientId: grantClient(accounts[connections.get(entry.sub)!.grant]!).id }
          : entry,
      )
    },
    legacyConnection(remote, connectionId) {
      const owned = [...connections.values()].filter((item) => item.remote === remote)
      const connection = connectionId
        ? owned.find((item) => item.id === connectionId)
        : owned.find((item) => accounts[item.grant]?.legacyVaults?.includes(remote))
      const auth = connection && accounts[connection.grant]
      return usable(auth) && auth.legacyVaults?.includes(remote) && connection
        ? { accountSub: auth.sub, connectionId: connection.id }
        : null
    },
    sessionForSub(id) {
      const connection = connections.get(id)
      return connection ? scopedSession(connection.remote, id) : null
    },
    async sessionFor(remote, connectionId) {
      const binding = await deps.vaults.bindingFor(remote, connectionId)
      if (binding.sub === null) return null
      const connection = connections.get(binding.sub)
      if (!connection || connection.remote !== remote || !usable(accounts[connection.grant]))
        return null
      return scopedSession(remote, connection.id)
    },

    async bindingFor(remote, connectionId) {
      const binding = await deps.vaults.bindingFor(remote, connectionId)
      const connection = binding.sub === null ? undefined : connections.get(binding.sub)
      if (
        !connection ||
        connection.remote !== remote ||
        !usable(accounts[connection.grant]) ||
        !deps.vaults.isCurrentBinding(remote, binding)
      )
        return null
      const session = scopedSession(remote, connection.id)
      if (!session) return null
      const epoch = accountEpoch(connection.grant)
      return {
        session,
        revision: `${connection.id}:${binding.revision}:${epoch}`,
        isCurrent: () =>
          connections.get(connection.id) === connection &&
          accountEpoch(connection.grant) === epoch &&
          usable(accounts[connection.grant]) &&
          deps.vaults.isCurrentBinding(remote, binding),
      }
    },

    async connect(remote) {
      if (!deps.store.isEncryptionAvailable())
        throw new Error('Connecting to Google requires secure storage on this machine.')

      const request = ++connectRequest
      requestingRemote = remote
      const epoch = clientEpochs.get(remote) ?? 0
      const startingVaultEpoch = vaultEpochs.get(remote) ?? 0
      await ensureVaultClient(remote)
      let awaited: Promise<void> | null
      let revoked: Promise<void> | null
      do {
        awaited = switching
        revoked = revoking
        await Promise.all([awaited, revoked])
      } while (awaited !== switching || revoked !== revoking)
      if (
        request !== connectRequest ||
        epoch !== (clientEpochs.get(remote) ?? 0) ||
        startingVaultEpoch !== (vaultEpochs.get(remote) ?? 0)
      )
        throw new Error('Google consent was cancelled before it started')
      cancelFlow()
      const startingAccountEpochs = new Map(accountEpochs)
      if (deps.clients && !(await deps.clients.hasVault(remote)))
        await deps.clients.writeVault(remote, vaultClients.get(remote) ?? null)
      if (
        request !== connectRequest ||
        epoch !== (clientEpochs.get(remote) ?? 0) ||
        startingVaultEpoch !== (vaultEpochs.get(remote) ?? 0)
      )
        throw new Error('Google consent was cancelled before it started')
      const consentClient = currentClient(remote)
      const { id, secret } = consentClient
      let settle!: () => void
      const settled = new Promise<void>((resolve) => {
        settle = resolve
      })
      const reservation = {
        id: Symbol('google-connect'),
        flow: null as LoopbackFlow | null,
        cancelled: false,
      }
      connecting = {
        id: reservation.id,
        clientId: id,
        remote,
        settled,
        flow: null,
        cancel: () => {
          reservation.cancelled = true
          reservation.flow?.cancel()
        },
      }
      let flow: LoopbackFlow
      try {
        flow = await startLoopbackFlow({
          clientId: id,
          clientSecret: secret,
          scopes: GOOGLE_SCOPES,
          listen: deps.listen,
          openBrowser: deps.openBrowser,
          fetch: deps.fetch,
          now: deps.now,
        })
      } catch (error) {
        if (connecting?.id === reservation.id) connecting = null
        settle()
        throw error
      }
      reservation.flow = flow
      if (reservation.cancelled || connecting?.id !== reservation.id) {
        flow.cancel()
      }
      const complete = async () => {
        const result = await flow.wait()
        if (result.kind !== 'granted') {
          if (connecting?.id === reservation.id) connecting = null
          return result
        }

        const { tokens } = result
        const sub = googleConnectionId('$grant', id, tokens.sub)
        const connectionId = googleConnectionId(remote, id, tokens.sub)
        const stale = () =>
          request !== connectRequest ||
          reservation.cancelled ||
          startingVaultEpoch !== (vaultEpochs.get(remote) ?? 0) ||
          epoch !== (clientEpochs.get(remote) ?? 0) ||
          (clientChanges.get(remote) ?? 0) > 0 ||
          connecting?.id !== reservation.id ||
          (startingAccountEpochs.get(sub) ?? 0) !== accountEpoch(sub)
        if (stale() || revocationFences.has(subjectDigest(tokens.sub))) {
          await revokeUnusedGrant(tokens.refreshToken, tokens.sub, reservation.id)
          return { kind: 'cancelled' } as const
        }
        let accepted = false
        let uncertain = false
        pendingGrants.set(sub, {
          refreshToken: tokens.refreshToken,
          clientId: id,
          subject: tokens.sub,
          epoch: accountEpoch(sub),
          owner: reservation.id,
        })
        try {
          await serialize(async () => {
            if (stale()) return
            const quarantined = Object.entries(accounts).filter(
              ([, auth]) => auth.sub === tokens.sub && auth.pendingConsent === true,
            )
            const mappings = await deps.vaults.all()
            const base = { ...accounts }
            for (const [oldGrant, oldAuth] of quarantined) {
              for (const [owner, selected] of Object.entries(mappings)) {
                const oldClient = issuingClient(oldAuth, owner)
                for (const member of selected.accounts) {
                  if (
                    member === oldAuth.sub ||
                    member === googleConnectionId(owner, oldClient.id, oldAuth.sub)
                  ) {
                    await deps.vaults.unlinkConnection(owner, member)
                    connections.delete(member)
                  }
                }
              }
              delete base[oldGrant]
            }
            const prior = usable(accounts[sub]) ? accounts[sub] : undefined
            const next: GoogleAccounts = {
              ...base,
              [sub]: {
                sub: tokens.sub,
                legacyVaults: prior?.legacyVaults,
                email: tokens.email,
                refreshToken: tokens.refreshToken,
                accessToken: tokens.accessToken,
                expiresAt: tokens.expiresAt,
                scopes: tokens.scopes,
                pendingConsent: true as const,
                client: prior === undefined ? consentClient : grantClient(prior),
                issuingClients: {
                  ...prior?.issuingClients,
                  ...Object.fromEntries(
                    [...connections.values()].flatMap((connection) =>
                      connection.remote !== remote &&
                      connection.grant === sub &&
                      prior !== undefined
                        ? [[connection.remote, issuingClient(prior, connection.remote)]]
                        : [],
                    ),
                  ),
                  [remote]: consentClient,
                },
              },
            }
            await deps.store.write(next)
            let undoLink: (() => Promise<void>) | undefined
            try {
              if (stale()) return
              undoLink = await deps.vaults.link(remote, connectionId)
              if (stale()) return
              const published: GoogleAccounts = {
                ...next,
                [sub]: { ...next[sub]!, pendingConsent: undefined },
              }
              await deps.store.write(published)
              if (stale()) return
              accounts = published
              connections.set(connectionId, { remote, grant: sub, id: connectionId })
              advanceAccountEpoch(sub)
              sessions.delete(sub)
              accepted = true
            } catch (error) {
              if (error instanceof VaultAccountLinkError && !error.rollbackProven) {
                accounts = next
                advanceAccountEpoch(sub)
                sessions.delete(sub)
                uncertain = true
              }
              throw error
            } finally {
              if (!accepted && !uncertain) {
                try {
                  await undoLink?.()
                  await deps.store.write(accounts)
                } catch (error) {
                  accounts = next
                  advanceAccountEpoch(sub)
                  sessions.delete(sub)
                  uncertain = true
                  await emit(sub)
                  throw error
                }
              }
            }
          })
        } finally {
          if (pendingGrants.get(sub)?.owner === reservation.id) pendingGrants.delete(sub)
          if (!accepted && !uncertain)
            await revokeUnusedGrant(tokens.refreshToken, tokens.sub, reservation.id)
          if (connecting?.id === reservation.id) connecting = null
        }
        if (!accepted) return { kind: 'cancelled' } as const
        await emit(sub)
        return result
      }
      const wrapped: LoopbackFlow = {
        authUrl: flow.authUrl,
        cancel: () => {
          reservation.cancelled = true
          if (connecting?.id === reservation.id) connecting = null
          flow.cancel()
        },
        wait: () => completion,
      }
      if (connecting?.id === reservation.id)
        connecting = {
          id: reservation.id,
          clientId: id,
          remote,
          settled,
          flow,
          cancel: wrapped.cancel,
        }
      const completion = complete()
      const finished = () => {
        if (connecting?.id === reservation.id) connecting = null
        settle()
      }
      void completion.then(finished, finished)
      return wrapped
    },

    cancelConnect(remote) {
      if (requestingRemote === remote) connectRequest++
      if (connecting?.remote === remote) cancelFlow()
    },

    async link(remote, id) {
      const connection = connections.get(id)
      if (!connection || connection.remote !== remote || !usable(accounts[connection.grant]))
        throw new Error('that Google connection does not belong to this vault')
      await deps.vaults.select(remote, id)
      await notify(id, 'connected')
    },
    unlinkVault,
    async forgetExpired(remote) {
      const id = await deps.vaults.subFor(remote)
      if (id && !connections.has(id)) await deps.vaults.unlinkConnection(remote, id)
      await deps.vaults.forgetExpired(remote)
    },

    async overview(remote) {
      await ensureVaultClient(remote)
      const defaultSub = await deps.vaults.subFor(remote)
      const selected = defaultSub ? connections.get(defaultSub) : undefined
      const sub = selected?.remote === remote ? selected.id : null
      const stored =
        selected && usable(accounts[selected.grant]) ? accounts[selected.grant] : undefined
      const liveAccounts = [...connections.values()]
        .filter((connection) => connection.remote === remote)
        .flatMap((connection) => {
          const auth = accounts[connection.grant]
          if (!usable(auth)) return []
          return [
            {
              sub: connection.id,
              email: auth.email,
              missingScopes: scopedSession(remote, connection.id)?.missingScopes() ?? [],
            },
          ]
        })
      const { id, source } =
        stored === undefined ? currentClient(remote) : issuingClient(stored, remote)
      const client = { id, source }
      if (!selected || sub === null || stored === undefined) {
        return {
          remote,
          state:
            sub !== null ||
            (await deps.vaults.subFor(remote)) !== null ||
            (await deps.vaults.needsReconnect(remote))
              ? 'needs-reconnect'
              : 'not-connected',
          accounts: liveAccounts,
          defaultSub,
          account: null,
          client,
        }
      }
      const missingScopes = scopedSession(remote, sub)?.missingScopes() ?? []
      const links = await deps.vaults.all()
      const otherVaults = Object.entries(links).filter(
        ([owner, record]) =>
          owner !== remote &&
          record.accounts.some((account) => connections.get(account)?.grant === selected.grant),
      ).length
      return {
        remote,
        state: missingScopes.length > 0 ? 'missing-scope' : 'connected',
        accounts: liveAccounts,
        defaultSub,
        account: {
          sub,
          email: stored.email,
          missingScopes,
          otherVaults,
        },
        client,
      }
    },

    async removeAccount(remote, id) {
      const connection = connections.get(id)
      if (!connection || connection.remote !== remote)
        throw new Error('that Google connection does not belong to this vault')
      await unlinkVault(remote, id)
      if (![...connections.values()].some((other) => other.grant === connection.grant))
        await removeAccount(connection.grant)
      await notify(id, 'removed', remote)
    },

    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },

    async client(remote) {
      await ensureVaultClient(remote)
      const { id, source } = currentClient(remote)
      return { id, source }
    },

    async setClient(remote, next) {
      const clients = deps.clients
      if (clients === undefined)
        return Promise.reject(new Error('no store for an own Google client'))
      clientChanges.set(remote, (clientChanges.get(remote) ?? 0) + 1)
      const change = (switching ?? Promise.resolve()).then(async () => {
        await ensureVaultClient(remote)
        return serialize(async () => {
          const replacement = resolveClient(next, deps.env)
          const pinned = Object.fromEntries(
            Object.entries(accounts).map(([sub, auth]) => [
              sub,
              { ...auth, client: grantClient(auth) },
            ]),
          )
          const selectedSub = new Set(
            [...connections.values()]
              .filter((connection) => connection.remote === remote)
              .map((connection) => connection.grant),
          )
          const migrated = Object.fromEntries(
            Object.entries(pinned).map(([sub, auth]) => {
              const issuingClients = { ...auth.issuingClients }
              if (selectedSub.has(sub) && auth.client.id === replacement.id) {
                issuingClients[remote] = replacement
              }
              return [sub, { ...auth, issuingClients }]
            }),
          )
          await deps.store.write(migrated)
          try {
            await clients.writeVault(remote, next)
          } catch (error) {
            await deps.store.write(pinned)
            throw error
          }
          accounts = migrated
          vaultClients.set(remote, next)
          loadedVaultClients.add(remote)
          clientEpochs.set(remote, (clientEpochs.get(remote) ?? 0) + 1)
          if (connecting?.remote === remote) cancelFlow()
        })
      })
      const changed = () => {
        clientChanges.set(remote, (clientChanges.get(remote) ?? 1) - 1)
      }
      switching = change.then(changed, changed)
      return change
    },
  }

  function cancelFlow(): void {
    const active = connecting
    connecting = null
    active?.cancel()
  }

  async function revoke(refreshToken: string): Promise<boolean> {
    const previous = revoking
    let definitive = false
    const request = (previous ?? Promise.resolve()).then(async () => {
      try {
        const response = await (deps.fetch ?? globalThis.fetch)(REVOKE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refreshToken }).toString(),
          signal: AbortSignal.timeout(30_000),
        })
        if (response.ok) {
          definitive = true
        } else if (response.status === 400) {
          const refusal: unknown = await response.json().catch(() => null)
          definitive =
            refusal !== null &&
            typeof refusal === 'object' &&
            (refusal as { error?: unknown }).error === 'invalid_token'
        }
      } catch {}
    })
    revoking = request.catch(() => undefined)
    await revoking
    return definitive
  }

  async function revokeAccount(auth: StoredGoogleAuth): Promise<void> {
    const sub = googleConnectionId('$grant', grantClient(auth).id, auth.sub)
    const otherOwner =
      [...connections.values()].some(
        (connection) => connection.grant !== sub && accounts[connection.grant]?.sub === auth.sub,
      ) ||
      [...pendingGrants].some(([grant, pending]) => grant !== sub && pending.subject === auth.sub)
    if (otherOwner) return
    await revokeWithFence(auth.refreshToken, auth.sub)
  }

  async function revokeWithFence(refreshToken: string, subject: string): Promise<void> {
    const digest = subjectDigest(subject)
    const release = await deps.store.beginRevocation(digest)
    revocationFences.add(digest)
    if (await revoke(refreshToken)) {
      await release()
      revocationFences.clear()
      for (const fence of await deps.store.readRevocationFences()) revocationFences.add(fence)
    }
  }

  async function removeAccount(sub: string): Promise<void> {
    advanceAccountEpoch(sub)
    const auth = accounts[sub]
    await dropAccount(sub)
    if (auth !== undefined) await revokeAccount(auth)
  }

  async function dropAccount(sub: string): Promise<void> {
    await dropTokens(sub)
    await retireGrantLinks(sub, 'removed')
  }
}
