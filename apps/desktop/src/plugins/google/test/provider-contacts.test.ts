import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { contactsOperations } from '../main/provider-contacts'

const scope = { vault: 'vault', provider: 'google', account: 'account' }

describe('Google contacts provider', () => {
  it('maps paginated People connections into scoped contact records', async () => {
    const calls: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        calls.push(String(input))
        const page =
          calls.length === 1
            ? {
                connections: [
                  {
                    resourceName: 'people/c1',
                    names: [{ displayName: 'Ada' }],
                    emailAddresses: [{ value: 'ada@example.test' }],
                  },
                ],
                nextPageToken: 'next',
              }
            : {
                connections: [
                  { resourceName: 'people/c2', emailAddresses: [{ value: 'grace@example.test' }] },
                ],
              }
        return new Response(JSON.stringify(page), { status: 200 })
      },
    })
    const operation = contactsOperations({ scope, api: () => api }).contacts!
    const result = await operation(
      { addressBookId: 'contacts', limit: 1 },
      new AbortController().signal,
    )
    expect(result).toEqual({
      ok: true,
      value: {
        items: [
          {
            ...scope,
            id: 'people/c1',
            parentId: 'contacts',
            name: 'Ada',
            addresses: [{ address: 'ada@example.test' }],
          },
        ],
        nextCursor: 'next',
      },
    })
    expect(calls).toHaveLength(1)
  })

  it('limits visible books and rejects reads from an ungranted book', async () => {
    let requests = 0
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async () => {
        requests += 1
        return new Response(JSON.stringify({ connections: [] }))
      },
    })
    const operations = contactsOperations({ scope, api: () => api }, ['contacts'])
    expect(await operations.addressBooks!({}, new AbortController().signal)).toEqual({
      ok: true,
      value: ['contacts'],
    })
    expect(
      await operations.contacts!({ addressBookId: 'otherContacts' }, new AbortController().signal),
    ).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    expect(requests).toBe(0)
  })

  it('distinguishes quota exhaustion from revoked permissions', async () => {
    const api = new GoogleApi({
      accessToken: async () => 't',
      fetch: async () =>
        Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 }),
    })
    expect(
      await contactsOperations({ scope, api: () => api }).contacts!(
        { addressBookId: 'contacts' },
        new AbortController().signal,
      ),
    ).toMatchObject({ ok: false, error: { code: 'rate-limited' } })
  })
  it('returns a safe permission error for an expired Google grant', async () => {
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async () =>
        new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), { status: 403 }),
    })
    const operation = contactsOperations({ scope, api: () => api }).contacts!
    const result = await operation({ addressBookId: 'contacts' }, new AbortController().signal)
    expect(result).toMatchObject({ ok: false, error: { code: 'permission-denied' } })
  })
})
