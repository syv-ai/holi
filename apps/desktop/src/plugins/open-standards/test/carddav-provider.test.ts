import { expect, it } from 'vitest'
import { carddavOperations } from '../main/carddav'
import type { CarddavSnapshot } from '../main/carddav-sync'

const scope = { vault: 'vault', provider: 'open-standards', account: 'account' }
const href = 'https://dav.example.test/books/one/'
const card = (name: string) =>
  ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, 'EMAIL:a@example.test', 'END:VCARD'].join('\r\n')

function harness() {
  let snapshot: CarddavSnapshot = {
    collections: {
      [href]: {
        token: 'one',
        contacts: {
          '/one/a.vcf': { vcard: card('Ada'), etag: 'a' },
          '/one/b.vcf': { vcard: card('Ada'), etag: 'b' },
        },
      },
    },
  }
  let current = true
  let discoveryCalls = 0
  const client = {
    collections: async () => {
      discoveryCalls++
      return [{ href }]
    },
  } as never
  const operations = carddavOperations({
    scope,
    binding: { bindingId: 'binding', resources: { contacts: [] } },
    client,
    ctx: {
      providerSyncRead: async () => null,
      refreshProviderSync: async () => snapshot,
    } as never,
    current: async () => current,
  })
  return {
    operations,
    setSnapshot(value: CarddavSnapshot) {
      snapshot = value
    },
    disable() {
      current = false
    },
    discoveryCalls: () => discoveryCalls,
  }
}

it('binds contact pagination to its account, address book, and refreshed snapshot', async () => {
  const app = harness()
  const signal = new AbortController().signal
  const books = await app.operations.addressBooks!({}, signal)
  if (!books.ok) throw new Error('address-book listing failed')
  const bookId = books.value[0]!
  const first = await app.operations.contacts!({ addressBookId: bookId, limit: 1 }, signal)
  if (!first.ok) throw new Error('contact listing failed')
  expect(first.value.items[0]?.name).toBe('Ada')
  expect(first.value.nextCursor).toBeTruthy()
  expect(app.discoveryCalls()).toBe(1)
  const next = await app.operations.contacts!(
    { addressBookId: bookId, cursor: first.value.nextCursor!, limit: 1 },
    signal,
  )
  expect(next).toMatchObject({ ok: true, value: { items: [{ name: 'Ada' }], nextCursor: null } })
  app.setSnapshot({
    collections: {
      [href]: { token: 'two', contacts: { '/one/a.vcf': { vcard: card('Changed'), etag: 'c' } } },
    },
  })
  expect(
    await app.operations.contacts!(
      { addressBookId: bookId, cursor: first.value.nextCursor! },
      signal,
    ),
  ).toMatchObject({ ok: false, error: { code: 'invalid-input' } })
  app.disable()
  expect(await app.operations.contacts!({ addressBookId: bookId }, signal)).toMatchObject({
    ok: false,
  })
})
