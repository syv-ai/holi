import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  candidateManifest,
  validateCandidateArtifact,
  validateCandidateBundleMetadata,
  validateCandidateDispatch,
} from '../scripts/connection-upgrade-candidate.mjs'

const sha = 'a'.repeat(40)
const baseDispatch = {
  eventName: 'workflow_dispatch',
  mode: 'connection-test',
  workflow: 'syv-ai/holi/.github/workflows/release.yml',
  workflowRef:
    'syv-ai/holi/.github/workflows/release.yml@refs/heads/fix/565-upgrade-connection-restoration',
  ref: 'refs/heads/fix/565-upgrade-connection-restoration',
  repository: 'syv-ai/holi',
  pullRequest: 729,
  branch: 'fix/565-upgrade-connection-restoration',
  liveHeadRepository: 'syv-ai/holi',
  reviewedSha: sha,
  sourceSha: sha,
  workflowSha: sha,
  workflowDefinitionSha: sha,
  liveHeadSha: sha,
}

test('dispatch guard accepts only the reviewed live head for the exact workflow route', () => {
  assert.equal(validateCandidateDispatch(baseDispatch), sha)
  for (const invalid of [
    { ...baseDispatch, eventName: 'push' },
    { ...baseDispatch, mode: 'normal' },
    { ...baseDispatch, ref: 'refs/heads/main' },
    { ...baseDispatch, workflowRef: 'syv-ai/holi/.github/workflows/release.yml@refs/heads/main' },
    {
      ...baseDispatch,
      workflow: '.github/workflows/release.yml',
      workflowRef:
        '.github/workflows/release.yml@refs/heads/fix/565-upgrade-connection-restoration',
    },
    {
      ...baseDispatch,
      workflowRef:
        'attacker/holi/.github/workflows/release.yml@refs/heads/fix/565-upgrade-connection-restoration',
    },
    { ...baseDispatch, workflowSha: 'b'.repeat(40) },
    { ...baseDispatch, workflowDefinitionSha: 'b'.repeat(40) },
    { ...baseDispatch, branch: 'main' },
    { ...baseDispatch, liveHeadRepository: 'attacker/holi' },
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
    const inspectArchive = async () => ({
      signatureVerified: true,
      teamIdentifier: '2DD8ZKZ975',
      sourceSha: sha,
      version,
      bundleVersion: '900',
    })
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
    assert.throws(
      () =>
        candidateManifest({
          sourceSha: sha,
          version: '0.8.1-dev.0900',
          bundleVersion: 900,
          zipName,
          sha256: checksum,
        }),
      /numeric dev prerelease/,
    )
    assert.equal((await validateCandidateArtifact(root, sha, inspectArchive)).sourceSha, sha)
    await assert.rejects(validateCandidateArtifact(root, sha), /inspection is required/)
    await assert.rejects(
      validateCandidateArtifact(root, 'b'.repeat(40), inspectArchive),
      /source SHA/,
    )
    await assert.rejects(validateCandidateArtifact(root, undefined, inspectArchive), /source SHA/)
    const acceptedMetadata = {
      signatureVerified: true,
      teamIdentifier: '2DD8ZKZ975',
      sourceSha: sha,
      version,
      bundleVersion: '900',
    }
    assert.equal(
      validateCandidateBundleMetadata(acceptedMetadata, {
        sourceSha: sha,
        version,
        bundleVersion: 900,
      }),
      true,
    )
    assert.throws(
      () =>
        validateCandidateBundleMetadata(
          {
            ...acceptedMetadata,
            sourceSha: 'b'.repeat(40),
          },
          { sourceSha: sha, version, bundleVersion: 900 },
        ),
      /reviewed candidate/,
    )
    await assert.rejects(
      validateCandidateArtifact(root, sha, async () => ({
        ...(await inspectArchive()),
        sourceSha: 'b'.repeat(40),
      })),
      /metadata does not match/,
    )
    await assert.rejects(
      validateCandidateArtifact(root, sha, async () => ({
        ...(await inspectArchive()),
        version: '0.8.1-dev.276',
      })),
      /metadata does not match/,
    )

    await writeFile(join(root, zipName), 'modified archive')
    await assert.rejects(validateCandidateArtifact(root, sha, inspectArchive), /checksum mismatch/)
    await writeCandidate('0.8.1-dev.276')
    await assert.rejects(validateCandidateArtifact(root, sha, inspectArchive), /current-fix target/)
    await writeCandidate()
    await writeFile(join(root, 'extra.zip'), 'untrusted')
    await assert.rejects(
      validateCandidateArtifact(root, sha, inspectArchive),
      /unexpected artifact files/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
