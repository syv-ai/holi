import type { CalendarProviderService, MailProviderService } from '@holi/shared'

export type ProviderService = MailProviderService | CalendarProviderService
export type ProviderServiceKind = 'mail' | 'calendar'

export interface ProviderServiceCatalog {
  register(
    remote: string,
    pluginId: string,
    kind: ProviderServiceKind,
    service: ProviderService,
  ): () => void
  list(remote: string, kind: ProviderServiceKind): ProviderService[]
}

export function createProviderServiceCatalog(): ProviderServiceCatalog {
  const registrations = new Map<string, Map<string, Map<ProviderServiceKind, ProviderService>>>()
  return {
    register(remote, pluginId, kind, service) {
      let vault = registrations.get(remote)
      if (vault === undefined) {
        vault = new Map()
        registrations.set(remote, vault)
      }
      let owners = vault.get(pluginId)
      if (owners === undefined) {
        owners = new Map()
        vault.set(pluginId, owners)
      }
      if (owners.has(kind)) throw new Error(`${pluginId} already registered ${kind}`)
      owners.set(kind, service)
      let active = true
      return () => {
        if (!active) return
        active = false
        owners?.delete(kind)
        if (owners?.size === 0) vault?.delete(pluginId)
        if (vault?.size === 0) registrations.delete(remote)
      }
    },
    list(remote, kind) {
      return [...(registrations.get(remote)?.values() ?? [])].flatMap((services) => {
        const service = services.get(kind)
        return service === undefined ? [] : [service]
      })
    },
  }
}
