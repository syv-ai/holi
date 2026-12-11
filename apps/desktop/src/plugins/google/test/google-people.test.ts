import { describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import { listContacts, readContacts } from '../main/people'

interface RawPerson {
  names?: { displayName?: string }[]
  emailAddresses?: { value?: string }[]
}

function people(connections: RawPerson[], otherContacts: RawPerson[] = [], { fail = false } = {}) {
  const seen: string[] = []
  const fetchImpl = vi.fn(async (url: string) => {
    seen.push(url)
    const refuse = (status: number, reason: string) => ({
      ok: false,
      status,
      json: async () => ({}),
      text: async () => JSON.stringify({ error: { errors: [{ reason }] } }),
    })
    if (fail) return refuse(403, 'insufficientPermissions')

    const params = new URL(url).searchParams
    const other = url.includes('otherContacts')
    if (other && params.get('readMask') === null) return refuse(400, 'badRequest')
    if (!other && params.get('personFields') === null) return refuse(400, 'badRequest')

    const body = other ? { otherContacts } : { connections }
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  })
  const api = new GoogleApi({
    accessToken: async () => 'at-1',
    fetch: fetchImpl as unknown as typeof globalThis.fetch,
  })
  return { api, seen }
}

const person = (name: string, email: string): RawPerson => ({
  names: [{ displayName: name }],
  emailAddresses: [{ value: email }],
})

describe('listContacts', () => {
  it('reports a failed source without discarding the other source and can recover on retry', async () => {
    let connectionsFail = true
    const api = new GoogleApi({
      accessToken: async () => 'token',
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/connections') && connectionsFail)
          return new Response('{}', { status: 503 })
        if (url.pathname.endsWith('/connections'))
          return new Response(
            JSON.stringify({
              connections: [{ emailAddresses: [{ value: 'friend@example.com' }] }],
            }),
          )
        return new Response(JSON.stringify({ otherContacts: [] }))
      },
    })
    const first = await readContacts(api)
    expect(first.failed).toBe(true)
    connectionsFail = false
    const retry = await readContacts(api)
    expect(retry).toMatchObject({ failed: false, people: [{ email: 'friend@example.com' }] })
  })
  it('reads saved contacts AND the auto-collected ones', async () => {
    const { api, seen } = people(
      [person('Jane Doe', 'jane@syv.ai')],
      [person('Lars', 'lars@syv.ai')],
    )

    const contacts = await listContacts(api)

    expect(contacts).toEqual([
      { name: 'Jane Doe', email: 'jane@syv.ai' },
      { name: 'Lars', email: 'lars@syv.ai' },
    ])
    expect(seen.some((u) => u.includes('/people/me/connections'))).toBe(true)
    expect(seen.some((u) => u.includes('/otherContacts'))).toBe(true)
  })

  it('asks for names and addresses, which are the only fields it uses', async () => {
    const { api, seen } = people([])

    await listContacts(api)

    const connections = seen.find((u) => u.includes('/connections'))!
    expect(new URL(connections).searchParams.get('personFields')).toBe('names,emailAddresses')
  })

  it('asks otherContacts with readMask, which is what that collection takes', async () => {
    const { api, seen } = people([], [person('Lars', 'lars@syv.ai')])

    const contacts = await listContacts(api)

    const other = new URL(seen.find((u) => u.includes('/otherContacts'))!)
    expect(other.searchParams.get('readMask')).toBe('names,emailAddresses')
    expect(other.searchParams.get('personFields')).toBeNull()
    expect(contacts).toEqual([{ name: 'Lars', email: 'lars@syv.ai' }])
  })

  it('pages a bounded number of times — a dropdown is not a sync', async () => {
    const { api, seen } = people([person('Jane', 'jane@syv.ai')])

    await listContacts(api)

    expect(seen).toHaveLength(2)
  })

  it('drops a contact with no address — there is nothing to complete to', async () => {
    const { api } = people([
      { names: [{ displayName: 'No Email' }] },
      person('Jane', 'jane@syv.ai'),
    ])

    expect(await listContacts(api)).toEqual([{ name: 'Jane', email: 'jane@syv.ai' }])
  })

  it('falls back to the address when a contact has no name', async () => {
    const { api } = people([{ emailAddresses: [{ value: 'anon@syv.ai' }] }])

    expect(await listContacts(api)).toEqual([{ name: 'anon@syv.ai', email: 'anon@syv.ai' }])
  })

  it('collapses duplicates on the lowercased address', async () => {
    const { api } = people([person('Jane Doe', 'Jane@Syv.ai')], [person('jane', 'jane@syv.ai')])

    const contacts = await listContacts(api)

    expect(contacts).toHaveLength(1)
    expect(contacts[0]).toEqual({ name: 'Jane Doe', email: 'jane@syv.ai' })
  })

  it('answers with nothing when Google refuses, rather than throwing', async () => {
    const { api } = people([], [], { fail: true })

    await expect(listContacts(api)).resolves.toEqual([])
  })
})
