import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveReleasedTarget } from '../scripts/connection-upgrade-release.mjs'

const sourceSha = 'a'.repeat(40)
const input = {
  args: ['--released-tag', 'v0.8.1-dev.900', '--source-sha', sourceSha],
  eventName: 'workflow_dispatch',
  repository: 'syv-ai/holi',
}
const prefix = 'repos/syv-ai/holi'
const release = {
  id: 12,
  tag_name: 'v0.8.1-dev.900',
  draft: false,
  published_at: '2026-01-01T00:00:00Z',
  html_url: 'https://github.com/syv-ai/holi/releases/tag/v0.8.1-dev.900',
  assets: ['Holi-0.8.1-dev.900-mac-arm64.zip', 'dev-mac.yml'].map((name, i) => ({
    id: 20 + i,
    name,
    state: 'uploaded',
    size: 100,
    updated_at: '2026-01-01T00:00:00Z',
    browser_download_url: `https://github.com/syv-ai/holi/releases/download/v0.8.1-dev.900/${name}`,
  })),
}
const run = {
  id: 30,
  run_number: 900,
  run_attempt: 2,
  head_sha: sourceSha,
  head_branch: 'main',
  path: '.github/workflows/release.yml',
  event: 'push',
  html_url: 'https://github.com/syv-ai/holi/actions/runs/30',
  repository: { full_name: 'syv-ai/holi' },
}
function github(overrides = {}) {
  const responses = {
    [`${prefix}/releases/tags/v0.8.1-dev.900`]: release,
    [`${prefix}/git/ref/tags/v0.8.1-dev.900`]: { object: { type: 'commit', sha: sourceSha } },
    [`${prefix}/actions/workflows/release.yml/runs?head_sha=${sourceSha}&per_page=100`]: {
      workflow_runs: [run],
    },
    ...overrides,
  }
  return async (endpoint) => {
    assert.ok(Object.hasOwn(responses, endpoint), `unexpected GitHub endpoint: ${endpoint}`)
    return structuredClone(responses[endpoint])
  }
}

test('resolves a published public release with exact commit, workflow run and asset identities', async () => {
  const target = await resolveReleasedTarget(input, github())
  assert.equal(target.tag, 'v0.8.1-dev.900')
  assert.equal(target.version, '0.8.1-dev.900')
  assert.equal(target.bundleVersion, '900')
  assert.equal(target.sourceSha, sourceSha)
  assert.equal(target.zipName, 'Holi-0.8.1-dev.900-mac-arm64.zip')
  assert.equal(target.provenance.releaseId, 12)
  assert.equal(target.provenance.workflowRun.id, 30)
  assert.equal(target.provenance.workflowRun.run_attempt, 2)
  assert.deepEqual(
    target.provenance.assets.map((asset) => asset.id),
    [20, 21],
  )
})

test('refuses malformed, half-specified and unauthorized release selection before GitHub access', async () => {
  const noGithub = async () => {
    throw new Error('invalid selection must not access GitHub')
  }
  assert.equal(await resolveReleasedTarget({ ...input, args: [] }, noGithub), null)
  for (const invalid of [
    { ...input, args: ['--released-tag', 'v0.8.1-dev.900'] },
    { ...input, args: ['--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', '', '--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', 'v0.8.1-dev.0900', '--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', 'v0.8.1', '--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', '../evil', '--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', 'v0.8.1-dev.900', '--source-sha', 'abc'] },
    { ...input, args: ['--released-tag', 'v0.8.1-dev.900\n', '--source-sha', sourceSha] },
    { ...input, args: ['--released-tag', 'v0.8.1-dev.900', '--source-sha', sourceSha + '\n'] },
    { ...input, eventName: 'pull_request' },
    { ...input, repository: 'attacker/holi' },
    { ...input, args: [...input.args, '--candidate-dir', 'candidate'] },
  ])
    await assert.rejects(resolveReleasedTarget(invalid, noGithub), assert.AssertionError)
})

test('refuses unpublished, wrong-source, missing-asset and unrelated-workflow targets', async () => {
  for (const overrides of [
    { [`${prefix}/releases/tags/v0.8.1-dev.900`]: { ...release, draft: true } },
    { [`${prefix}/releases/tags/v0.8.1-dev.900`]: { ...release, published_at: null } },
    { [`${prefix}/releases/tags/v0.8.1-dev.900`]: { ...release, assets: [] } },
    {
      [`${prefix}/releases/tags/v0.8.1-dev.900`]: {
        ...release,
        assets: release.assets.map((asset) => ({
          ...asset,
          browser_download_url: 'https://example.com/asset',
        })),
      },
    },
    {
      [`${prefix}/git/ref/tags/v0.8.1-dev.900`]: {
        object: { type: 'commit', sha: 'b'.repeat(40) },
      },
    },
    ...[
      [],
      [{ ...run, head_sha: 'b'.repeat(40) }],
      [{ ...run, path: '.github/workflows/other.yml' }],
      [{ ...run, run_number: 901 }],
      [{ ...run, repository: { full_name: 'attacker/holi' } }],
    ].map((workflow_runs) => ({
      [`${prefix}/actions/workflows/release.yml/runs?head_sha=${sourceSha}&per_page=100`]: {
        workflow_runs,
      },
    })),
  ])
    await assert.rejects(resolveReleasedTarget(input, github(overrides)), assert.AssertionError)
})

test('resolves annotated public tags to the expected commit rather than trusting target_commitish', async () => {
  const annotation = 'b'.repeat(40)
  const target = await resolveReleasedTarget(
    input,
    github({
      [`${prefix}/git/ref/tags/v0.8.1-dev.900`]: { object: { type: 'tag', sha: annotation } },
      [`${prefix}/git/tags/${annotation}`]: { object: { type: 'commit', sha: sourceSha } },
    }),
  )
  assert.equal(target.sourceSha, sourceSha)
})
