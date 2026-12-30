import { isProviderWrite } from '@holi/shared'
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
    updateDraft: true,
    reviewDraft: true,
    send: true,
    triage: true,
    historyCheckpoint: true,
    historyChanges: true,
  },
  calendar: {
    calendars: true,
    events: true,
    createEvent: true,
    updateEvent: true,
    deleteEvent: true,
    respondEvent: true,
  },
  contacts: { suggestions: true, contacts: true, addressBooks: true },
}

export interface ProviderServiceCatalog {
  register<K extends ProviderServiceKind>(
    remote: string,
    pluginId: string,
    kind: K,
    registration: ProviderRegistration<K>,
    active: () => boolean,
    activation: AbortSignal,
  ): () => void
  list<K extends ProviderServiceKind>(
    remote: string,
    kind: K,
    connected: (kind: ProviderServiceKind, provider: string, account: string) => Promise<boolean>,
    callerActive: () => boolean,
    bindingId?: (provider: string, account: string) => Promise<string | null>,
  ): Promise<ProviderService<K>[]>
  execute<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
    remote: string,
    kind: K,
    provider: string,
    accountId: string,
    operation: O,
    request: ProviderRequest<K, O>,
    callerActive: () => boolean,
    connected: () => Promise<{ signal: AbortSignal; bindingId: string } | null>,
    bindingId?: string,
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
      label?: string
      activation: AbortSignal
      controller: AbortController
      handlers: Map<string, unknown>
      active: () => boolean
    }
  >()
  const key = (remote: string, kind: ProviderServiceKind, provider: string, account: string) =>
    JSON.stringify([remote, kind, provider, account])
  return {
    register(remote, provider, kind, registration, active, activation) {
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
      const entry = {
        remote,
        kind,
        provider,
        account,
        label: registration.label,
        handlers,
        active,
        activation,
        controller: new AbortController(),
      }
      registrations.set(id, entry)
      return () => {
        if (registrations.get(id) === entry) {
          registrations.delete(id)
          entry.controller.abort()
        }
      }
    },
    async list(remote, kind, connected, callerActive, bindingId) {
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
      const services = await Promise.all(
        entries.map(async ({ provider, account, label, handlers }, index) => {
          if (
            !available[index] ||
            !callerActive() ||
            !entries[index]?.active() ||
            registrations.get(key(remote, kind, provider, account)) !== entries[index]
          )
            return null
          const currentBinding = bindingId ? await bindingId(provider, account) : null
          if (bindingId && (!currentBinding || !callerActive())) return null
          return {
            kind,
            provider,
            account,
            ...(currentBinding ? { bindingId: currentBinding } : {}),
            ...(label ? { label } : {}),
            operations: [...handlers.keys()] as ProviderOperation<typeof kind>[],
          }
        }),
      )
      return services.filter((service) => service !== null)
    },
    async execute(
      remote,
      kind,
      provider,
      accountId,
      operation,
      request,
      callerActive,
      connected,
      bindingId,
    ) {
      const entry = registrations.get(key(remote, kind, provider, accountId))
      const handler = entry?.handlers.get(String(operation)) as
        ProviderHandler<typeof kind, typeof operation> | undefined
      const connection = callerActive() && entry?.active() && handler ? await connected() : null
      const signal = connection?.signal
      if (
        !entry ||
        !handler ||
        !connection ||
        !signal ||
        signal.aborted ||
        (bindingId !== undefined && connection.bindingId !== bindingId) ||
        !callerActive() ||
        registrations.get(key(remote, kind, provider, accountId)) !== entry ||
        !entry.active()
      )
        return {
          ok: false,
          error: { code: 'unsupported', message: 'Operation unavailable for this account' },
        }
      const combined = AbortSignal.any([signal, entry.controller.signal, entry.activation])
      let result
      try {
        result = await handler(request, combined)
      } catch (error) {
        if (!combined.aborted && !isProviderWrite(String(operation))) throw error
      }
      if (
        result &&
        !result.ok &&
        result.error.code === 'revoked' &&
        callerActive() &&
        !entry.activation.aborted
      )
        return { ok: false, error: { code: 'revoked', message: 'Provider access was revoked' } }
      return result &&
        !combined.aborted &&
        callerActive() &&
        entry.active() &&
        registrations.get(key(remote, kind, provider, accountId)) === entry
        ? result
        : {
            ok: false,
            error: {
              code: isProviderWrite(String(operation)) ? 'uncertain' : 'unavailable',
              message: 'Operation no longer available',
            },
          }
    },
  }
}
