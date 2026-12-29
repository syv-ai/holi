import https, { createServer, type Server } from 'node:https'
import { readFileSync } from 'node:fs'
import { AddressInfo } from 'node:net'
import { describe, expect, it, afterEach } from 'vitest'
import { discover } from '../main/discovery'
import type { Config } from '../shared/discovery'

const password = 'app-secret'
const username = 'ada'
const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const servers: Server[] = []

async function endpoint(handler: Parameters<typeof createServer>[1]) {
  const server = createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return `https://localhost:${port}`
}

afterEach(async () => {
  https.globalAgent.options.ca = undefined
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

describe('discover', () => {
  it('finds JMAP and DAV services independently using configured endpoint overrides', async () => {
    https.globalAgent.options.ca = cert
    const origin = await endpoint((request, response) => {
      if (request.url === '/jmap') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            accounts: {
              mail: { name: 'Ada mail', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
            },
          }),
        )
        return
      }
      if (request.method === 'PROPFIND' && request.url === '/dav/') {
        response.writeHead(207, { 'content-type': 'application/xml' })
        response.end(
          '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal><c:calendar-home-set><d:href>/calendars/</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        )
        return
      }
      response.writeHead(404).end()
    })
    const config: Config = {
      server: origin,
      username,
      endpoints: { mail: `${origin}/jmap`, calendar: `${origin}/dav/` },
    }
    const result = await discover(config, password, new AbortController().signal)
    expect(result.failures).toEqual({ contacts: 'missing' })
    expect(result.accounts.map(({ kind, endpoint: url }) => [kind, url])).toEqual([
      ['calendar', `${origin}/calendars/`],
      ['mail', `${origin}/jmap`],
    ])
    expect(result.failures.contacts).toBe('missing')
  })

  it('returns every mail-capable account and excludes calendar-only accounts', async () => {
    https.globalAgent.options.ca = cert
    const origin = await endpoint((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          accounts: {
            primary: { name: 'Primary', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
            shared: { name: 'Shared', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
            calendar: {
              name: 'Calendar',
              accountCapabilities: { 'urn:ietf:params:jmap:calendars': {} },
            },
          },
        }),
      )
    })
    const result = await discover(
      { username, endpoints: { mail: `${origin}/jmap` } },
      password,
      new AbortController().signal,
    )
    expect(result.accounts.map(({ identity, label }) => [identity, label])).toEqual([
      ['primary', 'Primary'],
      ['shared', 'Shared'],
    ])
    expect(result.failures).toEqual({})
  })

  it('resolves DAV homes from successful split propstats through the principal', async () => {
    https.globalAgent.options.ca = cert
    const origin = await endpoint((request, response) => {
      response.writeHead(207, { 'content-type': 'application/xml' })
      if (request.url === '/carddav') {
        response.end(
          '<d:multistatus xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:response><d:propstat><d:prop><a:addressbook-home-set><d:href>/wrong/</d:href></a:addressbook-home-set></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat><d:propstat><d:prop><d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        )
      } else {
        response.end(
          '<d:multistatus xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:response><d:propstat><d:prop><a:addressbook-home-set><d:href>/addressbooks/ada/</d:href></a:addressbook-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        )
      }
    })
    const result = await discover(
      { username, endpoints: { contacts: `${origin}/carddav` } },
      password,
      new AbortController().signal,
    )
    expect(result.accounts.map(({ endpoint: url, label }) => [url, label])).toEqual([
      [`${origin}/addressbooks/ada/`, 'CardDAV — ada'],
    ])
  })

  it('uses independently configured service hosts without probing the server host', async () => {
    https.globalAgent.options.ca = cert
    let serverHostHit = false
    const service = await endpoint((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          accounts: {
            mail: { name: 'Ada', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
          },
        }),
      )
    })
    const server = await endpoint((_request, response) => {
      serverHostHit = true
      response.writeHead(404).end()
    })
    const result = await discover(
      {
        server,
        username,
        endpoints: {
          mail: `${service}/jmap`,
          calendar: `${service}/absent`,
          contacts: `${service}/also-absent`,
        },
      },
      password,
      new AbortController().signal,
    )
    expect(result.accounts.map(({ kind }) => kind)).toEqual(['mail'])
    expect(serverHostHit).toBe(false)
  })

  it('keeps successful discovery when one independent service rejects credentials', async () => {
    https.globalAgent.options.ca = cert
    const origin = await endpoint((request, response) => {
      if (request.url === '/.well-known/jmap') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            accounts: {
              mail: { name: 'Ada', accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
            },
          }),
        )
      } else {
        response.writeHead(401).end()
      }
    })
    const result = await discover(
      { server: origin, username, endpoints: {} },
      password,
      new AbortController().signal,
    )
    expect(result.accounts.map(({ kind }) => kind)).toEqual(['mail'])
    expect(result.failures.calendar).toBe('credentials')
    expect(JSON.stringify(result)).not.toContain(password)
  })

  it('rejects cross-origin redirects without forwarding credentials', async () => {
    https.globalAgent.options.ca = cert
    let destinationHit = false
    const destination = await endpoint((_request, response) => {
      destinationHit = true
      response.writeHead(200).end('{}')
    })
    const origin = await endpoint((_request, response) => {
      response.writeHead(302, { location: `${destination}/jmap` }).end()
    })
    const result = await discover(
      { server: origin, username, endpoints: { mail: `${origin}/jmap` } },
      password,
      new AbortController().signal,
    )
    expect(result.failures.mail).toBe('unsafe-redirect')
    expect(destinationHit).toBe(false)
  })

  it('rejects invalid TLS certificates without exposing secrets', async () => {
    const origin = await endpoint((_request, response) => response.writeHead(200).end('{}'))
    const result = await discover(
      { server: origin, username, endpoints: { mail: `${origin}/jmap` } },
      password,
      new AbortController().signal,
    )
    expect(result.failures.mail).toBe('tls')
    expect(JSON.stringify(result)).not.toContain(password)
  })
})
