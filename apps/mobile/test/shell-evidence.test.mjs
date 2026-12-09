import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { publishShellEvidence } from '../scripts/shell-evidence.mjs'

const roots = []
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-shell-evidence-test-'))
  roots.push(root)
  const staging = join(root, 'private')
  const destination = join(root, 'public')
  await mkdir(staging)
  const terminal = {
    runId: 'run',
    primaryOutcome: 'completed',
    cleanupOutcome: 'completed',
    resources: [{ resource: 'owned-simulator', status: 'confirmed' }],
  }
  const json = (name, value) => writeFile(join(staging, name), JSON.stringify(value))
  await json('whole-run-cleanup.json', terminal)
  await json('phase-1-outcome.json', {
    phase: 'phase-1',
    status: 'passed',
    requestedTests: [{ test: 'testLaunch', passed: true }],
  })
  await mkdir(join(staging, 'phase-1-captures'))
  await writeFile(
    join(staging, 'phase-1-captures', 'screen.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  return {
    staging,
    destination,
    evidence: { runId: 'run', status: 'passed' },
    expectedTests: ['testLaunch'],
    terminal,
    json,
  }
}

describe('public shell evidence', () => {
  it('publishes native captures and checked outcomes without raw private artifacts', async () => {
    const f = await fixture()
    await mkdir(join(f.staging, 'phase-1.xcresult'))
    await writeFile(join(f.staging, 'phase-1.xcresult', 'private.log'), 'access_token=not-public')
    await f.json('internal.json', { internalPath: '/private/location' })
    await publishShellEvidence(f)
    const output = JSON.parse(await readFile(join(f.destination, 'evidence.json'), 'utf8'))
    expect(output.status).toBe('passed')
    expect(output.tokenFree).toBe(true)
    expect(output.phases[0].tests).toEqual([{ test: 'testLaunch', passed: true }])
    expect(await readdir(f.destination)).toEqual(['captures', 'evidence.json'])
  })

  it.each([
    'access_token=secret',
    'Bearer secret',
    'Basic c2VjcmV0',
    'device_code=secret',
    '-----BEGIN PRIVATE KEY-----',
    'random-fixture-value',
  ])('withholds secret-bearing artifact %s', async (value) => {
    const f = await fixture()
    await f.json('receipt.json', { value })
    await expect(
      publishShellEvidence({ ...f, secrets: ['random-fixture-value'] }),
    ).rejects.toThrow()
    await expect(readFile(join(f.destination, 'evidence.json'))).rejects.toThrow()
  })

  it('rejects symlinks and unexpected capture files without touching unrelated data', async () => {
    const f = await fixture()
    await symlink('/unrelated', join(f.staging, 'foreign'))
    await expect(publishShellEvidence(f)).rejects.toThrow()
    await rm(join(f.staging, 'foreign'))
    await writeFile(join(f.staging, 'phase-1-captures', 'console.log'), 'private')
    await expect(publishShellEvidence(f)).rejects.toThrow()
  })

  it.each(['failed', 'interrupted', 'timed-out'])(
    'never publishes success after %s work',
    async (primaryOutcome) => {
      const f = await fixture()
      await f.json('whole-run-cleanup.json', { ...f.terminal, primaryOutcome })
      await expect(publishShellEvidence(f)).rejects.toThrow()
      await publishShellEvidence({ ...f, evidence: { ...f.evidence, status: 'failed' } })
      expect(JSON.parse(await readFile(join(f.destination, 'evidence.json'), 'utf8')).status).toBe(
        'failed',
      )
    },
  )

  it('requires confirmed resource drainage and a complete native test inventory', async () => {
    const f = await fixture()
    await expect(
      publishShellEvidence({ ...f, expectedTests: ['testLaunch', 'testClone'] }),
    ).rejects.toThrow()
    await f.json('whole-run-cleanup.json', {
      ...f.terminal,
      cleanupOutcome: 'incomplete',
      resources: [{ resource: 'owned-simulator', status: 'unconfirmed' }],
    })
    await expect(publishShellEvidence(f)).rejects.toThrow()
    await rm(join(f.staging, 'whole-run-cleanup.json'))
    await expect(publishShellEvidence(f)).rejects.toThrow()
  })
})
