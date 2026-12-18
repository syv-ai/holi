import assert from 'node:assert/strict'

export async function resolveReleasedTarget({ args, eventName, repository }, github) {
  if (args.length === 0) return null
  assert(
    args.length === 4 && args[0] === '--released-tag' && args[2] === '--source-sha',
    'released-tag and source-sha must be specified together; no other overrides are supported',
  )
  const [, tag, , sourceSha] = args
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-dev\.(0|[1-9]\d*)$/.exec(tag)
  assert(
    match && match.slice(1).every((part) => Number.isSafeInteger(Number(part))),
    'invalid released tag',
  )
  assert(/^[a-fA-F0-9]{40}$/.test(sourceSha), 'invalid source SHA')
  assert(
    eventName === 'workflow_dispatch' && repository === 'syv-ai/holi',
    'public release targets require workflow_dispatch in syv-ai/holi',
  )
  const expectedSha = sourceSha.toLowerCase()
  const prefix = 'repos/syv-ai/holi'
  const release = await github(`${prefix}/releases/tags/${tag}`)
  assert(
    release.tag_name === tag &&
      release.draft === false &&
      release.published_at &&
      Number.isSafeInteger(release.id),
    'target release is not published',
  )
  let object = (await github(`${prefix}/git/ref/tags/${tag}`)).object
  for (let depth = 0; object?.type === 'tag' && depth < 8; depth++) {
    assert(/^[a-f0-9]{40}$/.test(object.sha), 'invalid annotated tag SHA')
    object = (await github(`${prefix}/git/tags/${object.sha}`)).object
  }
  assert(
    object?.type === 'commit' && object.sha === expectedSha,
    'released tag does not resolve to the expected source SHA',
  )
  const version = tag.slice(1)
  const bundleVersion = match[4]
  const zipName = `Holi-${version}-mac-arm64.zip`
  const assets = [zipName, 'dev-mac.yml'].map((name) => {
    const matches = release.assets.filter((asset) => asset.name === name)
    assert(matches.length === 1, 'target release asset unavailable or ambiguous')
    const asset = matches[0]
    assert(
      Number.isSafeInteger(asset.id) &&
        asset.size > 0 &&
        asset.state === 'uploaded' &&
        asset.browser_download_url ===
          `https://github.com/syv-ai/holi/releases/download/${tag}/${name}`,
      'unexpected public release asset identity',
    )
    return {
      id: asset.id,
      name: asset.name,
      size: asset.size,
      digest: asset.digest ?? null,
      updatedAt: asset.updated_at,
      url: asset.browser_download_url,
    }
  })
  const runs = await github(
    `${prefix}/actions/workflows/release.yml/runs?head_sha=${expectedSha}&per_page=100`,
  )
  const matches = runs.workflow_runs.filter(
    (run) =>
      String(run.run_number) === bundleVersion &&
      run.head_sha === expectedSha &&
      run.head_branch === 'main' &&
      run.path === '.github/workflows/release.yml' &&
      run.repository?.full_name === 'syv-ai/holi' &&
      ['push', 'workflow_dispatch'].includes(run.event),
  )
  assert(matches.length === 1, 'release workflow identity unavailable or ambiguous')
  const run = matches[0]
  assert(
    Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_attempt),
    'invalid release workflow identity',
  )
  return {
    tag,
    sourceSha: expectedSha,
    version,
    bundleVersion,
    zipName,
    provenance: {
      kind: 'published-github-release',
      repository: 'syv-ai/holi',
      tag,
      sourceSha: expectedSha,
      releaseId: release.id,
      releaseUrl: release.html_url,
      publishedAt: release.published_at,
      assets,
      workflowRun: {
        id: run.id,
        run_number: run.run_number,
        run_attempt: run.run_attempt,
        head_sha: run.head_sha,
        path: run.path,
        url: run.html_url,
      },
    },
  }
}
