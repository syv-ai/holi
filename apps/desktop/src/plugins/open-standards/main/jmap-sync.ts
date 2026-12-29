import type { JmapProvider } from './jmap'

type Email = {
  id: string
  threadId: string
  mailboxIds: Record<string, boolean>
  keywords?: Record<string, boolean>
  from?: { name?: string; email?: string }[]
  to?: { name?: string; email?: string }[]
  cc?: { name?: string; email?: string }[]
  bcc?: { name?: string; email?: string }[]
  subject?: string
  receivedAt?: string
  sentAt?: string
}

type Snapshot = { emails: Email[] }
type Changes = {
  oldState: string
  newState: string
  hasMoreChanges: boolean
  created: string[]
  updated: string[]
  destroyed: string[]
}

export function historyAdapter(provider: JmapProvider) {
  return {
    async refresh({
      cursor,
      previous,
      signal,
    }: {
      cursor: string | null
      previous: unknown
      signal: AbortSignal
    }) {
      const call = <T>(method: string, args: Record<string, unknown>) =>
        provider.client.call<T>(method, args, signal)
      const prior = previous as Snapshot | null
      if (!cursor || !prior) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const emails: Email[] = []
          let position = 0
          let queryState: string | undefined
          let changed = false
          for (;;) {
            const page = await call<{ ids: string[]; queryState: string }>('Email/query', {
              filter: {},
              position,
              limit: provider.client.maxObjectsInGet,
            })
            if (!page.queryState) throw new Error('JMAP Email/query omitted queryState')
            if (queryState !== undefined && page.queryState !== queryState) {
              changed = true
              break
            }
            queryState = page.queryState
            const ids = page.ids ?? []
            for (let offset = 0; offset < ids.length; offset += provider.client.maxObjectsInGet) {
              const batch = await call<{ list: Email[] }>('Email/get', {
                ids: ids.slice(offset, offset + provider.client.maxObjectsInGet),
                properties: [
                  'id',
                  'threadId',
                  'mailboxIds',
                  'keywords',
                  'from',
                  'to',
                  'cc',
                  'bcc',
                  'subject',
                  'receivedAt',
                  'sentAt',
                ],
              })
              emails.push(...batch.list)
            }
            if (ids.length === 0) break
            position += ids.length
          }
          if (changed) continue
          const state = (
            await call<{ state: string }>('Email/get', { ids: [], properties: ['id'] })
          ).state
          return { value: { emails }, cursor: state }
        }
        throw new Error('JMAP query changed during bootstrap')
      }
      let state = cursor
      let emails = [...prior.emails]
      for (;;) {
        let page: Changes
        try {
          page = await call<Changes>('Email/changes', {
            sinceState: state,
            maxChanges: provider.client.maxObjectsInGet,
          })
        } catch (error) {
          if (
            error instanceof Error &&
            'type' in error &&
            (error as { type: string }).type === 'cannotCalculateChanges'
          )
            return { value: prior, cursor, expired: true }
          throw error
        }
        if (page.oldState !== state)
          throw new Error('JMAP Email/changes returned an unexpected oldState')
        const changed = [...new Set([...page.created, ...page.updated])]
        for (let offset = 0; offset < changed.length; offset += provider.client.maxObjectsInGet) {
          const batch = await call<{ list: Email[] }>('Email/get', {
            ids: changed.slice(offset, offset + provider.client.maxObjectsInGet),
            properties: [
              'id',
              'threadId',
              'mailboxIds',
              'keywords',
              'from',
              'to',
              'cc',
              'bcc',
              'subject',
              'receivedAt',
              'sentAt',
            ],
          })
          const byId = new Map(emails.map((email) => [email.id, email]))
          for (const id of changed.slice(offset, offset + provider.client.maxObjectsInGet))
            byId.delete(id)
          for (const email of batch.list) byId.set(email.id, email)
          emails = [...byId.values()]
        }
        const destroyed = new Set(page.destroyed)
        emails = emails.filter((email) => !destroyed.has(email.id))
        if (page.hasMoreChanges && page.newState === state)
          throw new Error('JMAP Email/changes did not advance')
        state = page.newState
        if (!page.hasMoreChanges) break
      }
      return { value: { emails }, cursor: state }
    },
  }
}
