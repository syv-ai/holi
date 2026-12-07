import { it } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { get, Agent } from 'node:https'
import { connect as connectTcp } from 'node:net'
import { createManagedGitFixture } from '../scripts/managed-git-fixture.mjs'

// Fixture infrastructure coverage only. This is not iOS integration acceptance.
it('keeps peer history independent and takes the actual authenticated listener offline', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-managed-fixture-'))
  let fixture
  try {
    fixture = await createManagedGitFixture(parent)
    const history = await fixture.integrationHistory()
    const receiver = join(parent, 'receiver')
    await fixture.git(parent, 'clone', '--branch', history.branch, fixture.bare, receiver)
    assert.equal(await fixture.git(receiver, 'rev-parse', 'HEAD'), history.base)
    await fixture.git(
      fixture.seed,
      'push',
      fixture.bare,
      `${history.tip}:refs/heads/${history.branch}`,
    )
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${history.branch}`),
      history.tip,
    )
    assert.equal(await fixture.git(receiver, 'rev-parse', 'HEAD'), history.base)
    assert.equal(
      await readFile(join(receiver, 'flip-dir/deep/old.md'), 'utf8'),
      'nested old bytes\n',
    )
    assert.deepEqual(
      await fixture.gitBytes(fixture.bare, 'show', `${history.tip}:assets/binary.bin`),
      Buffer.from([255, 0, 19, 128, 10]),
    )

    const ca = await readFile(fixture.cert)
    const advertise = (authenticated = true) =>
      new Promise((resolve, reject) => {
        const request = get(
          `${fixture.endpoint}/info/refs?service=git-upload-pack`,
          {
            ca,
            agent: false,
            ...(authenticated ? { auth: `${fixture.username}:${fixture.password}` } : {}),
          },
          (response) => {
            response.resume()
            response.once('end', () => resolve(response.statusCode))
            response.once('error', reject)
          },
        )
        request.setTimeout(2000, () => request.destroy(new Error('Fixture HTTP deadline')))
        request.once('error', reject)
      })
    assert.equal(await advertise(false), 401)
    assert.equal(await advertise(), 200)
    await fixture.offline()
    await assert.rejects(advertise(), { code: 'ECONNREFUSED' })
    await fixture.online()
    assert.equal(await advertise(), 200)
    assert.equal(await advertise(false), 401)
    assert.equal(fixture.collectorConnections, 0)
    assert.equal(fixture.backendFailures, 0)
  } finally {
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)

it('takes the listener offline without destroying collector connections', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-managed-fixture-offline-'))
  let fixture, peer, agent, offlinePromise
  try {
    fixture = await createManagedGitFixture(parent)
    const ca = await readFile(fixture.cert)
    agent = new Agent({ keepAlive: true, maxSockets: 1, ca })
    const request = (url, options = {}) =>
      new Promise((resolve, reject) => {
        const req = get(url, { ca, ...options }, (response) => {
          response.resume()
          response.once('end', () => resolve(response))
          response.once('error', reject)
        })
        req.setTimeout(2000, () => req.destroy(new Error('Fixture HTTP deadline')))
        req.once('error', reject)
      })

    const redirect = await request(`${fixture.origin}/fixture/redirect.git/info/refs`, {
      auth: `${fixture.username}:${fixture.password}`,
    })
    assert.equal(redirect.statusCode, 302)
    const collectorUrl = redirect.headers.location
    assert.equal((await request(collectorUrl, { agent })).statusCode, 500)
    assert.equal(fixture.collectorConnections, 1)

    peer = connectTcp(Number(new URL(fixture.origin).port), '127.0.0.1')
    await new Promise((resolve, reject) => {
      peer.once('connect', resolve)
      peer.once('error', reject)
    })
    assert.equal(
      (
        await request(`${fixture.endpoint}/info/refs?service=git-upload-pack`, {
          auth: `${fixture.username}:${fixture.password}`,
        })
      ).statusCode,
      200,
    )

    offlinePromise = fixture.offline()
    let observationTimer
    const completed = await Promise.race([
      offlinePromise.then(() => true),
      new Promise((resolve) => {
        observationTimer = setTimeout(() => resolve(false), 1000)
      }),
    ])
    clearTimeout(observationTimer)
    assert.equal(completed, true, 'offline waited for an unfinished TLS peer')
    await assert.rejects(
      request(`${fixture.endpoint}/info/refs?service=git-upload-pack`),
      (error) => ['ECONNREFUSED', 'ECONNRESET'].includes(error.code),
    )

    assert.equal((await request(collectorUrl, { agent })).statusCode, 500)
    assert.equal(fixture.collectorConnections, 1)

    await fixture.online()
    assert.equal(
      (
        await request(`${fixture.endpoint}/info/refs?service=git-upload-pack`, {
          auth: `${fixture.username}:${fixture.password}`,
        })
      ).statusCode,
      200,
    )
    assert.equal(fixture.backendFailures, 0)
  } finally {
    peer?.destroy()
    if (offlinePromise) await offlinePromise.catch(() => {})
    agent?.destroy()
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)

it('authors divergent retained conflict objects with an ours-based receiver and independent peer', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-retained-fixture-'))
  let fixture
  try {
    fixture = await createManagedGitFixture(parent)
    const history = await fixture.retainedHistory()
    const receiver = join(parent, 'retained-receiver')
    await fixture.git(parent, 'clone', '--branch', history.branch, fixture.bare, receiver)
    assert.equal(
      await fixture.git(receiver, 'merge-base', history.ours, history.incoming),
      history.base,
    )
    assert.equal(await fixture.git(receiver, 'rev-parse', 'HEAD'), history.ours)
    assert.equal(await fixture.git(receiver, 'status', '--porcelain'), '')
    assert.equal(await readFile(join(receiver, 'note.md'), 'utf8'), 'ours text\n')
    assert.deepEqual(await readFile(join(receiver, 'conflict.bin')), Buffer.from([0, 3, 2, 255]))
    assert.equal(await readFile(join(receiver, 'shape-file'), 'utf8'), 'ours file replacement\n')
    assert.equal(
      await readFile(join(receiver, 'shape-dir/base.md'), 'utf8'),
      'ours directory edit\n',
    )
    await assert.rejects(readFile(join(receiver, 'absent.md')), { code: 'ENOENT' })
    await fixture.git(
      fixture.bare,
      'update-ref',
      `refs/heads/${history.branch}`,
      history.incoming,
      history.ours,
    )
    assert.equal(await fixture.git(receiver, 'rev-parse', 'HEAD'), history.ours)
    assert.equal(
      await fixture.git(fixture.bare, 'show', `${history.incoming}:clean.md`),
      'incoming clean',
    )
    for (const { blob, path, mode, stage } of history.stages) {
      const commit = [history.base, history.ours, history.incoming][stage - 1]
      assert.equal(await fixture.git(fixture.bare, 'rev-parse', `${commit}:${path}`), blob)
      assert.match(
        await fixture.git(fixture.bare, 'ls-tree', commit, '--', path),
        new RegExp(`^${mode} blob ${blob}\\t`),
      )
    }
    await fixture.git(
      receiver,
      'read-tree',
      '-i',
      '-m',
      history.base,
      history.ours,
      history.incoming,
    )
    assert.deepEqual(
      (await fixture.gitBytes(receiver, 'ls-files', '--stage', '-z'))
        .toString()
        .split('\0')
        .filter(Boolean)
        .sort(),
      history.index,
    )
  } finally {
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)
