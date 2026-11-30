import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

export const CANDIDATE_REPOSITORY = 'syv-ai/holi'
export const CANDIDATE_BRANCH = 'fix/565-upgrade-connection-restoration'
export const CANDIDATE_PR = 729
export const CANDIDATE_TEAM = '2DD8ZKZ975'
export const BASELINE_VERSION = '0.8.1-dev.275'
const manifestKeys = [
  'format',
  'repository',
  'pullRequest',
  'branch',
  'sourceSha',
  'version',
  'bundleVersion',
  'teamIdentifier',
  'zipName',
  'sha256',
]

export function validateCandidateDispatch(input) {
  if (input.eventName !== 'workflow_dispatch' || input.mode !== 'connection-test') {
    throw new Error('candidate route requires an explicit connection-test dispatch')
  }
  if (input.repository !== CANDIDATE_REPOSITORY || input.pullRequest !== CANDIDATE_PR) {
    throw new Error('candidate route is restricted to Holi PR 729')
  }
  if (
    input.workflow !== `${CANDIDATE_REPOSITORY}/.github/workflows/release.yml` ||
    input.workflowRef !==
      `${CANDIDATE_REPOSITORY}/.github/workflows/release.yml@refs/heads/${CANDIDATE_BRANCH}` ||
    input.ref !== `refs/heads/${CANDIDATE_BRANCH}`
  )
    throw new Error('candidate route requires the release workflow on the exact PR branch')
  if (input.branch !== CANDIDATE_BRANCH || input.liveHeadRepository !== CANDIDATE_REPOSITORY) {
    throw new Error('unexpected candidate branch or PR head repository')
  }
  if (
    !/^[a-f0-9]{40}$/.test(input.reviewedSha ?? '') ||
    input.reviewedSha !== input.sourceSha ||
    input.reviewedSha !== input.workflowSha ||
    input.reviewedSha !== input.workflowDefinitionSha
  )
    throw new Error('reviewed SHA must equal the workflow and checked-out source SHA')
  if (input.liveHeadSha !== input.reviewedSha) throw new Error('PR 729 live head has changed')
  return input.reviewedSha
}

function numericVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-dev\.(0|[1-9]\d*)$/.exec(value ?? '')
  if (!match) throw new Error('candidate version must be a numeric dev prerelease')
  const parts = match.slice(1).map(Number)
  if (!parts.every(Number.isSafeInteger)) throw new Error('candidate version is out of range')
  return parts
}

export async function sha256File(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export function validateCandidateBundleMetadata(metadata, expected) {
  if (
    !metadata ||
    metadata.signatureVerified !== true ||
    metadata.teamIdentifier !== CANDIDATE_TEAM ||
    metadata.sourceSha !== expected.sourceSha ||
    metadata.version !== expected.version ||
    metadata.bundleVersion !== String(expected.bundleVersion)
  )
    throw new Error('signed candidate metadata does not match the reviewed candidate')
  return true
}

export async function validateCandidateArtifact(directory, expectedSha, inspectArchive) {
  const root = resolve(directory)
  const rootStat = await lstat(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('unsafe candidate directory')
  const names = (await readdir(root)).sort()
  if (
    names.length !== 3 ||
    !names.includes('candidate-manifest.json') ||
    !names.includes('dev-mac.yml')
  ) {
    throw new Error('unexpected artifact files')
  }
  const manifestPath = join(root, 'candidate-manifest.json')
  const manifestStat = await lstat(manifestPath)
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink())
    throw new Error('unsafe candidate manifest')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    Object.keys(manifest).sort().join(',') !== [...manifestKeys].sort().join(',')
  )
    throw new Error('candidate manifest has unexpected fields')
  if (
    manifest.format !== 1 ||
    manifest.repository !== CANDIDATE_REPOSITORY ||
    manifest.pullRequest !== CANDIDATE_PR ||
    manifest.branch !== CANDIDATE_BRANCH
  ) {
    throw new Error('candidate manifest is not for PR 729')
  }
  if (!/^[a-f0-9]{40}$/.test(expectedSha ?? '') || manifest.sourceSha !== expectedSha) {
    throw new Error('candidate source SHA does not match the reviewed SHA')
  }
  if (manifest.teamIdentifier !== CANDIDATE_TEAM)
    throw new Error('candidate signing team is not trusted')
  const [major, minor, patch, build] = numericVersion(manifest.version)
  const baseline = numericVersion(BASELINE_VERSION)
  const newer =
    [major, minor, patch].some(
      (part, index) =>
        part > baseline[index] &&
        [0, 1, 2]
          .slice(0, index)
          .every((before) => [major, minor, patch][before] === baseline[before]),
    ) ||
    ([major, minor, patch].every((part, index) => part === baseline[index]) && build > baseline[3])
  if (!newer || manifest.version === '0.8.1-dev.276')
    throw new Error('candidate is not a current-fix target')
  if (
    !Number.isSafeInteger(manifest.bundleVersion) ||
    manifest.bundleVersion <= 276 ||
    manifest.bundleVersion !== build
  ) {
    throw new Error('candidate bundle version must be a newer numeric build')
  }
  const expectedZip = `Holi-${manifest.version}-mac-arm64.zip`
  if (
    manifest.zipName !== expectedZip ||
    basename(manifest.zipName) !== manifest.zipName ||
    names.sort().join(',') !==
      ['candidate-manifest.json', 'dev-mac.yml', expectedZip].sort().join(',')
  )
    throw new Error('unexpected artifact files or unsafe ZIP name')
  if (!/^[a-f0-9]{64}$/.test(manifest.sha256 ?? ''))
    throw new Error('invalid candidate ZIP checksum')
  const zipPath = join(root, manifest.zipName)
  const zipStat = await lstat(zipPath)
  if (!zipStat.isFile() || zipStat.isSymbolicLink())
    throw new Error('candidate ZIP must be a regular file')
  if ((await sha256File(zipPath)) !== manifest.sha256)
    throw new Error('candidate ZIP checksum mismatch')
  if (typeof inspectArchive !== 'function')
    throw new Error('signed candidate archive inspection is required')
  const embedded = await inspectArchive(zipPath)
  try {
    validateCandidateBundleMetadata(embedded, manifest)
  } catch {
    throw new Error('signed candidate archive metadata does not match the manifest')
  }
  const feedPath = join(root, 'dev-mac.yml')
  const feedStat = await lstat(feedPath)
  if (!feedStat.isFile() || feedStat.isSymbolicLink())
    throw new Error('candidate feed metadata is missing or unsafe')
  const feed = await readFile(feedPath, 'utf8')
  const feedVersion = feed.match(/^version:\s*(\S+)\s*$/m)?.[1]
  const feedZip = feed.match(/^\s+- url:\s*(\S+)\s*$/m)?.[1]
  if (feedVersion !== manifest.version || feedZip !== manifest.zipName) {
    throw new Error('candidate feed does not describe the manifest target')
  }
  return { ...manifest, zipPath, feedPath, root }
}

export function candidateManifest({ sourceSha, version, bundleVersion, zipName, sha256 }) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha ?? '')) throw new Error('invalid candidate source SHA')
  numericVersion(version)
  return {
    format: 1,
    repository: CANDIDATE_REPOSITORY,
    pullRequest: CANDIDATE_PR,
    branch: CANDIDATE_BRANCH,
    sourceSha,
    version,
    bundleVersion,
    teamIdentifier: CANDIDATE_TEAM,
    zipName,
    sha256,
  }
}
