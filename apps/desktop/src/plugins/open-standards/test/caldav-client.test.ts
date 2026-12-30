import https, { createServer, type Server } from 'node:https'
import { readFileSync } from 'node:fs'
import { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createCaldavClient } from '../main/caldav-client'

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const servers: Server[] = []

async function endpoint(handler: Parameters<typeof createServer>[1]) {
  const server = createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as AddressInfo).port}/cal/`
}

afterEach(async () => {
  https.globalAgent.options.ca = undefined
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

describe('CalDAV client', () => {
  it('uses a depth-zero DAV sync report and treats invalid tokens as expired', async () => {
    https.globalAgent.options.ca = cert
    const bodies: string[] = []
    const home = await endpoint((req, res) => {
      if (req.method === 'PROPFIND') {
        res.writeHead(207, { 'content-type': 'application/xml' })
        res.end(
          '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:current-user-privilege-set><d:privilege><d:write/></d:privilege></d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        )
        return
      }
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        bodies.push(`${req.headers.depth}:${req.method}:${body}`)
        res
          .writeHead(403, { 'content-type': 'application/xml' })
          .end('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>')
      })
    })
    const client = createCaldavClient(home, 'ada', 'secret')
    const signal = new AbortController().signal
    await client.collections(signal)
    expect(await client.sync(home, 'old<&token', signal)).toBe('expired')
    expect(bodies).toEqual([
      '0:REPORT:<d:sync-collection xmlns:d="DAV:"><d:sync-token>old&lt;&amp;token</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>',
    ])
  })

  it('discovers a writable collection and reports stale conditional writes as conflicts', async () => {
    https.globalAgent.options.ca = cert
    const home = await endpoint((req, res) => {
      if (req.method === 'PROPFIND') {
        res.writeHead(207, { 'content-type': 'application/xml' })
        res.end(
          '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Home</d:displayname><d:current-user-privilege-set><d:privilege><d:write/></d:privilege></d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
        )
        return
      }
      res.writeHead(412).end()
    })
    const client = createCaldavClient(home, 'ada', 'secret')
    const signal = new AbortController().signal
    const calendars = await client.collections(signal)
    expect(calendars).toMatchObject([{ href: home, writable: true }])
    await expect(
      client.put(`${home}event.ics`, 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', 'old', signal),
    ).rejects.toMatchObject({ code: 'conflict' })
  })
})
