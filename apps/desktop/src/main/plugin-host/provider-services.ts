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

const allowedOperations: { [K in ProviderServiceKind]: Record<ProviderOperation<K>, true> } = {
  mail: {
    folders: true,
    threads: true,
    messages: true,
    labels: true,
    createDraft: true,
    send: true,
  },
  calendar: {
    calendars: true,
    events: true,
    createEvent: true,
    updateEvent: true,
    deleteEvent: true,
  },
  contacts: { contacts: true, addressBooks: true },
}

export interface ProviderServiceCatalog {
  register<K extends ProviderServiceKind>(
    remote: string,
    pluginId: string,
    kind: K,
    registration: ProviderRegistration<K>,
    active: () => boolean,
  ): () => void
  list<K extends ProviderServiceKind>(
    remote: string,
    kind: K,
    connected: (kind: ProviderServiceKind, provider: string, account: string) => Promise<boolean>,
    callerActive: () => boolean,
  ): Promise<ProviderService<K>[]>
  execute<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
    remote: string,
    kind: K,
    provider: string,
    accountId: string,
    operation: O,
    request: ProviderRequest<K, O>,
    callerActive: () => boolean,
    connected: (kind: ProviderServiceKind, provider: string, account: string) => Promise<boolean>,
  ): Promise<ProviderResult<ProviderValue<K, O>>>
}

export function createProviderServiceCatalog(): ProviderServiceCatalog {
  const registrations = new Map<
    string,
    {
      remote: string
      kind: ProviderServiceKind
      provider: string
      account: string
      handlers: Map<string, unknown>
      active: () => boolean
    }
  >()
  const key = (remote: string, kind: ProviderServiceKind, provider: string, account: string) =>
    JSON.stringify([remote, kind, provider, account])
  return {
    register(remote, provider, kind, registration, active) {
      const { account, operations } = registration
      const id = key(remote, kind, provider, account)
      if (registrations.has(id))
        throw new Error(provider + ' already registered ' + kind + ' for this account')
      const handlers = new Map(
        Object.entries(operations).filter(
          ([name, handler]) =>
            Object.hasOwn(allowedOperations[kind], name) && typeof handler === 'function',
        ),
      )
      const entry = { remote, kind, provider, account, handlers, active }
      registrations.set(id, entry)
      return () => {
        if (registrations.get(id) === entry) registrations.delete(id)
      }
    },
    async list(remote, kind, connected, callerActive) {
      const entries = [...registrations.values()].filter(
        (entry) => entry.remote === remote && entry.kind === kind,
      )
      const available = await Promise.all(
        entries.map(
          async (entry) =>
            callerActive() &&
            entry.active() &&
            (await connected(entry.kind, entry.provider, entry.account)),
        ),
      )
      return entries.flatMap(({ provider, account, handlers }, index) =>
        available[index] &&
        callerActive() &&
        entries[index]?.active() &&
        registrations.get(key(remote, kind, provider, account)) === entries[index]
          ? [
              {
                kind,
                provider,
                account,
                operations: [...handlers.keys()] as ProviderOperation<typeof kind>[],
              },
            ]
          : [],
      )
    },
    async execute(remote, kind, provider, accountId, operation, request, callerActive, connected) {
      const entry = registrations.get(key(remote, kind, provider, accountId))
      const handler = entry?.handlers.get(String(operation)) as
        ProviderHandler<typeof kind, typeof operation> | undefined
      if (
        !callerActive() ||
        !entry?.active() ||
        !handler ||
        !(await connected(kind, provider, accountId)) ||
        !callerActive() ||
        registrations.get(key(remote, kind, provider, accountId)) !== entry ||
        !entry.active()
      )
        return {
          ok: false,
          error: { code: 'unsupported', message: 'Operation unavailable for this account' },
        }
      const result = await handler(request)
      return callerActive() &&
        entry.active() &&
        registrations.get(key(remote, kind, provider, accountId)) === entry
        ? result
        : {
            ok: false,
            error: { code: 'unavailable', message: 'Operation no longer available' },
          }
    },
  }
}
