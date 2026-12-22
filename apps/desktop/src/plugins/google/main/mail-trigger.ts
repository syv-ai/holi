import { GoogleApiError, type GoogleApi } from './api'
import { parseAddress } from './gmail-headers'

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const PAGE_SIZE = '100'
const DEFAULT_PAGE_BUDGET = 5
const MAX_PAGE_BUDGET = 100

type Arrival = { id: string; threadId: string; from: string }
type HistoryPage = {
  history?: { messagesAdded?: { message?: { id?: string; threadId?: string } }[] }[]
  nextPageToken?: string
  historyId?: string
}
type ThreadPage = {
  threads?: { id?: string; messages?: { id?: string }[] }[]
  nextPageToken?: string
}
type Message = {
  id?: string
  threadId?: string
  labelIds?: string[]
  payload?: { headers?: { name?: string; value?: string }[] }
}

type Options = {
  api: GoogleApi
  query: string
  current: () => Promise<boolean>
  happened: (arrival: Arrival) => void
  log: (message: string) => void
  pageBudget?: number
}

export function createMailTrigger({
  api,
  query,
  current,
  happened,
  log,
  pageBudget = DEFAULT_PAGE_BUDGET,
}: Options): { poll(): Promise<void> } {
  const budget = Math.max(1, Math.min(MAX_PAGE_BUDGET, Math.floor(pageBudget)))
  let cursor: string | undefined
  let pageToken: string | undefined
  let candidates: { id: string; threadId: string }[] = []
  let active = false
  let polling: Promise<void> | undefined
  let expiryLogged = false

  const live = async () => current()
  const expired = (error: unknown) => error instanceof GoogleApiError && error.status === 404

  async function pollOnce(): Promise<void> {
    if (!(await live())) return
    if (!cursor) {
      const profile = await api.get<{ historyId?: string }>(`${BASE}/profile`)
      if (!(await live())) return
      if (!profile.historyId) throw new Error('Gmail profile did not return a historyId')
      cursor = profile.historyId
    }

    let used = 0
    while (
      used < budget &&
      (active || candidates.length > 0 || pageToken !== undefined || used === 0)
    ) {
      if (!(await live())) return
      if (candidates.length > 0) {
        const candidate = candidates[0]!
        try {
          const message = await api.get<Message>(
            `${BASE}/messages/${encodeURIComponent(candidate.id)}`,
            {
              format: 'metadata',
              metadataHeaders: 'From',
            },
          )
          if (!(await live())) return
          if (!message.id || !message.threadId)
            throw new Error('Gmail returned an incomplete added message')
          const labels = new Set(message.labelIds ?? [])
          const fromValue =
            message.payload?.headers?.find((header) => header.name?.toLowerCase() === 'from')
              ?.value ?? null
          const from = parseAddress(fromValue).email
          if (!labels.has('SENT') && !labels.has('DRAFT') && from) {
            const matches = await threadMatches(candidate.threadId)
            if (!(await live())) return
            if (matches) happened({ id: message.id, threadId: message.threadId, from })
          }
          candidates.shift()
          used++
        } catch (error) {
          if (expired(error)) {
            log('Gmail could not read an added message; it remains pending for retry.')
          }
          throw error
        }
        continue
      }

      if (!active) active = true
      let page: HistoryPage
      try {
        page = await api.get<HistoryPage>(`${BASE}/history`, {
          startHistoryId: cursor,
          historyTypes: 'messageAdded',
          pageToken,
          maxResults: PAGE_SIZE,
        })
      } catch (error) {
        if (expired(error)) {
          if (!expiryLogged) {
            log('Gmail history cursor expired; restart the mail watch to resume.')
            expiryLogged = true
          }
          return
        }
        throw error
      }
      if (!(await live())) return
      const added: { id: string; threadId: string }[] = []
      for (const record of page.history ?? []) {
        for (const item of record.messagesAdded ?? []) {
          const id = item.message?.id
          const threadId = item.message?.threadId
          if (!id || !threadId) throw new Error('Gmail returned a malformed added-message record')
          added.push({ id, threadId })
        }
      }
      if (added.length > 10_000)
        throw new Error('Gmail history page exceeded the supported message limit')
      candidates = added
      pageToken = page.nextPageToken
      if (pageToken === undefined) {
        if (!page.historyId) throw new Error('Gmail history page did not return a historyId')
        if (!(await live())) return
        cursor = page.historyId
        active = false
      }
      used++
    }
  }

  async function threadMatches(threadId: string): Promise<boolean> {
    let token: string | undefined
    let pages = 0
    do {
      if (++pages > MAX_PAGE_BUDGET)
        throw new Error('Gmail thread search exceeded the supported page limit')
      const page = await api.get<ThreadPage>(`${BASE}/threads`, {
        q: query,
        pageToken: token,
        maxResults: PAGE_SIZE,
      })
      if (page.threads?.some((thread) => thread.id === threadId)) return true
      token = page.nextPageToken
    } while (token)
    return false
  }

  return {
    poll() {
      if (polling) return polling
      polling = pollOnce().finally(() => {
        polling = undefined
      })
      return polling
    },
  }
}
