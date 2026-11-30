import { it } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { get } from 'node:https'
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
