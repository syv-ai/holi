import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { createJmapClient, jmapMethodResponses } from '../main/jmap-client'
import { JmapError } from '../main/jmap'

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const originalCa = https.globalAgent.options.ca
const servers: ReturnType<typeof https.createServer>[] = []

afterEach(async () => {
  https.globalAgent.options.ca = originalCa
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

async function serve(handler: Parameters<typeof https.createServer>[1]) {
  const server = https.createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as AddressInfo).port}`
}

it('sends bounded JMAP calls with account scope and refuses to redirect a POST', async () => {
  https.globalAgent.options.ca = cert
  const received: unknown[] = []
  let accountId = 'remote-account'
  let redirect = false
  const origin = await serve((request, response) => {
    received.push({ url: request.url, authorization: request.headers.authorization })
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      received.push(JSON.parse(Buffer.concat(chunks).toString()))
      if (redirect) return response.writeHead(307, { location: '/elsewhere' }).end()
      response.end(
        JSON.stringify({
          methodResponses: [['Email/query', { accountId, ids: ['m1'] }, 'holi-0']],
        }),
      )
    })
  })
  const client = createJmapClient({
    endpoint: `${origin}/jmap`,
    username: 'ada',
    password: 'secret',
    accountId: 'remote-account',
    maxObjectsInGet: 50,
    maxObjectsInSet: 20,
    consentedOrigins: [origin],
  })
  await expect(
    client.call('Email/query', { filter: {} }, new AbortController().signal),
  ).resolves.toEqual({ accountId, ids: ['m1'] })
  expect(received[1]).toMatchObject({
    methodCalls: [['Email/query', { filter: {}, accountId: 'remote-account' }, 'holi-0']],
  })
  accountId = 'other'
  await expect(client.call('Email/query', {}, new AbortController().signal)).rejects.toBeInstanceOf(
    JmapError,
  )
  redirect = true
  await expect(
    client.call('EmailSubmission/set', { create: {} }, new AbortController().signal),
  ).rejects.toBeInstanceOf(JmapError)
  expect(received).toHaveLength(6)
})

it('preserves implicit method responses for successful submission filing', async () => {
  https.globalAgent.options.ca = cert
  const origin = await serve((_request, response) => {
    response.end(
      JSON.stringify({
        methodResponses: [
          [
            'EmailSubmission/set',
            { accountId: 'a', created: { submission: { id: 's1' } } },
            'holi-0',
          ],
          ['Email/set', { accountId: 'a', updated: { m1: null } }, '#holi-0'],
        ],
      }),
    )
  })
  const client = createJmapClient({
    endpoint: `${origin}/jmap`,
    username: 'ada',
    password: 'secret',
    accountId: 'a',
    maxObjectsInGet: 5,
    maxObjectsInSet: 5,
    consentedOrigins: [origin],
  })
  const result = await client.call<{
    created: { submission: { id: string } }
    [jmapMethodResponses]?: unknown[]
  }>('EmailSubmission/set', { create: {} }, new AbortController().signal)
  expect(result.created.submission.id).toBe('s1')
  expect(result[jmapMethodResponses]).toEqual([
    ['EmailSubmission/set', { accountId: 'a', created: { submission: { id: 's1' } } }, 'holi-0'],
    ['Email/set', { accountId: 'a', updated: { m1: null } }, '#holi-0'],
  ])
})

it('preserves throttling and its retry delay', async () => {
  https.globalAgent.options.ca = cert
  const origin = await serve((_request, response) => {
    response.writeHead(429, { 'retry-after': '3' }).end()
  })
  const client = createJmapClient({
    endpoint: `${origin}/jmap`,
    username: 'ada',
    password: 'secret',
    accountId: 'a',
    maxObjectsInGet: 5,
    maxObjectsInSet: 5,
    consentedOrigins: [origin],
  })
  await expect(client.call('Email/query', {}, new AbortController().signal)).rejects.toMatchObject({
    code: 'rate-limited',
    retryAfterMs: 3000,
  })
})

it('preserves the server method error type', async () => {
  https.globalAgent.options.ca = cert
  const origin = await serve((_request, response) => {
    response.end(
      JSON.stringify({ methodResponses: [['error', { type: 'stateMismatch' }, 'holi-0']] }),
    )
  })
  const client = createJmapClient({
    endpoint: `${origin}/jmap`,
    username: 'ada',
    password: 'secret',
    accountId: 'a',
    maxObjectsInGet: 5,
    maxObjectsInSet: 5,
    consentedOrigins: [origin],
  })
  await expect(client.call('Email/set', {}, new AbortController().signal)).rejects.toMatchObject({
    type: 'stateMismatch',
  })
})
