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
  textBody?: { partId: string }[]
  bodyValues?: Record<string, { value: string }>
  attachments?: {
    blobId: string
    name?: string
    type?: string
    size?: number
    cid?: string
    disposition?: string
  }[]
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
        const state = (await call<{ state: string }>('Email/get', { ids: [], properties: ['id'] }))
          .state
        const emails: Email[] = []
        let position = 0
        for (;;) {
          const page = await call<{ ids: string[] }>('Email/query', {
            filter: {},
            position,
            limit: provider.client.maxObjectsInGet,
          })
          for (
            let offset = 0;
            offset < page.ids.length;
            offset += provider.client.maxObjectsInGet
          ) {
            const batch = await call<{ list: Email[] }>('Email/get', {
              ids: page.ids.slice(offset, offset + provider.client.maxObjectsInGet),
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
                'textBody',
                'bodyValues',
                'attachments',
              ],
              fetchTextBodyValues: true,
            })
            emails.push(...batch.list)
          }
          if (page.ids.length < provider.client.maxObjectsInGet) break
          position += page.ids.length
        }
        return { value: { emails }, cursor: state }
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
              'textBody',
              'bodyValues',
              'attachments',
            ],
            fetchTextBodyValues: true,
          })
          const byId = new Map(emails.map((email) => [email.id, email]))
          for (const id of changed.slice(offset, offset + provider.client.maxObjectsInGet))
            byId.delete(id)
          for (const email of batch.list) byId.set(email.id, email)
          emails = [...byId.values()]
        }
        const destroyed = new Set(page.destroyed)
        emails = emails.filter((email) => !destroyed.has(email.id))
        state = page.newState
        if (!page.hasMoreChanges) break
      }
      return { value: { emails }, cursor: state }
    },
  }
}
