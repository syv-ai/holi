import assert from 'node:assert/strict'
import { readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function runTransportCancellationIOSScenarios({
  fixture,
  coordinatorTarget,
  coordinatorEndpoints,
  request,
  documents,
  runId,
  signal,
}) {
  const scenarios = []
  const restarts = []
  for (const [operation, mode] of [
    ['fetch', 'stall-advertisement'],
    ['fetch', 'stall-pack'],
    ['publish', 'stall-advertisement'],
    ['publish', 'stall-push'],
    ['publish', 'stall-push-result'],
  ]) {
    const name = `transport-${operation}-${mode}`
    const branch = `cancellation/${operation}-${mode}`
    await fixture.git(fixture.bare, 'update-ref', `refs/heads/${branch}`, fixture.selectedHead)
    const target = coordinatorTarget(name, branch)
    coordinatorEndpoints.set(target.remote, await fixture.addRemote(target.remote))
    const acquired = await request(`${name}-acquire`, 'acquire', target)
    assert.equal(acquired.ok, true, JSON.stringify(acquired))
    const identity = await readFile(join(target.root, '.git/holi-managed.json'))
    const localPath = join(target.root, 'cancel-local.md')
    await writeFile(localPath, 'local work survives transport cancellation\n')
    await fixture.git(target.root, 'add', 'cancel-local.md')
    await fixture.git(
      target.root,
      '-c',
      'user.name=Holi fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-m',
      'local cancellation checkpoint',
    )
    const localHead = await fixture.git(target.root, 'rev-parse', 'HEAD')
    if (operation === 'fetch') {
      const tree = await fixture.git(fixture.seed, 'rev-parse', `${fixture.selectedHead}^{tree}`)
      const incoming = await fixture.git(
        fixture.seed,
        'commit-tree',
        tree,
        '-p',
        fixture.selectedHead,
        '-m',
        name,
      )
      await fixture.git(fixture.seed, 'push', fixture.bare, `${incoming}:refs/heads/${branch}`)
    }
    fixture.setTransport(target.remote, mode)
    const started = fixture.requests.length
    let observed
    let markerPath
    let result
    try {
      result = await request(name, operation, target, {
        observePending: async ({ caseId, signal: pendingSignal }) => {
          markerPath = join(documents, `managed-cancel-${runId}-${caseId}.json`)
          const deadline = Date.now() + 10000
          const path =
            mode === 'stall-pack'
              ? '/git-upload-pack'
              : mode.startsWith('stall-push')
                ? '/git-receive-pack'
                : '/info/refs'
          while (Date.now() < deadline) {
            pendingSignal.throwIfAborted()
            observed = fixture.requests
              .slice(started)
              .find(
                (item) =>
                  item.authenticated &&
                  item.path === `/${target.remote}.git${path}` &&
                  (mode !== 'stall-push-result' || item.backendCompleted),
              )
            if (observed) break
            await sleep(25, undefined, { signal: pendingSignal })
          }
          assert.ok(observed, `No authenticated ${mode} transport`)
          if (mode === 'stall-push-result')
            assert.equal(
              await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${branch}`),
              localHead,
            )
          await writeFile(markerPath, JSON.stringify({ nonce: `${runId}-${caseId}`, caseId }), {
            flag: 'wx',
            mode: 0o600,
          })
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
    assert.equal(observed.closed, true, 'Cancelled transport did not drain')
    assert.deepEqual(await readFile(join(target.root, '.git/holi-managed.json')), identity)
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), localHead)
    assert.equal(await readFile(localPath, 'utf8'), 'local work survives transport cancellation\n')
    if (mode === 'stall-push-result')
      assert.equal(await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${branch}`), localHead)
    else if (operation === 'publish')
      assert.equal(
        await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${branch}`),
        fixture.selectedHead,
      )
    fixture.setTransport(target.remote, 'normal')
    const reopened = await request(`${name}-reopen`, 'reopen', target, { offlineCredential: true })
    assert.equal(reopened.ok, true, JSON.stringify(reopened))
    assert.equal(reopened.identity.nativeId, acquired.identity.nativeId)
    const retry = await request(`${name}-retry`, operation, target)
    assert.equal(retry.ok, true, JSON.stringify(retry))
    assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), localHead)
    if (operation === 'publish')
      assert.equal(await fixture.git(fixture.bare, 'rev-parse', `refs/heads/${branch}`), localHead)
    const evidence = {
      name,
      cancelled: true,
      retry: true,
      restarted: false,
      heartbeatTicks: result.heartbeatTicks,
      acceptedBeforeCancellation: mode === 'stall-push-result',
    }
    scenarios.push(evidence)
    if (mode === 'stall-pack' || mode === 'stall-push-result')
      restarts.push({
        target,
        localHead,
        nativeId: acquired.identity.nativeId,
        pid: retry.pid,
        evidence,
      })
  }
  return {
    scenarios,
    async afterDeath() {
      for (const { target, localHead, nativeId, pid, evidence } of restarts.splice(0)) {
        const reopened = await request(`${evidence.name}-restart`, 'reopen', target, {
          offlineCredential: true,
        })
        assert.equal(reopened.ok, true, JSON.stringify(reopened))
        assert.notEqual(reopened.pid, pid)
        assert.equal(reopened.identity.nativeId, nativeId)
        assert.equal(await fixture.git(target.root, 'rev-parse', 'HEAD'), localHead)
        assert.equal(
          await readFile(join(target.root, 'cancel-local.md'), 'utf8'),
          'local work survives transport cancellation\n',
        )
        evidence.restarted = true
      }
    },
  }
}
