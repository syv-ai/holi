import type {
  ProviderHandler,
  ProviderOperation,
  ProviderRegistration,
  ProviderRequest,
  ProviderResult,
  ProviderService,
  ProviderServiceKind,
  ProviderValue,
} from '@holi/shared'

export interface ProviderServiceCatalog {
  register<K extends ProviderServiceKind>(
    remote: string,
    pluginId: string,
    kind: K,
    registration: ProviderRegistration<K>,
    active: () => boolean,
  ): () => void
  list<K extends ProviderServiceKind>(remote: string, kind: K): Promise<ProviderService<K>[]>
  execute<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
    remote: string,
    kind: K,
    provider: string,
    accountId: string,
    operation: O,
    request: ProviderRequest<K, O>,
  ): Promise<ProviderResult<ProviderValue<K, O>>>
}

const unsupported = <T>(operation: string): ProviderResult<T> => ({
  ok: false,
  error: { code: 'unsupported', message: `${operation} is not supported` },
})

export function createProviderServiceCatalog(): ProviderServiceCatalog {
  type Entry = {
    pluginId: string
    kind: ProviderServiceKind
    registration: ProviderRegistration<ProviderServiceKind>
    active: () => boolean
  }
  const registrations = new Map<string, Entry[]>()
  return {
    register(remote, pluginId, kind, registration, active) {
      const entries = registrations.get(remote) ?? []
      if (entries.some((entry) => entry.pluginId === pluginId && entry.kind === kind))
        throw new Error(`${pluginId} already registered ${kind}`)
      const entry: Entry = {
        pluginId,
        kind,
        registration: registration as Entry['registration'],
        active,
      }
      entries.push(entry)
      registrations.set(remote, entries)
      let registered = true
      return () => {
        if (!registered) return
        registered = false
        const current = registrations.get(remote)
        if (current === undefined) return
        const index = current.indexOf(entry)
        if (index >= 0) current.splice(index, 1)
        if (current.length === 0) registrations.delete(remote)
      }
    },
    async list(remote, kind) {
      const available = (registrations.get(remote) ?? []).filter(
        (entry) => entry.kind === kind && entry.active(),
      )
      const services: ProviderService<ProviderServiceKind>[] = []
      for (const entry of available) {
        const accounts = await entry.registration.accounts()
        if (entry.active())
          services.push({
            kind: entry.kind,
            provider: entry.registration.provider,
            accounts,
            operations: Object.keys(
              entry.registration.operations,
            ) as ProviderOperation<ProviderServiceKind>[],
          })
      }
      return services as unknown as ProviderService<typeof kind>[]
    },
    async execute(remote, kind, provider, accountId, operation, request) {
      const entry = (registrations.get(remote) ?? []).find(
        (candidate) =>
          candidate.kind === kind &&
          candidate.registration.provider === provider &&
          candidate.active(),
      )
      if (entry === undefined) return unsupported(String(operation))
      const account = (await entry.registration.accounts()).find(
        ({ account: value }) => value.account === accountId,
      )
      if (!entry.active() || account === undefined) return unsupported(String(operation))
      const handler = entry.registration.operations[operation] as
        ProviderHandler<typeof kind, typeof operation> | undefined
      if (handler === undefined) return unsupported(String(operation))
      if (!entry.active()) return unsupported(String(operation))
      return handler(request as ProviderRequest<typeof kind, typeof operation>)
    },
  }
}
