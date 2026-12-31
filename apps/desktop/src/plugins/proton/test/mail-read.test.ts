import { expect, test } from 'vitest'
import { mailReads } from '../main/mail-read'

const scope = { vault: 'test/vault', provider: 'proton', account: 'ada' }

test('rejects a page whose total changes during a continuation', async () => {
  const reads = mailReads(scope, async (args) => {
    if (args[0] === 'settings') return { [args[1]!]: [] }
    const page = Number(args[args.indexOf('--page') + 1])
    return {
      conversations: [{ id: `thread-${page}`, subject: 'Thread', num_unread: 0, labels: [] }],
      count: 1,
      page,
      page_size: 1,
      total: page === 0 ? 2 : 3,
      has_more: true,
    }
  })
  const signal = new AbortController().signal
  const first = await reads.threads({ limit: 1 }, signal)
  if (!first.ok || !first.value.nextCursor) throw new Error('Missing first page')
  const second = await reads.threads({ limit: 1, cursor: first.value.nextCursor }, signal)
  expect(second).toMatchObject({ ok: false })
})

test('rejects a short intermediate mail page rather than skipping records', async () => {
  const reads = mailReads(scope, async (args) => {
    if (args[0] === 'settings') return { folders: [] }
    return {
      conversations: [{ id: 'one', subject: 'Thread', num_unread: 0, labels: [] }],
      count: 1,
      page: 0,
      page_size: 2,
      total: 4,
      has_more: true,
    }
  })
  await expect(reads.threads({ limit: 2 }, new AbortController().signal)).resolves.toMatchObject({
    ok: false,
  })
})

test('reads zero-based Proton pages without losing Unicode or requesting an extra page', async () => {
  const reads = mailReads(scope, async (args) => {
    if (args[0] === 'settings') return { [args[1]!]: [] }
    const page = args[args.indexOf('--page') + 1]
    if (
      args[0] !== 'conversations' ||
      args[1] !== 'list' ||
      !args.includes('--limit') ||
      !args.includes('--folder=inbox') ||
      !args.includes('--keyword=idéer')
    )
      throw new Error('Unsupported CLI invocation')
    return {
      conversations: [
        {
          id: 'A'.repeat(86) + '==',
          subject: page === '0' ? 'Grønne idéer' : '次のページ',
          num_unread: 1,
          labels: ['0'],
        },
      ],
      count: 1,
      page: Number(page),
      page_size: 1,
      has_more: page === '0',
      total: 2,
    }
  })
  const signal = new AbortController().signal
  const first = await reads.threads({ query: 'idéer', folderId: '0', limit: 1 }, signal)
  expect(first).toMatchObject({
    ok: true,
    value: {
      items: [{ subject: 'Grønne idéer', folderIds: ['0'] }],
      nextCursor: expect.any(String),
    },
  })
  if (!first.ok || !first.value.nextCursor) throw new Error('Missing first page')
  const second = await reads.threads(
    { query: 'idéer', folderId: '0', limit: 1, cursor: first.value.nextCursor },
    signal,
  )
  expect(second).toMatchObject({
    ok: true,
    value: { items: [{ subject: '次のページ' }], nextCursor: null },
  })
})
