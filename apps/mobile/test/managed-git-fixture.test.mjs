import { it, vi } from 'vitest'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { get, request as httpsRequest, Agent } from 'node:https'
import { connect as connectTcp } from 'node:net'
import { createManagedGitFixture } from '../scripts/managed-git-fixture.mjs'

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
    const advertise = (authenticated = true, service = 'git-upload-pack') =>
      new Promise((resolve, reject) => {
        const request = get(
          `${fixture.endpoint}/info/refs?service=${service}`,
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
    assert.equal(fixture.requests.at(-1).service, 'git-upload-pack')
    assert.equal(await advertise(true, 'git-receive-pack'), 200)
    assert.equal(fixture.requests.at(-1).service, 'git-receive-pack')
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

it.each([false, true])(
  'uses the vault GitHub origin only during ordinary fixture requests (managed identity: %s)',
  async (managedIdentity) => {
    const parent = await mkdtemp(join(tmpdir(), 'holi-ordinary-origin-'))
    let fixture
    try {
      fixture = await createManagedGitFixture(parent)
      const root = join(parent, 'receiver')
      const target = { root, remote: 'fixture-owner/ordinary.vault' }
      await fixture.git(parent, 'clone', '--branch', 'review/mobile', fixture.bare, root)
      await fixture.git(root, 'remote', 'set-url', 'origin', fixture.endpoint)
      const config = join(root, '.git/config')
      const identityPath = join(root, '.git/holi-managed.json')
      const identity = {
        remote: target.remote,
        branch: 'review/mobile',
        nativeId: randomUUID(),
        endpoint: fixture.endpoint,
      }
      const identityBytes = Buffer.from(JSON.stringify(identity))
      if (managedIdentity) await writeFile(identityPath, identityBytes, { flag: 'wx', mode: 0o440 })
      const identityBefore = managedIdentity ? await stat(identityPath) : undefined
      const original = Buffer.concat([
        await readFile(config),
        Buffer.from('\n[core]\n\tfilemode = true\n\n'),
      ])
      await writeFile(config, original)
      await chmod(config, 0o440)
      const note = join(root, 'selected.md')
      await writeFile(note, 'staged bytes\n')
      await fixture.git(root, 'add', 'selected.md')
      await writeFile(note, 'newer working bytes\n')
      await chmod(note, 0o755)
      await writeFile(join(root, 'untracked.md'), 'untracked bytes\n')

      const worktree = async () => {
        const paths = (await fixture.gitBytes(root, 'ls-files', '-z', '--cached', '--others'))
          .toString()
          .split('\0')
          .filter(Boolean)
        return Promise.all(
          paths.map(async (path) => {
            const file = join(root, path)
            return { path, bytes: await readFile(file), mode: (await stat(file)).mode }
          }),
        )
      }
      const before = {
        head: await fixture.git(root, 'rev-parse', 'HEAD'),
        symbolicHead: await readFile(join(root, '.git/HEAD')),
        index: await readFile(join(root, '.git/index')),
        files: await worktree(),
      }
      const assertRestored = async () => {
        assert.deepEqual(await readFile(config), original)
        assert.equal((await stat(config)).mode & 0o7777, 0o440)
        if (managedIdentity) {
          assert.deepEqual(await readFile(identityPath), identityBytes)
          const restored = await stat(identityPath)
          assert.equal(restored.ino, identityBefore.ino)
          assert.equal(restored.mode, identityBefore.mode)
        } else await assert.rejects(readFile(identityPath), { code: 'ENOENT' })
        assert.equal(await fixture.git(root, 'remote', 'get-url', 'origin'), fixture.endpoint)
        assert.equal(await fixture.git(root, 'rev-parse', 'HEAD'), before.head)
        assert.deepEqual(await readFile(join(root, '.git/HEAD')), before.symbolicHead)
        assert.deepEqual(await readFile(join(root, '.git/index')), before.index)
        assert.deepEqual(await worktree(), before.files)
      }
      const canonicalOrigin = `https://github.com/${target.remote}.git`
      const readOrigin = async () => {
        if (managedIdentity)
          assert.deepEqual(JSON.parse(await readFile(identityPath, 'utf8')), {
            ...identity,
            endpoint: canonicalOrigin,
          })
        return fixture.git(root, 'remote', 'get-url', 'origin')
      }
      assert.equal(
        await fixture.withCanonicalOrigin(target, readOrigin, { managedIdentity }),
        canonicalOrigin,
      )
      await assertRestored()
      await fixture.withCanonicalOrigin(
        target,
        async (restore) => {
          assert.equal(await readOrigin(), canonicalOrigin)
          await restore()
          await assertRestored()
          await restore()
          await assertRestored()
        },
        { managedIdentity },
      )
      await assertRestored()
      const failure = new Error('ordinary request failed')
      await assert.rejects(
        fixture.withCanonicalOrigin(
          target,
          async () => {
            assert.equal(await readOrigin(), canonicalOrigin)
            throw failure
          },
          { managedIdentity },
        ),
        (error) => error === failure,
      )
      await assertRestored()
    } finally {
      try {
        await fixture?.close()
      } finally {
        await rm(parent, { recursive: true, force: true })
      }
    }
  },
  30000,
)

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

it('supports reusable authenticated transport faults and drains stalled requests', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-transport-fixture-'))
  let fixture
  const requests = new Set()
  try {
    fixture = await createManagedGitFixture(parent)
    const remote = 'fixture-owner/retry'
    const endpoint = await fixture.addRemote(remote)
    const ca = await readFile(fixture.cert)
    const getResponse = (path, method = 'GET') =>
      new Promise((resolve, reject) => {
        const request = httpsRequest(
          path,
          {
            ca,
            agent: false,
            auth: `${fixture.username}:${fixture.password}`,
            method,
            ...(method === 'POST'
              ? { headers: { 'content-type': 'application/x-git-upload-pack-request' } }
              : {}),
          },
          (response) => {
            response.once('data', () => resolve({ response, firstByte: true }))
            response.once('end', () => resolve({ response, firstByte: false }))
            response.once('error', reject)
          },
        )
        requests.add(request)
        request.once('close', () => requests.delete(request))
        request.once('error', reject)
        if (method === 'POST') request.end('0000')
        else request.end()
      })
    const awaitObserved = async (path) => {
      const deadline = Date.now() + 2000
      while (!fixture.requests.some((request) => request.path === path)) {
        if (Date.now() >= deadline) throw new Error('Authenticated request was not observed')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }

    fixture.setTransport(remote, 'stall-advertisement')
    const advertisement = getResponse(`${endpoint}/info/refs?service=git-upload-pack`)
    await awaitObserved(`/fixture-owner/retry.git/info/refs`)
    const silent = await Promise.race([
      advertisement.then(
        () => false,
        () => false,
      ),
      new Promise((resolve) => setTimeout(() => resolve(true), 100)),
    ])
    assert.equal(silent, true, 'advertisement must remain silent')
    for (const request of requests) request.destroy()
    await assert.rejects(advertisement)
    const stalled = fixture.requests.findLast((request) => request.path.endsWith('/info/refs'))
    const disconnectDeadline = Date.now() + 2000
    while (!stalled.closed && Date.now() < disconnectDeadline)
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(stalled.closed, true, 'fixture observes client disconnect')

    fixture.setTransport(remote, 'normal')
    const retry = await getResponse(`${endpoint}/info/refs?service=git-upload-pack`)
    assert.equal(retry.response.statusCode, 200)
    assert.equal(retry.firstByte, true)

    fixture.setTransport(remote, 'drop')
    await assert.rejects(getResponse(`${endpoint}/info/refs?service=git-upload-pack`), (error) =>
      ['ECONNRESET', 'ECONNREFUSED'].includes(error.code),
    )
    for (const [mode, service] of [
      ['stall-pack', 'git-upload-pack'],
      ['stall-push', 'git-receive-pack'],
    ]) {
      fixture.setTransport(remote, mode)
      const pack = getResponse(`${endpoint}/${service}`, 'POST')
      await awaitObserved(`/fixture-owner/retry.git/${service}`)
      const packSilent = await Promise.race([
        pack.then(
          () => false,
          () => false,
        ),
        new Promise((resolve) => setTimeout(() => resolve(true), 100)),
      ])
      assert.equal(packSilent, true, 'pack response must remain silent')
      for (const request of requests) request.destroy()
      await assert.rejects(pack)
      const observed = fixture.requests.findLast((request) => request.path.endsWith(`/${service}`))
      await vi.waitFor(() => assert.equal(observed.closed, true))
    }
    await fixture.close()
    fixture = undefined
  } finally {
    for (const request of requests) request.destroy()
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

it('prepares an independent Git tree for edited, selected and removed conflicts', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-retained-resolution-'))
  let fixture
  try {
    fixture = await createManagedGitFixture(parent)
    const history = await fixture.retainedHistory()
    const result = await fixture.retainedResolution(history, 'mixed')
    const root = join(parent, 'resolution-receiver')
    await fixture.git(parent, 'clone', '--branch', history.branch, fixture.bare, root)
    await result.apply(root)
    assert.equal(await fixture.git(root, 'rev-parse', 'HEAD'), history.ours)
    assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'edited resolution\n')
    assert.deepEqual(await readFile(join(root, 'conflict.bin')), Buffer.from([0, 4, 2, 255]))
    assert.equal(await readFile(join(root, 'added.md'), 'utf8'), 'ours addition\n')
    assert.equal(await readFile(join(root, 'shape-dir'), 'utf8'), 'theirs file replacement\n')
    assert.equal(
      await readFile(join(root, 'shape-file/base.md'), 'utf8'),
      'theirs directory edit\n',
    )
    assert.equal(await readFile(join(root, 'absent.md'), 'utf8'), 'theirs modified\n')
    await assert.rejects(readFile(join(root, 'deleted.md')), { code: 'ENOENT' })
    await fixture.git(root, 'add', '-A')
    assert.equal(await fixture.git(root, 'write-tree'), result.treeOID)
    assert.deepEqual(result.entries['note.md'], {
      oid: await fixture.git(root, 'rev-parse', ':note.md'),
      mode: 0o100644,
    })
    assert.equal(result.entries['run.sh'].mode, 0o100755)
    assert.equal(await fixture.git(root, 'diff', '--cached', '--name-only', '--', 'run.sh'), '')
  } finally {
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)

it('prepares rename choices and an empty tree without changing the branch tips', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-retained-renames-'))
  let fixture
  try {
    fixture = await createManagedGitFixture(parent)
    const history = await fixture.retainedRenameHistory()
    assert.equal(
      await fixture.git(fixture.bare, 'merge-base', history.ours, history.incoming),
      history.base,
    )
    assert.equal(
      await fixture.git(fixture.bare, 'diff', '-M', '--name-status', history.base, history.ours),
      'R100\toriginal-name.md\tours-name.md',
    )
    assert.equal(
      await fixture.git(
        fixture.bare,
        'diff',
        '-M',
        '--name-status',
        history.base,
        history.incoming,
      ),
      'R100\toriginal-name.md\ttheirs-name.md',
    )
    const renamed = await fixture.retainedResolution(history, 'rename')
    const empty = await fixture.retainedResolution(history, 'empty')
    assert.ok(renamed.entries['chosen-name.md'])
    assert.ok(!renamed.entries['ours-name.md'] && !renamed.entries['theirs-name.md'])
    assert.deepEqual(empty.entries, {})
    assert.equal(
      empty.treeOID,
      await fixture.git(fixture.seed, 'hash-object', '-t', 'tree', '/dev/null'),
    )
    assert.equal(
      await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${history.branch}`),
      history.ours,
    )
  } finally {
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)

it('closes both HTTPS listeners even when backend termination is denied', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-fixture-denied-drain-'))
  let fixture, pending, kill
  try {
    fixture = await createManagedGitFixture(parent)
    const ca = await readFile(fixture.cert)
    const collectorUrl = await new Promise((resolve, reject) => {
      const req = get(
        fixture.origin + '/fixture/redirect.git/info/refs',
        { ca, agent: false },
        (res) => {
          res.resume()
          res.once('end', () => resolve(res.headers.location))
        },
      )
      req.once('error', reject)
    })
    pending = httpsRequest(fixture.endpoint + '/git-upload-pack', {
      ca,
      agent: false,
      auth: fixture.username + ':' + fixture.password,
      method: 'POST',
      headers: {
        'content-type': 'application/x-git-upload-pack-request',
        'content-length': '100000',
      },
    })
    pending.on('error', () => {})
    pending.write('0000')
    const deadline = Date.now() + 3000
    while (!fixture.requests.some((r) => r.path.endsWith('/git-upload-pack') && r.authenticated)) {
      assert.ok(Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const original = process.kill.bind(process)
    kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid < 0 && signal === 'SIGTERM')
        throw Object.assign(new Error('termination denied'), { code: 'EACCES' })
      return original(pid, signal)
    })
    await assert.rejects(fixture.close(), { code: 'EACCES' })
    kill.mockRestore()
    for (const endpoint of [fixture.origin, collectorUrl]) {
      await assert.rejects(
        new Promise((resolve, reject) => {
          const peer = connectTcp(Number(new URL(endpoint).port), '127.0.0.1')
          peer.once('error', reject)
          peer.once('connect', () => {
            peer.destroy()
            resolve()
          })
        }),
        { code: 'ECONNREFUSED' },
      )
    }
  } finally {
    kill?.mockRestore()
    pending?.destroy()
    try {
      await fixture?.close()
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
}, 30000)

it('retains a push accepted by the backend while its result is withheld and the client cancels', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-accepted-push-'))
  let fixture
  let child
  let childClosed
  const signalClientGroup = (signal) => {
    if (!child?.pid) return
    try {
      process.kill(-child.pid, signal)
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  try {
    fixture = await createManagedGitFixture(parent)
    const remote = 'fixture-owner/accepted-push'
    const endpoint = await fixture.addRemote(remote)
    const root = join(parent, 'publisher')
    await fixture.git(parent, 'clone', '--branch', 'review/mobile', fixture.bare, root)
    await writeFile(join(root, 'local.md'), 'retained local commit')
    await fixture.git(root, 'add', 'local.md')
    await fixture.git(
      root,
      '-c',
      'user.name=Holi fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-m',
      'local commit',
    )
    const head = await fixture.git(root, 'rev-parse', 'HEAD')
    fixture.setTransport(remote, 'stall-push-result')
    const authorization = Buffer.from(`${fixture.username}:${fixture.password}`).toString('base64')
    child = spawn(
      'git',
      [
        '-C',
        root,
        '-c',
        `http.sslCAInfo=${fixture.cert}`,
        '-c',
        `http.extraHeader=Authorization: Basic ${authorization}`,
        'push',
        endpoint,
        'HEAD:refs/heads/review/mobile',
      ],
      { detached: true, env: fixture.env, stdio: 'ignore' },
    )
    childClosed = once(child, 'close')
    await vi.waitFor(
      async () => {
        assert.equal(await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'), head)
        assert.ok(
          fixture.requests.some(
            (request) =>
              request.path.endsWith('/git-receive-pack') &&
              request.authenticated &&
              request.backendCompleted,
          ),
        )
      },
      { timeout: 5000 },
    )
    assert.equal(child.exitCode, null, 'client must still await the withheld result')
    signalClientGroup('SIGTERM')
    await childClosed
    await vi.waitFor(() =>
      assert.equal(
        fixture.requests.findLast((request) => request.path.endsWith('/git-receive-pack')).closed,
        true,
      ),
    )
    assert.equal(await fixture.git(root, 'rev-parse', 'HEAD'), head)
    assert.equal(await fixture.git(fixture.bare, 'rev-parse', 'refs/heads/review/mobile'), head)
    fixture.setTransport(remote, 'normal')
    await fixture.git(
      root,
      '-c',
      `http.sslCAInfo=${fixture.cert}`,
      '-c',
      `http.extraHeader=Authorization: Basic ${authorization}`,
      'push',
      endpoint,
      'HEAD:refs/heads/review/mobile',
    )
    assert.equal(fixture.backendFailures, 0)
  } finally {
    try {
      signalClientGroup('SIGKILL')
      await childClosed?.catch(() => undefined)
      if (child?.pid)
        await vi.waitFor(() => assert.throws(() => process.kill(-child.pid, 0), { code: 'ESRCH' }))
    } finally {
      try {
        await fixture?.close()
      } finally {
        await rm(parent, { recursive: true, force: true })
      }
    }
  }
}, 30000)
