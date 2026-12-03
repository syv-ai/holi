/** Which Google accounts each vault uses. */
import { jsonFileStore } from '../../../main/plugin-api'

export type VaultAccountRecord = { accounts: string[]; defaultSub: string | null }
type VaultAccounts = Record<string, VaultAccountRecord>
type VaultAccountBinding = { sub: string | null; revision: number }

export class VaultAccountLinkError extends Error {
  constructor(
    message: string,
    readonly rollbackProven: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'VaultAccountLinkError'
  }
}

export interface VaultAccountsStore {
  subFor(remote: string): Promise<string | null>
  bindingFor(remote: string, sub?: string): Promise<VaultAccountBinding>
  isCurrentBinding(remote: string, binding: VaultAccountBinding): boolean
  all(): Promise<VaultAccounts>
  link(remote: string, sub: string): Promise<() => Promise<void>>
  select(remote: string, sub: string): Promise<void>
  unlinkConnection(remote: string, sub: string): Promise<void>
  unlinkVault(remote: string): Promise<void>
  unlinkAccount(sub: string): Promise<void>
  expireAccount(sub: string): Promise<void>
  needsReconnect(remote: string): Promise<boolean>
}

function parseAccounts(parsed: unknown): VaultAccounts {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: VaultAccounts = {}
  for (const [remote, value] of Object.entries(parsed)) {
    if (typeof value === 'string' && value !== '') {
      out[remote] = { accounts: [value], defaultSub: value }
      continue
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as { accounts?: unknown; defaultSub?: unknown }
    if (!Array.isArray(record.accounts)) continue
    const accounts = [
      ...new Set(
        record.accounts.filter((sub): sub is string => typeof sub === 'string' && sub !== ''),
      ),
    ]
    const defaultSub =
      typeof record.defaultSub === 'string' && accounts.includes(record.defaultSub)
        ? record.defaultSub
        : null
    if (accounts.length) out[remote] = { accounts, defaultSub }
  }
  return out
}

export function createVaultAccounts(path: string): VaultAccountsStore {
  const store = jsonFileStore(path, parseAccounts)
  const expired = jsonFileStore(path.replace(/\.json$/, '') + '.expired.json', parseAccounts)
  const without = (
    current: VaultAccounts,
    drop: (remote: string, sub: string) => boolean,
  ): VaultAccounts => {
    const next = { ...current }
    for (const [remote, record] of Object.entries(current)) {
      const accounts = record.accounts.filter((sub) => !drop(remote, sub))
      if (!accounts.length) delete next[remote]
      else
        next[remote] = {
          accounts,
          defaultSub:
            record.defaultSub && accounts.includes(record.defaultSub) ? record.defaultSub : null,
        }
    }
    return next
  }
  let queue: Promise<unknown> = Promise.resolve()
  const serial = (change: () => Promise<void>): Promise<void> => {
    const run = queue.then(change, change)
    queue = run.catch(() => undefined)
    return run
  }
  const revisions = new Map<string, number>()
  const bump = (key: string) => revisions.set(key, (revisions.get(key) ?? 0) + 1)
  const publish = (change: (current: VaultAccounts) => VaultAccounts, touched: string[] = []) => {
    let changed: string[] = []
    let currentSnapshot: VaultAccounts = {}
    let nextSnapshot: VaultAccounts = {}
    return store.update(
      (current) => {
        currentSnapshot = current
        const next = change(current)
        nextSnapshot = next
        changed = [...new Set([...Object.keys(current), ...Object.keys(next), ...touched])].filter(
          (remote) =>
            JSON.stringify(current[remote]) !== JSON.stringify(next[remote]) ||
            touched.includes(remote),
        )
        return next
      },
      undefined,
      () => {
        for (const remote of changed) {
          const before = currentSnapshot[remote]
          const after = nextSnapshot[remote]
          if (before?.defaultSub !== after?.defaultSub) bump(remote + '\\0default')
          for (const sub of new Set([...(before?.accounts ?? []), ...(after?.accounts ?? [])]))
            if (before?.accounts.includes(sub) !== after?.accounts.includes(sub))
              bump(remote + '\\0' + sub)
        }
        return true
      },
    )
  }
  const clearExpired = async (drop: (remote: string, sub: string) => boolean) => {
    const current = await expired.read()
    if (
      Object.entries(current).some(([remote, record]) =>
        record.accounts.some((sub) => drop(remote, sub)),
      )
    )
      await expired.update((latest) => without(latest, drop))
  }
  return {
    all: store.read,
    async subFor(remote) {
      return (await store.read())[remote]?.defaultSub ?? null
    },
    async bindingFor(remote, sub) {
      for (;;) {
        const revision = revisions.get(remote + '\0' + (sub ?? 'default')) ?? 0
        const record = (await store.read())[remote]
        const valid =
          sub === undefined
            ? (record?.defaultSub ?? null)
            : record?.accounts.includes(sub)
              ? sub
              : null
        if (revision === (revisions.get(remote + '\0' + (sub ?? 'default')) ?? 0))
          return { sub: valid, revision }
      }
    },
    isCurrentBinding(remote, binding) {
      return (
        binding.revision ===
        (revisions.get(remote + '\0' + (binding.sub === null ? 'default' : binding.sub)) ?? 0)
      )
    },
    async link(remote, sub) {
      let previous: VaultAccountRecord | undefined
      let previousExpired: VaultAccountRecord | undefined
      const owner = Symbol()
      await serial(async () => {
        previous = (await store.read())[remote]
        previousExpired = (await expired.read())[remote]
        try {
          await publish(
            (current) => {
              const old = current[remote] ?? { accounts: [], defaultSub: null }
              return {
                ...current,
                [remote]: {
                  accounts: old.accounts.includes(sub) ? old.accounts : [...old.accounts, sub],
                  defaultSub: old.defaultSub ?? sub,
                },
              }
            },
            [remote],
          )
          await clearExpired((key, member) => key === remote && member === sub)
        } catch (error) {
          try {
            await publish(
              (current) =>
                previous
                  ? { ...current, [remote]: previous }
                  : Object.fromEntries(Object.entries(current).filter(([key]) => key !== remote)),
              [remote],
            )
          } catch (rollbackError) {
            throw new VaultAccountLinkError(
              'Google vault link failed and its rollback could not be proven',
              false,
              { cause: new AggregateError([error, rollbackError]) },
            )
          }
          throw new VaultAccountLinkError('Google vault link failed and was rolled back', true, {
            cause: error,
          })
        }
      })
      const revisionsAtLink = revisions.get(remote + '\0' + sub) ?? 0
      return () =>
        serial(async () => {
          if ((revisions.get(remote + '\0' + sub) ?? 0) !== revisionsAtLink) return
          await this.unlinkConnection(remote, sub)
          if (previousExpired)
            await expired.update((current) => ({ ...current, [remote]: previousExpired! }))
          else await clearExpired((key) => key === remote)
          void owner
        })
    },
    select(remote, sub) {
      return serial(async () => {
        await publish(
          (current) => {
            const record = current[remote]
            if (!record?.accounts.includes(sub))
              throw new Error('Google account is not connected to this vault')
            return { ...current, [remote]: { ...record, defaultSub: sub } }
          },
          [remote],
        )
        bump(remote + '\0default')
      })
    },
    unlinkConnection(remote, sub) {
      return serial(async () => {
        await publish(
          (current) => without(current, (key, member) => key === remote && member === sub),
          [remote],
        )
        bump(remote + '\0' + sub)
        await clearExpired((key, member) => key === remote && member === sub)
      })
    },
    unlinkVault(remote) {
      return serial(async () => {
        await publish(
          (current) =>
            Object.fromEntries(Object.entries(current).filter(([key]) => key !== remote)),
          [remote],
        )
        for (const sub of (await expired.read())[remote]?.accounts ?? []) bump(remote + '\0' + sub)
        await clearExpired((key) => key === remote)
      })
    },
    unlinkAccount(sub) {
      return serial(async () => {
        await publish((current) => without(current, (_, member) => member === sub))
        for (const [remote, record] of Object.entries(await store.read()))
          if (!record.accounts.includes(sub)) bump(remote + '\0' + sub)
        await clearExpired((_, member) => member === sub)
      })
    },
    expireAccount(sub) {
      return serial(async () => {
        const links = await store.read()
        const lost = Object.entries(links).flatMap(([remote, record]) =>
          record.accounts.includes(sub) ? [remote] : [],
        )
        await expired.update((current) => {
          const next = { ...current }
          for (const remote of lost) {
            const old = next[remote] ?? { accounts: [], defaultSub: null }
            next[remote] = {
              accounts: [...new Set([...old.accounts, sub])],
              defaultSub: old.defaultSub ?? sub,
            }
          }
          return next
        })
        await publish((current) => without(current, (_, member) => member === sub))
        for (const remote of lost) bump(remote + '\0' + sub)
      })
    },
    async needsReconnect(remote) {
      return ((await expired.read())[remote]?.accounts.length ?? 0) > 0
    },
  }
}
