import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  candidateManifest,
  validateCandidateArtifact,
  validateCandidateDispatch,
} from '../scripts/connection-upgrade-candidate.mjs'

const sha = 'a'.repeat(40)
const baseDispatch = {
  eventName: 'workflow_dispatch',
  mode: 'connection-test',
  repository: 'syv-ai/holi',
  pullRequest: 729,
  branch: 'fix/565-upgrade-connection-restoration',
  reviewedSha: sha,
  sourceSha: sha,
  liveHeadSha: sha,
}

test('dispatch guard accepts only the reviewed live head for the exact route', () => {
  assert.equal(validateCandidateDispatch(baseDispatch), sha)
  for (const invalid of [
    { ...baseDispatch, mode: 'normal' },
    { ...baseDispatch, branch: 'main' },
    { ...baseDispatch, pullRequest: 728 },
    { ...baseDispatch, reviewedSha: 'b'.repeat(40) },
    { ...baseDispatch, liveHeadSha: 'b'.repeat(40) },
  ])
    assert.throws(() => validateCandidateDispatch(invalid))
})

test('artifact guard accepts the bound current-fix archive and rejects stale, altered, and unsafe artifacts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-candidate-'))
  try {
    const version = '0.8.1-dev.900'
    const zipName = `Holi-${version}-mac-arm64.zip`
    const bytes = Buffer.from('signed archive fixture')
    const checksum = createHash('sha256').update(bytes).digest('hex')
    const writeCandidate = async (targetVersion = version) => {
      await writeFile(join(root, zipName), bytes)
      await writeFile(
        join(root, 'dev-mac.yml'),
        `version: ${targetVersion}\nfiles:\n  - url: ${zipName}\n`,
      )
      await writeFile(
        join(root, 'candidate-manifest.json'),
        JSON.stringify(
          candidateManifest({
            sourceSha: sha,
            version: targetVersion,
            bundleVersion: Number(targetVersion.split('.').at(-1)),
            zipName,
            sha256: checksum,
          }),
        ),
      )
    }
    await writeCandidate()
    assert.equal((await validateCandidateArtifact(root, sha)).sourceSha, sha)
    await assert.rejects(validateCandidateArtifact(root, 'b'.repeat(40)), /source SHA/)
    await assert.rejects(validateCandidateArtifact(root, undefined), /source SHA/)

    await writeFile(join(root, zipName), 'modified archive')
    await assert.rejects(validateCandidateArtifact(root, sha), /checksum mismatch/)
    await writeCandidate('0.8.1-dev.276')
    await assert.rejects(validateCandidateArtifact(root, sha), /current-fix target/)
    await writeCandidate()
    await writeFile(join(root, 'extra.zip'), 'untrusted')
    await assert.rejects(validateCandidateArtifact(root, sha), /unexpected artifact files/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
