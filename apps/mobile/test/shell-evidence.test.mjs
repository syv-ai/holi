import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { publishShellEvidence } from '../scripts/shell-evidence.mjs'

const roots = []
const temporary = async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-shell-evidence-test-'))
  roots.push(root)
  return root
}
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

describe('public shell evidence', () => {
  it('publishes the projection and selected media only', async () => {
    const root = await temporary()
    const staging = join(root, 'private')
    const output = join(root, 'public')
    await mkdir(staging)
    await writeFile(join(staging, 'internal.json'), '{"status":"passed"}')
    await mkdir(join(staging, 'captures'))
    await writeFile(join(staging, 'captures', 'screen.png'), 'image')
    await publishShellEvidence({ staging, destination: output, evidence: { status: 'passed' } })
    expect(JSON.parse(await readFile(join(output, 'evidence.json'), 'utf8'))).toEqual({
      status: 'passed',
    })
    expect((await readFile(join(output, 'captures', '1-screen.png'))).toString()).toBe('image')
  })

  it('withholds publication when secrets or symlinks are present', async () => {
    const root = await temporary()
    const staging = join(root, 'private')
    const output = join(root, 'public')
    await mkdir(staging)
    await writeFile(join(staging, 'receipt.json'), '{"access_token":"secret-value"}')
    await expect(
      publishShellEvidence({ staging, destination: output, evidence: { status: 'passed' } }),
    ).rejects.toThrow()
    await rm(join(staging, 'receipt.json'))
    await symlink(join(root, 'absent'), join(staging, 'link'))
    await expect(
      publishShellEvidence({ staging, destination: output, evidence: { status: 'passed' } }),
    ).rejects.toThrow()
    await assert.rejects(readFile(join(output, 'evidence.json')))
  })
})
