import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { createManagedGitFixture } from '../scripts/managed-git-fixture.mjs'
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

async function run(mode, endpoint, stalledTransport) {
  const checkout = join(root, `${mode}-${Date.now()}`)
  const cancellationMarker = `${checkout}.cancel`
  if (mode.startsWith('fetch-') || mode.startsWith('publish-')) {
    await mkdir(checkout)
    const env = {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    }
    const git = (...args) =>
      promisify(execFile)('git', ['-C', checkout, ...args], { env, timeout: 5000 })
    await git('init', '--initial-branch=main')
    await writeFile(join(checkout, 'note.md'), 'retained local bytes')
    await git('add', 'note.md')
    await git(
      '-c',
      'user.name=Holi fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-m',
      'fixture',
    )
    await git('remote', 'add', 'origin', endpoint)
    await git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
    await git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git('config', 'branch.main.remote', 'origin')
    await git('config', 'branch.main.merge', 'refs/heads/main')
  }
  const child = spawn(host, [mode, checkout, endpoint, cancellationMarker])
  const cancellation = stalledTransport?.then(() => writeFile(cancellationMarker, 'cancel'))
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
    await cancellation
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
      const outcome = await run('cancel', fixture.endpoint, accepted)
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
    const fixture = await createManagedGitFixture(root)
    try {
      const endpoint = await fixture.addRemote('owner/repo')
      const outcome = await run('latecancel', endpoint)
      assert.equal(Boolean(outcome.lateCancellationTriggered), true)
      assert.equal(Boolean(outcome.cancelled), false)
      assert.equal(Boolean(outcome.observed), false)
      assert.equal(Boolean(outcome.hasResult), false)
      assert.notEqual(outcome.errorCode, 0)
      assert.notEqual(outcome.errorDomain, '')
    } finally {
      await fixture.close()
    }
  },
)

for (const operation of ['fetch', 'publish']) {
  nativeTest(`${operation} drains silent native transport and completes once on main`, async () => {
    const fixture = await listener(() => {})
    try {
      const outcome = await run(`${operation}-cancel`, fixture.endpoint, fixture.accepted)
      const socket = await fixture.accepted
      assert.equal(outcome.cancelled, true)
      assert.equal(outcome.observed, true)
      assert.equal(outcome.mainCallback, true)
      assert.equal(outcome.callbacks, 1)
      assert.ok(outcome.ticks > 0)
      assert.equal(outcome.hasResult, false)
      if (!socket.destroyed) await new Promise((resolve) => socket.once('close', resolve))
    } finally {
      await fixture.close()
    }
  })
  nativeTest(`${operation} refuses pre-aborted work before transport`, async () => {
    const fixture = await listener(() => {})
    try {
      const outcome = await run(`${operation}-preabort`, fixture.endpoint)
      assert.equal(outcome.cancelled, true)
      assert.equal(outcome.mainCallback, true)
      assert.equal(outcome.callbacks, 1)
      assert.equal(fixture.connections, 0)
    } finally {
      await fixture.close()
    }
  })
  nativeTest(
    `${operation} revalidates the pinned native identity before opening transport`,
    async () => {
      const fixture = await listener(() => {})
      try {
        const outcome = await run(`${operation}-stale`, fixture.endpoint)
        assert.equal(outcome.cancelled, false)
        assert.equal(outcome.hasResult, false)
        assert.equal(outcome.callbacks, 1)
        assert.equal(outcome.mainCallback, true)
        assert.notEqual(outcome.errorCode, 0)
        assert.equal(fixture.connections, 0)
      } finally {
        await fixture.close()
      }
    },
  )
  nativeTest(
    `${operation} preserves a certificate error when cancellation arrives in teardown`,
    async () => {
      const fixture = await createManagedGitFixture(await mkdtemp(join(root, `${operation}-tls-`)))
      try {
        const endpoint = await fixture.addRemote('owner/repo')
        const outcome = await run(`${operation}-latecancel`, endpoint)
        assert.equal(outcome.lateCancellationTriggered, true)
        assert.equal(outcome.cancelled, false)
        assert.equal(outcome.observed, false)
        assert.equal(outcome.hasResult, false)
        assert.equal(outcome.callbacks, 1)
      } finally {
        await fixture.close()
      }
    },
  )
}
