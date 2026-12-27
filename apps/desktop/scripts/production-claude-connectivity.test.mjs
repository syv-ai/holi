import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startClaudeEndpoint, startClaudeLoginProxy } from './production-claude-connectivity.mjs'

const token = 'unit-test-secret'

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'holi-claude-connectivity-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

async function connect(port, authority) {
  const socket = createConnection({ host: '127.0.0.1', port })
  await once(socket, 'connect')
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
  return socket
}

async function response(socket) {
  let data = ''
  for await (const chunk of socket) {
    data += chunk.toString()
    if (data.includes('\r\n\r\n')) return data.split('\r\n', 1)[0]
  }
  return data
}

test('login proxy rejects destinations other than the exact Claude endpoint', async (t) => {
  const root = await directory(t)
  const endpoint = await startClaudeEndpoint({ path: join(root, 'endpoint.sock'), token })
  const proxy = await startClaudeLoginProxy({
    path: join(root, 'endpoint.sock'),
    token,
    authorize: async () => true,
  })
  t.after(async () => {
    await proxy.close()
    await endpoint.close()
  })

  for (const authority of [
    'example.com:443',
    'platform.claude.com:80',
    'platform.claude.com.example.com:443',
  ]) {
    const client = await connect(proxy.port, authority)
    assert.match(await response(client), /^HTTP\/1\.1 400/)
    client.destroy()
  }
})

test('login proxy denies an unauthorized client without opening the endpoint', async (t) => {
  const root = await directory(t)
  const endpoint = await startClaudeEndpoint({ path: join(root, 'endpoint.sock'), token })
  const proxy = await startClaudeLoginProxy({
    path: join(root, 'endpoint.sock'),
    token,
    authorize: async () => false,
  })
  t.after(async () => {
    await proxy.close()
    await endpoint.close()
  })

  for (const authority of ['api.anthropic.com:443', 'platform.claude.com:443']) {
    const client = await connect(proxy.port, authority)
    assert.match(await response(client), /^HTTP\/1\.1 403/)
    client.destroy()
  }
})

test('endpoint rejects missing internal authentication', async (t) => {
  const root = await directory(t)
  const endpointPath = join(root, 'endpoint.sock')
  const endpoint = await startClaudeEndpoint({ path: endpointPath, token })
  t.after(() => endpoint.close())

  for (const authority of ['api.anthropic.com:443', 'platform.claude.com:443']) {
    const socket = createConnection(endpointPath)
    await once(socket, 'connect')
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    assert.match(await response(socket), /^HTTP\/1\.1 403/)
    socket.destroy()
  }
})

test('close waits for and destroys pending authorization handshakes', async (t) => {
  const root = await directory(t)
  const endpoint = await startClaudeEndpoint({ path: join(root, 'endpoint.sock'), token })
  let started
  const authorizationStarted = new Promise((resolve) => {
    started = resolve
  })
  const proxy = await startClaudeLoginProxy({
    path: join(root, 'endpoint.sock'),
    token,
    authorize: async () => {
      started()
      return new Promise(() => {})
    },
  })
  const client = await connect(proxy.port, 'api.anthropic.com:443')
  await authorizationStarted
  await Promise.all([proxy.close(), endpoint.close()])
  if (!client.destroyed) await once(client, 'close')
  assert.equal(client.destroyed, true)
})
