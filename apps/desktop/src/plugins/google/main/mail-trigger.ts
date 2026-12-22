import { GoogleApiError, type GoogleApi } from './api'
import { parseAddress } from './gmail-headers'

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const PAGE_SIZE = '100'
const DEFAULT_PAGE_BUDGET = 20
const MAX_PAGE_BUDGET = 1000

type Arrival = { id: string; threadId: string; from: string }
type HistoryPage = {
  history?: { messagesAdded?: { message?: { id?: string; threadId?: string } }[] }[]
  nextPageToken?: string
  historyId?: string
}
type ThreadPage = { threads?: { id?: string }[]; nextPageToken?: string }
type Message = {
  id?: string
  threadId?: string
  labelIds?: string[]
  payload?: { headers?: { name?: string; value?: string }[] }
}
type Candidate = { id: string; threadId: string; from?: string; token?: string; matched?: boolean }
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
  const budget = Number.isFinite(pageBudget)
    ? Math.max(1, Math.min(MAX_PAGE_BUDGET, Math.floor(pageBudget)))
    : DEFAULT_PAGE_BUDGET
  let cursor: string | undefined
  let pageToken: string | undefined
  let candidates: Candidate[] = []
  let candidateIndex = 0
  let active = false
  let polling: Promise<void> | undefined
  let expiryLogged = false
  let ownEmail: string | undefined

  async function pollOnce(): Promise<void> {
    if (!(await current())) return
    let used = 0
    const request = async <T>(
      url: string,
      params?: Record<string, string | undefined>,
    ): Promise<T | undefined> => {
      if (used >= budget || !(await current())) return undefined
      used++
      const result = await api.get<T>(url, params)
      if (!(await current())) return undefined
      return result
    }
    if (!cursor) {
      const profile = await request<{ historyId?: string; emailAddress?: string }>(
        `${BASE}/profile`,
      )
      if (!profile) return
      if (!profile.historyId) throw new Error('Gmail profile did not return a historyId')
      cursor = profile.historyId
      ownEmail = profile.emailAddress?.toLowerCase()
    }
    while (used < budget && (await current())) {
      if (candidateIndex < candidates.length) {
        const candidate = candidates[candidateIndex]!
        if (candidate.from === undefined && !candidate.matched) {
          let message: Message
          try {
            const result = await request<Message>(
              `${BASE}/messages/${encodeURIComponent(candidate.id)}`,
              { format: 'metadata', metadataHeaders: 'From' },
            )
            if (!result) return
            message = result
          } catch (error) {
            if (error instanceof GoogleApiError && error.status === 404)
              log('Gmail could not read an added message; it remains pending for retry.')
            throw error
          }
          if (!message.id || !message.threadId || !Array.isArray(message.labelIds))
            throw new Error('Gmail returned incomplete added-message metadata')
          const header = message.payload?.headers?.find(
            (item) => item.name?.toLowerCase() === 'from',
          )
          const from = header ? parseAddress(header.value ?? null).email : null
          if (!header || !from) throw new Error('Gmail returned incomplete added-message metadata')
          const labels = new Set(message.labelIds)
          candidate.id = message.id
          candidate.threadId = message.threadId
          candidate.from = from
          if (labels.has('SENT') || labels.has('DRAFT') || from.toLowerCase() === ownEmail) {
            candidateIndex++
            continue
          }
        }
        if (!candidate.matched) {
          const page = await request<ThreadPage>(`${BASE}/threads`, {
            q: query,
            pageToken: candidate.token,
            maxResults: PAGE_SIZE,
          })
          if (!page) return
          if (page.threads?.some((thread) => thread.id === candidate.threadId))
            candidate.matched = true
          else if (page.nextPageToken) candidate.token = page.nextPageToken
          else candidateIndex++
          if (candidate.matched) {
            if (!(await current())) return
            happened({ id: candidate.id, threadId: candidate.threadId, from: candidate.from! })
            candidateIndex++
          }
        }
        continue
      }
      if (!active) active = true
      let page: HistoryPage | undefined
      try {
        page = await request<HistoryPage>(`${BASE}/history`, {
          startHistoryId: cursor,
          historyTypes: 'messageAdded',
          pageToken,
          maxResults: PAGE_SIZE,
        })
      } catch (error) {
        if (error instanceof GoogleApiError && error.status === 404) {
          if (!expiryLogged) {
            log('Gmail history cursor expired; restart the mail watch to resume.')
            expiryLogged = true
          }
          return
        }
        throw error
      }
      if (!page) return
      const added: Candidate[] = []
      for (const record of page.history ?? [])
        for (const item of record.messagesAdded ?? []) {
          const id = item.message?.id
          const threadId = item.message?.threadId
          if (!id || !threadId) throw new Error('Gmail returned a malformed added-message record')
          added.push({ id, threadId })
        }
      if (added.length > 10_000)
        throw new Error('Gmail history page exceeded the supported message limit')
      if (page.nextPageToken === undefined && !page.historyId)
        throw new Error('Gmail history page did not return a historyId')
      candidates = added
      candidateIndex = 0
      pageToken = page.nextPageToken
      if (pageToken === undefined) {
        cursor = page.historyId
        active = false
      }
      if (added.length === 0 && pageToken === undefined) return
    }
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
