import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import tls from 'node:tls'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, test } from 'vitest'

const host = process.env.HOLI_NATIVE_ACQUISITION_HOST
const enabled = process.platform === 'darwin' && Boolean(host)
let root

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-native-acquisition-'))
})
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function run(mode, endpoint, delay = 300) {
  const child = spawn(host, [mode, join(root, `${mode}-${Date.now()}`), endpoint, String(delay)])
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk))
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk))
  const timer = setTimeout(() => child.kill('SIGKILL'), 25000)
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    assert.equal(code, 0, `${stdout}\n${stderr}`)
    return JSON.parse(stdout.trim().split('\n').at(-1))
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
}

async function listener(action) {
  const sockets = new Set()
  let received
  let connections = 0
  const accepted = new Promise((resolve) => (received = resolve))
  const server = net.createServer((socket) => {
    connections++
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.once('data', () => {
      received(socket)
      action(socket)
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const endpoint = `https://127.0.0.1:${server.address().port}/owner/repo.git`
  return {
    endpoint,
    accepted,
    sockets,
    get connections() {
      return connections
    },
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

const nativeTest = enabled ? test : test.skip

nativeTest(
  'cancels a stalled TLS acquisition physically and delivers completion on main',
  async () => {
    const fixture = await listener(() => {})
    try {
      const accepted = fixture.accepted
      const outcome = await run('cancel', fixture.endpoint)
      const socket = await accepted
      assert.equal(outcome.settled, true)
      assert.equal(outcome.cancelled, true)
      assert.equal(outcome.observed, true)
      assert.equal(outcome.mainCallback, true)
      assert.ok(outcome.ticks > 0)
      assert.equal(Boolean(outcome.hasResult), false)
      if (!socket.destroyed) await new Promise((resolve) => socket.once('close', resolve))
    } finally {
      await fixture.close()
    }
  },
)

nativeTest('pre-aborted acquisition makes no connection', async () => {
  const fixture = await listener(() => {})
  try {
    const outcome = await run('preabort', fixture.endpoint)
    assert.equal(outcome.cancelled, true)
    assert.equal(outcome.observed, false)
    assert.equal(Boolean(outcome.hasResult), false)
    assert.equal(fixture.connections, 0)
  } finally {
    await fixture.close()
  }
})

nativeTest('a dropped transport remains a transport error for a fresh token', async () => {
  const fixture = await listener((socket) => socket.destroy())
  try {
    const accepted = fixture.accepted
    const outcome = await run('error', fixture.endpoint)
    await accepted
    assert.equal(outcome.settled, true)
    assert.equal(outcome.cancelled, false)
    assert.equal(outcome.observed, false)
    assert.notEqual(outcome.errorDomain, '')
    assert.equal(Boolean(outcome.hasResult), false)
  } finally {
    await fixture.close()
  }
})

nativeTest(
  'a certificate failure remains a failure when cancellation arrives during TLS teardown',
  async () => {
    const key = join(root, 'untrusted.key')
    const cert = join(root, 'untrusted.pem')
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    )
    const sockets = new Set()
    const server = tls.createServer({ key: await readFile(key), cert: await readFile(cert) })
    server.on('connection', (socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    server.on('tlsClientError', () => {})
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const outcome = await run(
        'latecancel',
        `https://127.0.0.1:${server.address().port}/owner/repo.git`,
      )
      assert.equal(Boolean(outcome.lateCancellationTriggered), true)
      assert.equal(Boolean(outcome.cancelled), false)
      assert.equal(Boolean(outcome.observed), false)
      assert.equal(Boolean(outcome.hasResult), false)
      assert.notEqual(outcome.errorCode, 0)
      assert.notEqual(outcome.errorDomain, '')
    } finally {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve) => server.close(resolve))
    }
  },
)
