import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import type { JmapProvider } from '../main/jmap'
import { createJmapClient } from '../main/jmap-client'
import { readOperations } from '../main/jmap-read'

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const originalCa = https.globalAgent.options.ca
const servers: ReturnType<typeof https.createServer>[] = []

afterEach(async () => {
  https.globalAgent.options.ca = originalCa
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  )
})

async function serve(handler: Parameters<typeof https.createServer>[1]) {
  const server = https.createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as AddressInfo).port}`
}

function provider(endpoint: string) {
  let snapshot: { emails: Record<string, unknown>[] } = { emails: [] }
  let cursor: string | null = null
  const client = createJmapClient({
    endpoint: `${endpoint}/jmap`,
    username: 'ada',
    password: 'secret',
    accountId: 'jmap-account',
    maxObjectsInGet: 2,
    maxObjectsInSet: 2,
    consentedOrigins: [endpoint],
  })
  const ctx = {
    providerSyncRead: async () => ({ value: snapshot, cursor }),
    refreshProviderSync: async (
      _binding: unknown,
      adapter: {
        refresh(input: { cursor: string | null; previous: unknown; signal: AbortSignal }): Promise<{
          value: { emails: Record<string, unknown>[] }
          cursor: string | null
          expired?: boolean
        }>
      },
      signal: AbortSignal,
    ) => {
      const refreshed = await adapter.refresh({ cursor, previous: snapshot, signal })
      if (refreshed.expired) {
        const rebuilt = await adapter.refresh({ cursor: null, previous: null, signal })
        snapshot = rebuilt.value
        cursor = rebuilt.cursor
      } else {
        snapshot = refreshed.value
        cursor = refreshed.cursor
      }
      return snapshot
    },
    providerSyncPending: async () => [],
    setProviderSyncPending: async () => undefined,
  }
  const jmap = {
    scope: { vault: 'vault', provider: 'open-standards', account: 'ada' },
    bindingId: 'binding',
    ctx,
    client,
    writable: true,
    submission: false,
  } as unknown as JmapProvider
  return { operations: readOperations(jmap), snapshot: () => snapshot }
}

it('reads pages and multi-mailbox membership through a loopback JMAP server without DAV or Google', async () => {
  https.globalAgent.options.ca = cert
  const emails: Record<string, unknown>[] = [
    {
      id: 'e1',
      threadId: 't1',
      mailboxIds: { inbox: true, archive: true },
      keywords: { $seen: true },
      subject: 'one',
    },
    { id: 'e2', threadId: 't2', mailboxIds: { inbox: true }, keywords: {}, subject: 'two' },
    {
      id: 'e3',
      threadId: 't3',
      mailboxIds: { archive: true },
      keywords: { $seen: true },
      subject: 'three',
    },
  ]
  const origin = await serve((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        methodCalls: [string, Record<string, unknown>, string][]
      }
      const methodResponses = body.methodCalls.map(([method, args, tag]) => [
        method,
        { ...(dispatch(method, args) as Record<string, unknown>), accountId: 'jmap-account' },
        tag,
      ])
      response.end(JSON.stringify({ methodResponses }))
    })
  })
  function dispatch(method: string, args: Record<string, unknown>) {
    if (method === 'Email/get' && Array.isArray(args.ids))
      return {
        state: 's1',
        list: (args.ids as string[])
          .map((id) => emails.find((email) => email.id === id))
          .filter(Boolean),
      }
    if (method === 'Email/query') {
      const ids = emails
        .filter(
          (email) =>
            !args.filter ||
            !(args.filter as Record<string, unknown>).inMailbox ||
            (email.mailboxIds as Record<string, boolean>)[
              String((args.filter as Record<string, unknown>).inMailbox)
            ],
        )
        .map((email) => email.id)
      const position = Number(args.position ?? 0)
      const results = args.collapseThreads
        ? ids.filter(
            (id, index) =>
              ids.findIndex(
                (other) =>
                  emails.find((e) => e.id === other)?.threadId ===
                  emails.find((e) => e.id === id)?.threadId,
              ) === index,
          )
        : ids
      return {
        ids: results.slice(position, position + Number(args.limit)),
        queryState: 's1',
        total: results.length,
      }
    }
    if (method === 'Thread/get')
      return {
        list: (args.ids as string[]).map((id) => ({
          id,
          emailIds: [emails.find((email) => email.threadId === id)?.id],
        })),
      }
    if (method === 'Email/changes')
      return {
        oldState: 's1',
        newState: 's1',
        hasMoreChanges: false,
        created: [],
        updated: [],
        destroyed: [],
      }
    if (method === 'Mailbox/get')
      return {
        list: [
          { id: 'inbox', name: 'Inbox' },
          { id: 'archive', name: 'Archive' },
        ],
      }
    throw new Error(`Unexpected JMAP method: ${method}`)
  }
  const mail = provider(origin)
  const folders = await mail.operations.folders!({}, new AbortController().signal)
  expect(folders).toMatchObject({ ok: true, value: [{ id: 'inbox' }, { id: 'archive' }] })
  const first = await mail.operations.threads!(
    { folderId: 'inbox', limit: 1 },
    new AbortController().signal,
  )
  expect(first).toMatchObject({
    ok: true,
    value: { items: [{ id: 't1', folderIds: ['inbox', 'archive'] }] },
  })
  if (!first.ok) throw new Error('thread listing failed')
  const second = await mail.operations.threads!(
    { folderId: 'inbox', cursor: first.value.nextCursor ?? undefined, limit: 1 },
    new AbortController().signal,
  )
  expect(second).toMatchObject({ ok: true, value: { items: [{ id: 't2', unread: true }] } })
})

it('converges changes and deletions after reconnect and rebuilds on an expired state', async () => {
  https.globalAgent.options.ca = cert
  let expired = false
  let phase = 0
  let state = 's1'
  let emails: Record<string, unknown>[] = [
    { id: 'e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: {}, subject: 'initial' },
  ]
  const origin = await serve((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        methodCalls: [string, Record<string, unknown>, string][]
      }
      const methodResponses = body.methodCalls
        .map(([method, args, tag]) => {
          if (method === 'Email/get' && Array.isArray(args.ids))
            return [
              method,
              {
                state,
                list: (args.ids as string[])
                  .map((id) => emails.find((email) => email.id === id))
                  .filter(Boolean),
              },
              tag,
            ]
          if (method === 'Email/query')
            return [
              method,
              {
                ids: emails
                  .map((email) => email.id)
                  .slice(
                    Number(args.position ?? 0),
                    Number(args.position ?? 0) + Number(args.limit),
                  ),
                queryState: state,
                total: emails.length,
              },
              tag,
            ]
          if (method === 'Email/changes') {
            if (expired) return ['error', { type: 'cannotCalculateChanges' }, tag]
            if (phase === 1)
              return [
                method,
                {
                  oldState: 's1',
                  newState: 's2',
                  hasMoreChanges: false,
                  created: [],
                  updated: ['e1'],
                  destroyed: [],
                },
                tag,
              ]
            if (phase === 2)
              return [
                method,
                {
                  oldState: 's2',
                  newState: 's3',
                  hasMoreChanges: false,
                  created: [],
                  updated: [],
                  destroyed: ['e1'],
                },
                tag,
              ]
            return [
              method,
              {
                oldState: state,
                newState: state,
                hasMoreChanges: false,
                created: [],
                updated: [],
                destroyed: [],
              },
              tag,
            ]
          }
          throw new Error(`Unexpected JMAP method: ${method}`)
        })
        .map(([name, value, tag]) => [
          name,
          name === 'error' ? value : { ...(value as object), accountId: 'jmap-account' },
          tag,
        ])
      response.end(JSON.stringify({ methodResponses }))
    })
  })
  const mail = provider(origin)
  const history = mail.operations.historyChanges!
  const signal = new AbortController().signal
  const baseline = await mail.operations.historyCheckpoint!({}, signal)
  expect(baseline).toEqual({ ok: true, value: 's1' })
  phase = 1
  emails = [
    {
      id: 'e1',
      threadId: 't1',
      mailboxIds: { inbox: true, archive: true },
      keywords: {},
      subject: 'moved',
    },
  ]
  const moved = await history({ checkpoint: 's1', cursor: undefined }, signal)
  expect(moved).toMatchObject({
    ok: true,
    value: { checkpoint: 's2', changes: [{ threadId: 't1' }] },
  })
  phase = 2
  state = 's2'
  const deleted = await history({ checkpoint: 's2', cursor: undefined }, signal)
  expect(deleted).toMatchObject({ ok: true, value: { checkpoint: 's3', deletedThreadIds: ['t1'] } })
  expired = true
  state = 's4'
  emails = [{ id: 'e4', threadId: 't4', mailboxIds: { inbox: true }, subject: 'after expiry' }]
  const rebuilt = await history({ checkpoint: 's3', cursor: undefined }, signal)
  expect(rebuilt).toMatchObject({
    ok: true,
    value: { checkpoint: 's4', changes: [{ threadId: 't4' }], expired: false, nextCursor: null },
  })
})
