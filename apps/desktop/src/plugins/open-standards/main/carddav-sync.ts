import { createHash } from 'node:crypto'
import type { CarddavClient } from './carddav-client'

export type CarddavSnapshot = {
  collections: Record<
    string,
    { token?: string; contacts: Record<string, { vcard: string; etag: string }> }
  >
}

export function carddavSync(provider: {
  client: CarddavClient
  selected: string[]
  onFailure?: (error: unknown) => void
}) {
  return {
    refresh: async ({
      cursor,
      previous,
      signal,
    }: {
      cursor: string | null
      previous: unknown
      signal: AbortSignal
    }) => {
      try {
        const prior = previous as CarddavSnapshot | null
        const result: CarddavSnapshot = { collections: {} }
        for (const collection of await provider.client.collections(signal)) {
          if (signal.aborted) throw signal.reason
          if (
            provider.selected.length &&
            !provider.selected.includes(collection.href) &&
            !provider.selected.includes(addressBookId(collection.href))
          )
            continue
          const old = prior?.collections[collection.href]
          let token = collection.token
          let full = !cursor || !old || !token || !old.token
          if (!full && token && old?.token) {
            const changes = await provider.client.sync(collection.href, old.token, signal)
            if (changes === 'expired' || changes === 'unsupported') full = true
            else {
              token = changes.token
              const byHref = new Map(Object.entries(old.contacts))
              for (const item of changes.changes) {
                if (item.etag === null) byHref.delete(item.href)
                else {
                  const card = await provider.client.get(item.href, signal)
                  byHref.set(item.href, card)
                }
              }
              result.collections[collection.href] = { token, contacts: Object.fromEntries(byHref) }
            }
          }
          if (full) {
            const items = await provider.client.list(collection.href, signal)
            const contacts: CarddavSnapshot['collections'][string]['contacts'] = {}
            for (const item of items) {
              const cached = old?.contacts[item.href]
              contacts[item.href] =
                cached?.etag === item.etag ? cached : await provider.client.get(item.href, signal)
            }
            result.collections[collection.href] = { ...(token ? { token } : {}), contacts }
          }
        }
        return {
          value: result,
          cursor: JSON.stringify(
            Object.fromEntries(
              Object.entries(result.collections).map(([id, value]) => [id, value.token ?? 'etag']),
            ),
          ),
        }
      } catch (error) {
        provider.onFailure?.(error)
        throw error
      }
    },
  }
}

export function addressBookId(href: string) {
  return createHash('sha256').update(href).digest('hex')
}
