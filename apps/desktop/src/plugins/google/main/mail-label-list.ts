import { createHash } from 'node:crypto'
import { CapabilityError } from '../../../main/plugin-api'
import {
  fetchThreadMetadata,
  summarizeThreadMetadata,
  type MailPage,
  type ThreadMetadata,
} from './gmail'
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
  const digest = createHash('sha256').update(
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
  let offset = 0
  let pageDigest: string | undefined
  if (input.pageToken !== undefined) {
    const match = /^([a-f0-9]{64}):([0-9]+)$/.exec(input.pageToken)
    offset = Number(match?.[2])
    if (!match || !Number.isSafeInteger(offset) || offset <= 0 || offset % limit !== 0)
      throw new CapabilityError('BAD_REQUEST', 'Mail label page changed; reload the list')
    pageDigest = match[1]
  }
  input.assertCurrent()
  const rows: ThreadMetadata[] = []
  for (let index = 0; index < candidates.length; index += 100) {
    input.assertCurrent()
    const ids = candidates.slice(index, index + 100).map(({ threadId }) => threadId)
    const chunk = await fetchThreadMetadata(input.api, ids, new Set(ids), {
      failOnTransient: true,
    })
    input.assertCurrent()
    if (chunk.some(({ kind }) => kind === 'unreadable'))
      throw new CapabilityError(
        'UNAVAILABLE',
        'Could not read mail label candidates; retry this page',
      )
    rows.push(...chunk)
  }
  const matching = rows.filter((row) => {
    if (row.kind !== 'readable') return false
    const labels = [...new Set(row.messages.flatMap((message) => message.labelIds ?? []))]
    return matchesMailLabelListFilter(
      { labels, unread: labels.includes('UNREAD'), starred: labels.includes('STARRED') },
      input.filter,
    )
  })
  const threads = await summarizeThreadMetadata(input.api, matching, undefined, {
    basic: true,
    mailboxLabel: input.filter.mailbox === 'sent' ? 'SENT' : null,
  })
  input.assertCurrent()
  threads.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
  const cursorDigest = digest
    .update(JSON.stringify(threads.map(({ id, date }) => [id, date])))
    .digest('hex')
  if (pageDigest !== undefined && pageDigest !== cursorDigest)
    throw new CapabilityError('BAD_REQUEST', 'Mail label page changed; reload the list')
  return {
    threads: threads.slice(offset, offset + limit),
    nextPageToken: offset + limit < threads.length ? `${cursorDigest}:${offset + limit}` : null,
    syncedAt: new Date().toISOString(),
  }
}
