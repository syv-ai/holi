import { createHash } from 'node:crypto'
import { CapabilityError } from '../../../main/plugin-api'
import { fetchThreadMetadata, summarizeThreadMetadata, type MailPage } from './gmail'
import type { GoogleApi } from './api'
import type { MailLabelId } from '../shared/mail-labels'

export type MailLabelListFilter = {
  mailbox: 'inbox' | 'sent' | 'all'
  unread?: boolean
  starred?: boolean
}

function matchesMailLabelListFilter(
  thread: { labels: string[]; unread: boolean; starred: boolean },
  filter: MailLabelListFilter,
): boolean {
  if (filter.mailbox === 'inbox' && !thread.labels.includes('INBOX')) return false
  if (filter.mailbox === 'sent' && !thread.labels.includes('SENT')) return false
  if (filter.unread !== undefined && thread.unread !== filter.unread) return false
  if (filter.starred !== undefined && thread.starred !== filter.starred) return false
  return true
}

export async function listMailLabelThreads(input: {
  api: GoogleApi
  connectionId: string
  bindingRevision: string
  label: MailLabelId
  candidates: { threadId: string; revision: number }[]
  filter: MailLabelListFilter
  pageToken?: string
  limit?: number
  assertCurrent(): void
}): Promise<MailPage> {
  const candidates = [...input.candidates].sort((a, b) =>
    a.threadId.localeCompare(b.threadId, 'en'),
  )
  const limit = input.limit ?? 50
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        input.connectionId,
        input.bindingRevision,
        input.label,
        input.filter.mailbox,
        input.filter.unread ?? null,
        input.filter.starred ?? null,
        limit,
        candidates.map(({ threadId, revision }) => [threadId, revision]),
      ]),
    )
    .digest('hex')
  let offset = 0
  if (input.pageToken !== undefined) {
    const match = /^([a-f0-9]{64}):([0-9]+)$/.exec(input.pageToken)
    offset = Number(match?.[2])
    if (
      !match ||
      match[1] !== digest ||
      !Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset >= candidates.length ||
      offset % limit !== 0
    )
      throw new CapabilityError('BAD_REQUEST', 'Mail label page changed; reload the list')
  }
  input.assertCurrent()
  const ids = candidates.slice(offset, offset + limit).map(({ threadId }) => threadId)
  const rows = await fetchThreadMetadata(input.api, ids, new Set(ids), { failOnTransient: true })
  input.assertCurrent()
  if (rows.some(({ kind }) => kind === 'unreadable'))
    throw new CapabilityError(
      'UNAVAILABLE',
      'Could not read mail label candidates; retry this page',
    )
  const matching = rows.filter((row) => {
    if (row.kind !== 'readable') return false
    const labels = [...new Set(row.messages.flatMap((message) => message.labelIds ?? []))]
    return matchesMailLabelListFilter(
      { labels, unread: labels.includes('UNREAD'), starred: labels.includes('STARRED') },
      input.filter,
    )
  })
  const threads = await summarizeThreadMetadata(input.api, matching, undefined, { basic: true })
  input.assertCurrent()
  return {
    threads,
    nextPageToken: offset + limit < candidates.length ? `${digest}:${offset + limit}` : null,
    syncedAt: new Date().toISOString(),
  }
}
