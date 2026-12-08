import assert from 'node:assert/strict'
import { readFile, readdir, stat, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function runAcquisitionCancellationIOSScenarios({
  fixture,
  coordinatorTarget,
  coordinatorRequest,
  coordinatorEndpoints,
  previous,
  documents,
  runId,
  signal,
}) {
  const scenarios = []
  const baselineBinding = await readFile(join(previous.root, '.git/holi-managed.json'))
  const trackedPath = (await stat(join(previous.root, 'main.md'))).isFile()
    ? 'main.md'
    : 'selected.md'
  const baselineTracked = await readFile(join(previous.root, trackedPath))
  const selection = { remote: previous.remote, branch: previous.branch }
  const assertPrevious = async () => {
    const restored = await coordinatorRequest('cancel-restore-previous', 'restore', previous, {
      offlineCredential: true,
    })
    assert.equal(restored.ok, true, JSON.stringify(restored))
    assert.deepEqual(restored.selection, selection)
    assert.deepEqual(await readFile(join(previous.root, '.git/holi-managed.json')), baselineBinding)
    assert.deepEqual(await readFile(join(previous.root, trackedPath)), baselineTracked)
  }
  const register = async (name) => {
    const target = coordinatorTarget(`cancel-${runId.slice(0, 10)}-${name}`)
    const endpoint = await fixture.addRemote(target.remote)
    coordinatorEndpoints.set(target.remote.toLowerCase(), endpoint)
    return { ...target, endpoint }
  }
  const reset = async () => {
    const opened = await coordinatorRequest('cancel-reset-previous', 'open', previous, {
      offlineCredential: true,
    })
    assert.equal(opened.ok, true, JSON.stringify(opened))
    await assertPrevious()
  }
  const marker = async (target, caseId, checkpoint, started, pendingSignal) => {
    const path = join(documents, `managed-cancel-${runId}-${caseId}.json`)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      pendingSignal?.throwIfAborted()
      const request = fixture.requests
        .slice(started)
        .find(
          (item) =>
            item.authenticated &&
            item.path.includes(`/${target.remote}.git/`) &&
            (checkpoint === 'stall-pack'
              ? item.path.endsWith('/git-upload-pack')
              : item.path.endsWith('/info/refs')),
        )
      if (request) {
        await writeFile(path, JSON.stringify({ nonce: `${runId}-${caseId}`, caseId }), {
          flag: 'wx',
          mode: 0o600,
        })
        return request
      }
      await sleep(50, undefined, { signal: pendingSignal })
    }
    throw new Error(`Authenticated ${checkpoint} request did not arrive for ${caseId}`)
  }
  const receipts = async (target) => {
    const names = (await readdir(join(target.root, '..'))).filter((name) =>
      name.startsWith('.holi-acquire-'),
    )
    const owned = []
    for (const name of names) {
      const path = join(target.root, '..', name, '.holi-acquisition.json')
      const bytes = await readFile(path)
      const value = JSON.parse(bytes.toString('utf8'))
      if (value.target === target.root) owned.push([name, bytes, value])
    }
    return owned
  }
  for (const mode of ['stall-advertisement', 'stall-pack']) {
    const target = await register(mode)
    fixture.setTransport(target.remote, mode)
    const caseId = `cancel-${mode}-${runId}`
    let observed
    const started = fixture.requests.length
    let markerPath
    let result
    try {
      result = await coordinatorRequest(caseId, 'acquire', target, {
        observePending: async ({ caseId: actualCaseId, signal: pendingSignal }) => {
          markerPath = join(documents, `managed-cancel-${runId}-${actualCaseId}.json`)
          observed = await marker(target, actualCaseId, mode, started, pendingSignal)
        },
      })
    } finally {
      if (markerPath) await rm(markerPath, { force: true })
    }
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.equal(result.cancelled, true, JSON.stringify(result))
    assert.ok(result.heartbeatTicks > 0)
    const deadline = Date.now() + 5000
    while (!observed.closed && Date.now() < deadline) await sleep(25, undefined, { signal })
    assert.equal(observed.closed, true, 'Cancelled authenticated request stayed connected')
    await assert.rejects(stat(target.root), { code: 'ENOENT' })
    const retained = await receipts(target)
    assert.ok(retained.length, 'Cancellation did not retain an owned acquisition receipt')
    const before = retained
    await assertPrevious()
    fixture.setTransport(target.remote, 'normal')
    const retry = await coordinatorRequest(`${caseId}-retry`, 'acquire', target)
    assert.equal(retry.ok, true, JSON.stringify(retry))
    for (const [name, bytes] of before)
      assert.deepEqual(
        await readFile(join(target.root, '..', name, '.holi-acquisition.json')),
        bytes,
      )
    scenarios.push({
      name: mode,
      cancelled: true,
      retry: true,
      heartbeatTicks: result.heartbeatTicks,
    })
    await reset()
  }
  const drop = await register('drop')
  fixture.setTransport(drop.remote, 'drop')
  const dropped = await coordinatorRequest(`cancel-drop-${runId}`, 'acquire', drop)
  assert.equal(dropped.ok, false, JSON.stringify(dropped))
  assert.notEqual(dropped.cancelled, true)
  await assertPrevious()
  fixture.setTransport(drop.remote, 'normal')
  assert.equal((await coordinatorRequest(`cancel-drop-retry-${runId}`, 'acquire', drop)).ok, true)
  scenarios.push({ name: 'drop', cancelled: false, retry: true })
  await reset()
  for (const phase of ['before-publication', 'before-rename', 'after-rename']) {
    const target = await register(phase)
    const result = await coordinatorRequest(`cancel-${phase}-${runId}`, 'acquire', target, {
      cancelAt: phase,
    })
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.equal(result.cancelled, true, JSON.stringify(result))
    await assertPrevious()
    if (phase === 'after-rename') {
      assert.equal(
        (
          await coordinatorRequest(`cancel-open-${phase}-${runId}`, 'open', target, {
            offlineCredential: true,
          })
        ).ok,
        true,
      )
    } else {
      await assert.rejects(stat(target.root), { code: 'ENOENT' })
      const [retained] = await receipts(target)
      assert.ok(retained)
      const stageId = JSON.parse(
        await readFile(join(retained[2].stage, '.git/holi-managed.json'), 'utf8'),
      ).nativeId
      const traffic = fixture.requests.length
      const retry = await coordinatorRequest(`cancel-retry-${phase}-${runId}`, 'acquire', target)
      assert.equal(retry.ok, true, JSON.stringify(retry))
      assert.equal(retry.identity.nativeId, stageId)
      assert.equal(fixture.requests.length, traffic)
    }
    scenarios.push({ name: phase, cancelled: true })
    await reset()
  }
  const activated = await register('after-selection-activation')
  const activation = await coordinatorRequest(
    `cancel-after-selection-${runId}`,
    'acquire',
    activated,
    {
      cancelAt: 'after-selection-activation',
    },
  )
  assert.equal(activation.ok, true, JSON.stringify(activation))
  assert.equal(activation.cancelRequested, true)
  assert.equal(activation.cancelled, false)
  scenarios.push({ name: 'after-selection-activation', cancelled: false, succeeded: true })
  await reset()
  for (const phase of ['before-rename', 'after-rename']) {
    const target = await register(`throw-${phase}`)
    const failed = await coordinatorRequest(
      `checkpoint-failure-${phase}-${runId}`,
      'acquire',
      target,
      { failPublicationAt: phase },
    )
    assert.equal(failed.ok, false, JSON.stringify(failed))
    assert.equal(failed.cancelled, false, JSON.stringify(failed))
    await assertPrevious()
    if (phase === 'before-rename') {
      await assert.rejects(stat(target.root), { code: 'ENOENT' })
      assert.ok((await receipts(target)).length)
      const retried = await coordinatorRequest(`checkpoint-retry-${phase}`, 'acquire', target)
      assert.equal(retried.ok, true, JSON.stringify(retried))
    } else {
      const reopened = await coordinatorRequest(`checkpoint-open-${phase}`, 'open', target, {
        offlineCredential: true,
      })
      assert.equal(reopened.ok, true, JSON.stringify(reopened))
    }
    scenarios.push({ name: `checkpoint-throws-${phase}`, cancelled: false, recovered: true })
    await reset()
  }
  return scenarios
}
