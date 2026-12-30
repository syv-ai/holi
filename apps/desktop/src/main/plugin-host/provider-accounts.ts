import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { renameSync } from 'node:fs'
import { guardCredentialFile } from '../credential-file'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SafeStorageLike } from '../plugin-api'
import type { ProviderServiceKind } from '@holi/shared'

interface ProviderAccountBinding {
  bindingId: string
  lineage: string
  remote: string
  kind: ProviderServiceKind
  provider: string
  account: string
  resources: Record<string, string[]>
}

function checkImpact(
  bindings: ProviderAccountBinding[],
  plugin: string,
  account: string,
  expected?: readonly string[],
) {
  if (!expected) return
  const actual = bindings
    .filter((b) => b.provider === plugin && b.account === account)
    .map((b) => b.bindingId)
    .sort()
  if (!isDeepStrictEqual(actual, [...expected].sort()))
    throw new Error('provider account impact changed')
}

interface ProviderAccountSummary {
  account: string
  connected: boolean
}

interface ProviderSelection {
  provider: string
  account: string
  bindingId?: string
}

type ProviderSelections = Partial<Record<ProviderServiceKind, ProviderSelection | null>>

export interface ProviderAccounts {
  selections(remote: string): Promise<ProviderSelections>
  select(
    remote: string,
    kind: ProviderServiceKind,
    selection: ProviderSelection | null,
    active?: () => boolean,
  ): Promise<ProviderSelections>
  access(
    request: Omit<ProviderAccountBinding, 'resources' | 'bindingId' | 'lineage'>,
  ): Promise<{ bindingId: string; lineage: string; signal: AbortSignal } | null>
  register(
    plugin: string,
    account: string,
    secret: string,
    active?: () => boolean,
    metadata?: string,
  ): Promise<void>
  reconnect(
    plugin: string,
    account: string,
    secret: string,
    active?: () => boolean,
    expectedBindingIds?: readonly string[],
  ): Promise<void>
  revoke(
    plugin: string,
    account: string,
    revision: string,
    active?: () => boolean,
    metadata?: string,
  ): Promise<void>
  metadata(plugin: string, account: string): Promise<string | null>
  list(plugin: string): Promise<ProviderAccountSummary[]>
  bindings(remote: string, plugin: string): Promise<ProviderAccountBinding[]>
  accountBindings(
    plugin: string,
    account: string,
  ): Promise<Pick<ProviderAccountBinding, 'remote' | 'kind' | 'bindingId'>[]>
  secret(
    binding: Omit<ProviderAccountBinding, 'resources' | 'bindingId' | 'lineage'>,
  ): Promise<Grant | null>
  replaceGroup(
    remote: string,
    plugin: string,
    expectedBindingIds: readonly string[],
    replacement: { account: string; secret: string; metadata?: string } | null,
    active?: () => boolean,
  ): Promise<void>
  bind(
    binding: Omit<ProviderAccountBinding, 'bindingId' | 'lineage'>,
    active?: () => boolean,
  ): Promise<void>
  binding(
    binding: Omit<ProviderAccountBinding, 'resources' | 'bindingId' | 'lineage'>,
  ): Promise<ProviderAccountBinding | null>
  unlink(
    binding: Omit<ProviderAccountBinding, 'resources' | 'bindingId' | 'lineage'>,
    active?: () => boolean,
    expectedBindingId?: string,
  ): Promise<void>
  remove(
    plugin: string,
    account: string,
    active?: () => boolean,
    expectedBindingIds?: readonly string[],
  ): Promise<void>
}

interface Grant {
  secret: string
  revision: string
  metadata?: string
}

interface Data {
  accounts: Record<string, Grant>
  bindings: ProviderAccountBinding[]
  selections?: Record<string, ProviderSelections>
}

const VERSION = 1

export function createProviderAccounts(
  file: string,
  storage: SafeStorageLike,
  discard?: (binding: ProviderAccountBinding) => Promise<void>,
): ProviderAccounts {
  const leases = new Map<string, AbortController>()
  let queue = Promise.resolve()
  const key = (plugin: string, account: string) => JSON.stringify([plugin, account])
  const bindingKey = (
    b: Pick<ProviderAccountBinding, 'remote' | 'kind' | 'provider' | 'account'>,
  ) => JSON.stringify([b.remote, b.kind, b.provider, b.account])
  const empty = (): Data => ({ accounts: {}, bindings: [], selections: {} })
  const requireStorage = () => {
    try {
      if (storage.isEncryptionAvailable() && storage.getSelectedStorageBackend?.() !== 'basic_text')
        return
    } catch {}
    throw new Error('secure storage unavailable')
  }
  const validData = (data: Data) => {
    if (
      !data.accounts ||
      typeof data.accounts !== 'object' ||
      Array.isArray(data.accounts) ||
      !Array.isArray(data.bindings)
    )
      return false
    data.selections ??= {}
    for (const [remote, selections] of Object.entries(data.selections)) {
      if (!remote || !selections || typeof selections !== 'object' || Array.isArray(selections))
        return false
      for (const [kind, selection] of Object.entries(selections)) {
        if (!['mail', 'calendar', 'contacts'].includes(kind)) return false
        if (
          selection !== null &&
          (!selection ||
            typeof selection.provider !== 'string' ||
            !selection.provider ||
            typeof selection.account !== 'string' ||
            !selection.account ||
            (selection.bindingId !== undefined &&
              (typeof selection.bindingId !== 'string' || !selection.bindingId)))
        )
          return false
      }
    }
    for (const [id, value] of Object.entries(data.accounts)) {
      const [provider, account] = JSON.parse(id)
      if (
        typeof provider !== 'string' ||
        typeof account !== 'string' ||
        key(provider, account) !== id ||
        typeof value.secret !== 'string' ||
        typeof value.revision !== 'string' ||
        (value.metadata !== undefined && typeof value.metadata !== 'string')
      )
        return false
    }
    return data.bindings.every(
      (b) =>
        typeof b.bindingId === 'string' &&
        typeof b.lineage === 'string' &&
        typeof b.remote === 'string' &&
        ['mail', 'calendar', 'contacts'].includes(b.kind) &&
        Object.hasOwn(data.accounts, key(b.provider, b.account)) &&
        b.resources &&
        typeof b.resources === 'object' &&
        !Array.isArray(b.resources) &&
        Object.values(b.resources).every(
          (ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string'),
        ),
    )
  }
  const snapshot = async () => {
    requireStorage()
    let data = empty()
    try {
      const unchanged = await guardCredentialFile(file, (text) => {
        const envelope = JSON.parse(text)
        if (envelope.v !== VERSION || typeof envelope.data !== 'string') return false
        data = JSON.parse(storage.decryptString(Buffer.from(envelope.data, 'base64')))
        for (const binding of data.bindings) {
          if (binding.bindingId === undefined) binding.bindingId = 'legacy:' + bindingKey(binding)
        }
        for (const binding of data.bindings) binding.lineage ??= binding.bindingId
        return validData(data)
      })
      if (!unchanged()) throw new Error()
      return { data, unchanged }
    } catch {
      throw new Error('provider account registry unavailable')
    }
  }
  const enqueue = <T>(task: () => Promise<T>) => {
    const run = queue.then(task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
  const read = () => enqueue(async () => (await snapshot()).data)
  const transact = (active: (() => boolean) | undefined, fn: (data: Data) => void) =>
    enqueue(async () => {
      if (active && !active()) throw new Error('plugin activation was cancelled')
      const { data, unchanged } = await snapshot()
      const prior = data.bindings.map((binding) => ({
        binding,
        revision: data.accounts[key(binding.provider, binding.account)]?.revision,
      }))
      fn(data)
      requireStorage()
      const temp = file + '.' + randomUUID() + '.tmp'
      try {
        const serialized = JSON.stringify(data)
        if (!validData(JSON.parse(serialized))) throw new Error()
        const encrypted = storage.encryptString(serialized)
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        await writeFile(temp, JSON.stringify({ v: VERSION, data: encrypted.toString('base64') }), {
          mode: 0o600,
          flag: 'wx',
        })
        if (!unchanged() || (active && !active())) throw new Error()
        renameSync(temp, file)
      } catch {
        await rm(temp, { force: true }).catch(() => undefined)
        throw new Error('provider account registry unavailable')
      }
      const retained = new Set(data.bindings.map((b) => b.bindingId))
      const dropped = []
      for (const { binding, revision } of prior) {
        const grant = data.accounts[key(binding.provider, binding.account)]
        if (!retained.has(binding.bindingId)) {
          if (!data.bindings.some((b) => b.lineage === binding.lineage)) dropped.push(binding)
        } else if (grant?.secret && grant.revision === revision) continue
        leases.get(binding.bindingId)?.abort()
        leases.delete(binding.bindingId)
      }
      if (discard) await Promise.all(dropped.map(discard))
    })
  return {
    selections: async (remote) => structuredClone((await read()).selections?.[remote] ?? {}),
    select: async (remote, kind, selection, active) => {
      await transact(active, (data) => {
        if (
          selection &&
          selection.bindingId &&
          !data.bindings.some(
            (binding) =>
              binding.remote === remote &&
              binding.kind === kind &&
              binding.provider === selection.provider &&
              binding.account === selection.account &&
              binding.bindingId === selection.bindingId,
          )
        )
          throw new Error('provider binding unavailable')
        const current = structuredClone(data.selections?.[remote] ?? {})
        current[kind] = selection ? structuredClone(selection) : null
        data.selections ??= {}
        data.selections[remote] = current
      })
      return structuredClone((await read()).selections?.[remote] ?? {})
    },
    access: (request) =>
      enqueue(async () => {
        const { data } = await snapshot()
        const found = data.bindings.find((b) => bindingKey(b) === bindingKey(request))
        if (!found || !data.accounts[key(request.provider, request.account)]?.secret) return null
        const { bindingId } = found
        const lease = leases.get(bindingId) ?? new AbortController()
        leases.set(bindingId, lease)
        return { bindingId, lineage: found.lineage, signal: lease.signal }
      }),
    register: (plugin, account, secret, active, metadata) =>
      transact(active, (data) => {
        const id = key(plugin, account)
        if (Object.hasOwn(data.accounts, id))
          throw new Error('provider account is already registered')
        if (!account || !secret) throw new Error('invalid provider account')
        data.accounts[id] = { secret, revision: randomUUID(), ...(metadata ? { metadata } : {}) }
      }),
    reconnect: (plugin, account, secret, active, expectedBindingIds) =>
      transact(active, (data) => {
        checkImpact(data.bindings, plugin, account, expectedBindingIds)
        const id = key(plugin, account)
        if (!Object.hasOwn(data.accounts, id)) throw new Error('provider account is not registered')
        if (!account || !secret) throw new Error('invalid provider account')
        data.accounts[id] = { secret, revision: randomUUID() }
      }),
    revoke: (plugin, account, revision, active, metadata) =>
      transact(active, (data) => {
        const id = key(plugin, account)
        const grant = data.accounts[id]
        if (grant && grant.revision === revision) {
          grant.secret = ''
          if (metadata !== undefined) grant.metadata = metadata
        }
      }),
    metadata: async (plugin, account) =>
      (await read()).accounts[key(plugin, account)]?.metadata ?? null,
    list: async (plugin) => {
      const data = await read()
      return Object.entries(data.accounts).flatMap(([id, value]) => {
        const parsed = JSON.parse(id) as [string, string]
        return parsed[0] === plugin
          ? [{ account: parsed[1], connected: value.secret.length > 0 }]
          : []
      })
    },
    bindings: async (remote, plugin) => {
      const data = await read()
      return data.bindings
        .filter((binding) => binding.remote === remote && binding.provider === plugin)
        .map((binding) => structuredClone(binding))
    },
    accountBindings: async (plugin, account) => {
      const data = await read()
      return data.bindings
        .filter((binding) => binding.provider === plugin && binding.account === account)
        .map(({ remote, kind, bindingId }) => ({ remote, kind, bindingId }))
    },
    secret: async (request) => {
      const data = await read()
      if (!data.bindings.some((binding) => bindingKey(binding) === bindingKey(request))) return null
      const grant = data.accounts[key(request.provider, request.account)]
      return grant?.secret ? grant : null
    },
    replaceGroup: (remote, plugin, expectedBindingIds, replacement, active) =>
      transact(active, (data) => {
        const existing = data.bindings.filter(
          (binding) => binding.remote === remote && binding.provider === plugin,
        )
        const actual = existing.map((binding) => binding.bindingId).sort()
        if (!isDeepStrictEqual(actual, [...expectedBindingIds].sort()))
          throw new Error('provider account impact changed')
        data.bindings = data.bindings.filter(
          (binding) => binding.remote !== remote || binding.provider !== plugin,
        )
        if (!replacement) return
        if (!replacement.account || !replacement.secret) throw new Error('invalid provider account')
        data.accounts[key(plugin, replacement.account)] = {
          secret: replacement.secret,
          revision: randomUUID(),
          ...(replacement.metadata === undefined ? {} : { metadata: replacement.metadata }),
        }
        for (const kind of ['mail', 'calendar', 'contacts'] as const) {
          const bindingId = randomUUID()
          const previous = existing.find(
            (binding) => binding.kind === kind && binding.account === replacement.account,
          )
          const selected = data.selections?.[remote]?.[kind]
          if (
            previous &&
            selected?.provider === plugin &&
            selected.account === replacement.account &&
            selected.bindingId === previous.bindingId
          )
            selected.bindingId = bindingId
          data.bindings.push({
            remote,
            kind,
            provider: plugin,
            account: replacement.account,
            resources: {},
            bindingId,
            lineage: previous?.lineage ?? randomUUID(),
          })
        }
      }),
    bind: (input, active) => {
      const binding: ProviderAccountBinding = {
        ...structuredClone(input),
        bindingId: '',
        lineage: '',
      }
      return transact(active, (data) => {
        if (!Object.hasOwn(data.accounts, key(binding.provider, binding.account)))
          throw new Error('provider account is not registered')
        const id = bindingKey(binding)
        const previous = data.bindings.find((item) => bindingKey(item) === id)
        binding.lineage = previous?.lineage ?? randomUUID()
        if (previous && isDeepStrictEqual(previous.resources, binding.resources))
          binding.bindingId = previous.bindingId
        else binding.bindingId = randomUUID()
        data.bindings = data.bindings.filter((item) => bindingKey(item) !== id)
        data.bindings.push(binding)
      })
    },
    binding: async (request) => {
      const found = (await read()).bindings.find((item) => bindingKey(item) === bindingKey(request))
      return found ? structuredClone(found) : null
    },
    unlink: (request, active, expectedBindingId) =>
      transact(active, (data) => {
        const existing = data.bindings.find((item) => bindingKey(item) === bindingKey(request))
        if (expectedBindingId !== undefined && existing?.bindingId !== expectedBindingId)
          throw new Error('provider account impact changed')
        data.bindings = data.bindings.filter((item) => bindingKey(item) !== bindingKey(request))
      }),
    remove: (plugin, account, active, expectedBindingIds) =>
      transact(active, (data) => {
        checkImpact(data.bindings, plugin, account, expectedBindingIds)
        delete data.accounts[key(plugin, account)]
        data.bindings = data.bindings.filter(
          (item) => item.provider !== plugin || item.account !== account,
        )
      }),
  }
}
