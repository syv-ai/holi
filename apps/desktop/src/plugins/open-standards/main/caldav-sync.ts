import { createHash } from 'node:crypto'
import type { CaldavClient } from './caldav'

export type CaldavSnapshot = {
  collections: Record<
    string,
    { token?: string; events: Record<string, { ics: string; etag: string }> }
  >
}

export function caldavSync(provider: { client: CaldavClient; selected: string[] }) {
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
      const prior = previous as CaldavSnapshot | null
      const result: CaldavSnapshot = { collections: {} }
      for (const collection of await provider.client.collections(signal)) {
        if (signal.aborted) throw signal.reason
        if (
          provider.selected.length &&
          !provider.selected.includes(collection.href) &&
          !provider.selected.includes(eventId(collection.href))
        )
          continue
        const old = prior?.collections[collection.href]
        let token = collection.token
        let items: Array<{ href: string; etag: string }>
        let full = !cursor || !old || !token || !old.token
        if (!full && token && old?.token) {
          const changes = await provider.client.sync(collection.href, old.token, signal)
          if (changes === 'expired' || changes === 'unsupported') full = true
          else {
            token = changes.token
            const byHref = new Map(Object.entries(old.events))
            for (const item of changes.changes) {
              if (item.etag === null) byHref.delete(item.href)
              else {
                const event = await provider.client.get(item.href, signal)
                byHref.set(item.href, event)
              }
            }
            result.collections[collection.href] = { token, events: Object.fromEntries(byHref) }
          }
        }
        if (full) {
          items = await provider.client.list(collection.href, signal)
          const events: CaldavSnapshot['collections'][string]['events'] = {}
          for (const item of items) {
            const cached = old?.events[item.href]
            events[item.href] =
              cached?.etag === item.etag ? cached : await provider.client.get(item.href, signal)
          }
          result.collections[collection.href] = { ...(token ? { token } : {}), events }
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
    },
  }
}

export function eventId(href: string) {
  return createHash('sha256').update(href).digest('hex')
}

export function revision(href: string, etag: string) {
  return createHash('sha256')
    .update(JSON.stringify([href, etag]))
    .digest('hex')
}
