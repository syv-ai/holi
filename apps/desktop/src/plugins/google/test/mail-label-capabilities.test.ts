import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { emptyVaultSnapshot } from '@holi/shared'
import { createCapabilityRegistry, type Door } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import type { GoogleAccountsManager } from '../main/accounts'
import { googleCapabilities, disposeGoogleCapabilities } from '../main/capabilities'
import { createMailLabels } from '../main/mail-labels'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function rig() {
  const root = await mkdtemp(join(tmpdir(), 'mail-label-capabilities-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const coordinator = createMailLabels(root)
  let current = true
  const lookups: [string, string | undefined][] = []
  const session = { accountSub: 'connection-1', getAccessToken: async () => 'token' }
  const capabilities = googleCapabilities({
    sendQuestion: async () => {},
    accounts: {
      bindingFor: async (remote: string, expected?: string) => {
        lookups.push([remote, expected])
        if (remote !== 'owner/vault' || expected !== session.accountSub) return null
        return { session, revision: 'binding-1', isCurrent: () => current }
      },
    } as unknown as GoogleAccountsManager,
    mailLabels: coordinator,
    dataFor: async () => null,
    settings: {
      read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
      write: async () => {},
    },
  })
  cleanups.push(() => disposeGoogleCapabilities(capabilities))
  const registry = createCapabilityRegistry()
  registry.register(['google'], capabilities)
  const call = async (
    name: string,
    params: unknown = {},
    remote = 'owner/vault',
    door: Door = 'ui',
  ) =>
    (
      await registry.run(
        `google.${name}`,
        door,
        {
          remote,
          root,
          bundle: null,
          snapshot: async () => emptyVaultSnapshot(),
          claims: async () => [],
          core: noCoreServices(),
        },
        params,
      )
    ).value
  return {
    coordinator,
    call,
    lookups,
    retire: () => {
      current = false
    },
  }
}

const account = { expectedAccountSub: 'connection-1' }
const thread = (id: string, labels: string[] = ['INBOX']) => ({
  id,
  messages: [
    {
      id: `message-${id}`,
      threadId: id,
      labelIds: labels,
      internalDate: '1700000000000',
      snippet: 'Preview',
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'Subject', value: `Subject ${id}` },
          { name: 'From', value: 'Ada <ada@example.com>' },
          { name: 'Message-ID', value: `<${id}@example.com>` },
        ],
      },
    },
  ],
})

it('registers UI-only account-bound reads and refuses malformed inputs before lookup', async () => {
  const r = await rig()
  await r.coordinator.change('connection-1', 'thread-1', 'fyi', true, 0)
  await expect(r.call('mailLabels', { ...account, ids: ['thread-1'] })).resolves.toMatchObject({
    'thread-1': { labels: ['fyi'], revision: 1 },
  })
  expect(r.lookups).toEqual([['owner/vault', 'connection-1']])
  for (const params of [
    { ids: [] },
    { ...account, ids: [42] },
    { ...account, ids: ['../escape'] },
    { ...account, ids: [], subject: 'untrusted' },
  ])
    await expect(r.call('mailLabels', params)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(r.lookups).toHaveLength(1)
  await expect(
    r.call('mailLabels', { ...account, ids: ['thread-1'] }, 'another/vault'),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    r.call('mailLabels', { ...account, ids: [] }, 'owner/vault', 'cli'),
  ).rejects.toBeDefined()
  await expect(
    r.call('mailLabels', { ...account, ids: [] }, 'owner/vault', 'app'),
  ).rejects.toBeDefined()
})

it('resolves trusted Gmail metadata and refuses a binding retired while fetching it', async () => {
  const r = await rig()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(thread('thread-1')), { status: 200 })),
  )
  await expect(
    r.call('changeMailLabel', {
      ...account,
      threadId: 'thread-1',
      label: 'reply-needed',
      present: true,
      expectedRevision: 0,
    }),
  ).resolves.toMatchObject({
    labels: ['reply-needed'],
    subject: 'Subject thread-1',
    webUrl: expect.stringContaining('rfc822msgid'),
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      r.retire()
      return new Response(JSON.stringify(thread('thread-2')), { status: 200 })
    }),
  )
  await expect(
    r.call('changeMailLabel', {
      ...account,
      threadId: 'thread-2',
      label: 'fyi',
      present: true,
      expectedRevision: 0,
    }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await r.coordinator.read('connection-1', 'thread-2')).labels).toEqual([])
})

it('saves general automatic consent and board sync independently', async () => {
  const r = await rig()
  await expect(r.call('mailLabelPreferences', account)).resolves.toMatchObject({
    automatic: false,
    boardSync: true,
  })
  await r.call('setMailLabelPreferences', {
    ...account,
    preferences: { enabled: ['fyi'], automatic: true, boardSync: true },
    expectedRevision: 0,
  })
  await expect(
    r.call('setMailLabelPreferences', {
      ...account,
      preferences: { enabled: ['fyi'], automatic: true, boardSync: false },
      expectedRevision: 1,
    }),
  ).resolves.toMatchObject({ automatic: true, boardSync: false, revision: 2 })
  await expect(
    r.call('setMailLabelPreferences', {
      ...account,
      preferences: { enabled: ['fyi'], automatic: false, boardSync: false },
      expectedRevision: 2,
    }),
  ).resolves.toMatchObject({ automatic: false, boardSync: false, revision: 3 })
  await expect(
    r.call('setMailLabelPreferences', {
      ...account,
      preferences: { enabled: ['fyi'], automatic: true, boardSync: true },
      expectedRevision: 2,
    }),
  ).rejects.toThrow()
})

it('sorts all candidates before pagination and includes archived starred mail', async () => {
  const r = await rig()
  for (let n = 0; n < 105; n++)
    await r.coordinator.change(
      'connection-1',
      `thread-${String(n).padStart(3, '0')}`,
      'fyi',
      true,
      0,
    )
  let newest = 104
  let activeReads = 0
  let maxReads = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => {
      activeReads++
      maxReads = Math.max(maxReads, activeReads)
      await Promise.resolve()
      activeReads--
      const id = new URL(String(url)).pathname.split('/').at(-1)!
      const row = thread(id, ['STARRED'])
      const number = Number(id.slice(-3))
      row.messages[0]!.internalDate = String(
        1700000000000 + (number === newest ? 1000 : number) * 1000,
      )
      return new Response(JSON.stringify(row), { status: 200 })
    }),
  )
  const params = { ...account, label: 'fyi', mailbox: 'all', starred: true, limit: 1 }
  const first = (await r.call('mailLabelThreads', params)) as {
    threads: { id: string }[]
    nextPageToken: string
  }
  expect(first.threads.map(({ id }) => id)).toEqual(['thread-104'])
  expect(first.nextPageToken).toBeTruthy()
  expect(maxReads).toBeLessThanOrEqual(5)
  const second = await r.call('mailLabelThreads', { ...params, pageToken: first.nextPageToken })
  expect(second).toMatchObject({ threads: [{ id: 'thread-103' }] })
  await expect(r.call('mailLabelThreads', { ...params, mailbox: 'inbox' })).resolves.toMatchObject({
    threads: [],
    nextPageToken: null,
  })
  await expect(
    r.call('mailLabelThreads', { ...params, mailbox: 'sent', pageToken: first.nextPageToken }),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  newest = 0
  await expect(
    r.call('mailLabelThreads', { ...params, pageToken: first.nextPageToken }),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(r.call('mailLabelThreads', params)).resolves.toMatchObject({
    threads: [{ id: 'thread-000' }],
  })
  await r.coordinator.change('connection-1', 'thread-104', 'fyi', false, 1)
  await expect(
    r.call('mailLabelThreads', { ...params, pageToken: first.nextPageToken }),
  ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
})

it('does not turn unreadable candidate metadata into an exhausted page', async () => {
  const r = await rig()
  await r.coordinator.change('connection-1', 'thread-1', 'fyi', true, 0)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ id: 'wrong', messages: [] }), { status: 200 })),
  )
  await expect(
    r.call('mailLabelThreads', { ...account, label: 'fyi', mailbox: 'all' }),
  ).rejects.toBeDefined()
})
