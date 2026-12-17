import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'

export async function runNoteDraftIntegrationIOSScenarios({
  fixture,
  git,
  gitBytes,
  bare,
  targetFor,
  request,
  passed,
  refused,
  artifacts,
  capture,
}) {
  const metadata = {
    message: 'Mobile note draft checkpoint',
    author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
  }
  const evidence = { prepared: [], scenarios: [], offlineRequests: 0 }
  const persist = () =>
    writeFile(join(artifacts, 'note-draft-integration-ios.json'), JSON.stringify(evidence, null, 2))
  const ordinaryRequest = (name, action, target, options) =>
    fixture.withCanonicalOrigin(target, () => request(name, action, target, options), {
      managedIdentity: true,
    })
  const prepare = async (name, target, body, retainedRemote) => {
    const source = await readFile(join(target.root, 'note.md'))
    const result = await ordinaryRequest(name, 'coordinator-prepare-draft', target, {
      path: 'note.md',
      draftBody: body,
      offlineCredential: true,
      ...(retainedRemote ? { retainedRemote } : {}),
    })
    passed(result)
    assert.equal(result.state.currentLFBody, body)
    assert.equal(result.state.dirty, true)
    assert.equal(result.state.durability, 'durable-draft')
    assert.equal(result.state.saving, false)
    assert.ok(result.state.error)
    assert.deepEqual(await readFile(join(target.root, 'note.md')), source)
    evidence.prepared.push(result)
    await persist()
    return result
  }
  const cold = (death, prepared, result) => {
    assert.notEqual(result.pid, death.pid)
    assert.notEqual(result.pid, prepared.pid)
    if (death.generation !== null) assert.equal(result.generation, death.generation + 1)
    assert.equal(result.ok, true, JSON.stringify(result))
  }
  const checkpoint = async (target, result, parent, body) => {
    const commit = result.checkpoint.commit
    assert.equal(commit.outcome, 'committed')
    assert.equal(commit.branch, target.branch)
    assert.equal(commit.parentOID, parent)
    assert.equal(result.checkpoint.pending, false)
    assert.equal(result.pending, false)
    assert.equal(
      await git(target.root, 'show', '-s', '--format=%s', commit.commitOID),
      metadata.message,
    )
    assert.equal(
      (await gitBytes(target.root, 'show', `${commit.commitOID}:note.md`)).toString(),
      body,
    )
    return commit.commitOID
  }
  const history = await fixture.divergentHistory('review/draft-divergent')
  const target = targetFor('draft-checkpoint-integration', history.branch)
  passed(await request('draft-integration-clone', 'acquire', target))
  await writeFile(join(target.root, 'note.md'), 'cold draft source\n')
  await git(target.root, 'add', 'note.md')
  await git(
    target.root,
    '-c',
    'user.name=Acceptance Author',
    '-c',
    'user.email=acceptance@example.invalid',
    'commit',
    '-m',
    'local draft base',
  )
  const localBase = await git(target.root, 'rev-parse', 'HEAD')
  await git(bare, 'update-ref', `refs/heads/${history.branch}`, history.peerTip)

  const conflictHistory = await fixture.retainedHistory(
    'review/draft-retained',
    'draft-retained-ours',
  )
  const conflictTarget = targetFor('draft-checkpoint-conflict', conflictHistory.branch)
  passed(await request('draft-conflict-clone', 'acquire', conflictTarget))
  await git(bare, 'update-ref', `refs/heads/${conflictHistory.branch}`, conflictHistory.incoming)

  const body = 'cold retained draft contribution\n'
  const conflictBody = 'retained conflict draft\n'
  const wrongIdentity = { ...target, remote: 'fixture/wrong-vault' }
  let cleanPrepared, conflictPrepared, wrongPrepared
  await fixture.offline()
  let traffic = fixture.requests.length
  try {
    cleanPrepared = await prepare('draft-clean-retain', target, body)
    conflictPrepared = await prepare('draft-conflict-retain', conflictTarget, conflictBody)
    wrongPrepared = await prepare(
      'draft-wrong-identity-retain',
      target,
      'must not publish\n',
      wrongIdentity.remote,
    )
    assert.equal(fixture.requests.length, traffic)
  } finally {
    await fixture.online()
  }

  let merge, stages, conflictCheckpoint
  const edited = 'edited after settling the retained conflict\n'
  const steps = [
    async (death) => {
      const trackingRef = `refs/remotes/origin/${target.branch}`
      const beforeTracking = await git(target.root, 'rev-parse', trackingRef)
      fixture.setTransport(target.remote, 'drop')
      const failedTraffic = fixture.requests.length
      const failed = await request(
        'draft-fetch-transport-failure',
        'coordinator-fetch-and-integrate',
        target,
        { metadata },
      )
      fixture.setTransport(target.remote, 'normal')
      refused(failed)
      assert.equal(failed.refusal?.code, 'transport', JSON.stringify(failed))
      const failedCheckpoint = await git(target.root, 'rev-parse', 'HEAD')
      assert.notEqual(failedCheckpoint, localBase)
      assert.equal(await git(target.root, 'show', '-s', '--format=%P', failedCheckpoint), localBase)
      assert.equal(
        (await gitBytes(target.root, 'show', `${failedCheckpoint}:note.md`)).toString(),
        body,
      )
      assert.equal(await readFile(join(target.root, 'note.md'), 'utf8'), body)
      assert.equal(await git(target.root, 'rev-parse', trackingRef), beforeTracking)
      await assert.rejects(readFile(join(target.root, 'peer.md')), { code: 'ENOENT' })
      assert.ok(
        fixture.requests
          .slice(failedTraffic)
          .some((entry) => entry.authenticated && entry.path.endsWith('/info/refs')),
      )
      assert.ok(
        fixture.requests
          .slice(failedTraffic)
          .every((entry) => !entry.path.endsWith('/git-receive-pack')),
      )
      const integrated = await request(
        'draft-coordinator-integrate',
        'coordinator-fetch-and-integrate',
        target,
        { metadata },
      )
      passed(integrated)
      cold(death, cleanPrepared, integrated)
      assert.equal(integrated.result.checkpoint.commit.outcome, 'unchanged')
      assert.equal(integrated.result.checkpoint.commit.parentOID, failedCheckpoint)
      assert.equal(integrated.result.checkpoint.pending, false)
      assert.equal(integrated.result.pending, false)
      const checkpointOID = failedCheckpoint
      assert.ok(
        fixture.requests
          .slice(failedTraffic)
          .some((entry) => entry.authenticated && entry.path.endsWith('/git-upload-pack')),
      )
      assert.ok(
        fixture.requests
          .slice(failedTraffic)
          .every(
            (entry) =>
              !entry.path.endsWith('/git-receive-pack') && entry.service !== 'git-receive-pack',
          ),
      )
      assert.equal(integrated.result.merge, null)
      assert.equal(await readFile(join(target.root, 'note.md'), 'utf8'), body)
      assert.equal(await readFile(join(target.root, 'peer.md'), 'utf8'), 'peer contribution\n')
      assert.deepEqual((await git(target.root, 'show', '-s', '--format=%P', 'HEAD')).split(' '), [
        checkpointOID,
        history.peerTip,
      ])
      evidence.scenarios.push({
        name: 'cold-checkpoint-before-divergent-merge',
        failed,
        death,
        result: integrated,
      })
    },
    async (death) => {
      const conflictTraffic = fixture.requests.length
      const conflict = await request(
        'draft-coordinator-conflict',
        'coordinator-fetch-and-integrate',
        conflictTarget,
        { metadata },
      )
      passed(conflict)
      assert.ok(
        fixture.requests
          .slice(conflictTraffic)
          .some((entry) => entry.authenticated && entry.path.endsWith('/git-upload-pack')),
      )
      assert.ok(
        fixture.requests
          .slice(conflictTraffic)
          .every(
            (entry) =>
              !entry.path.endsWith('/git-receive-pack') && entry.service !== 'git-receive-pack',
          ),
      )
      cold(death, conflictPrepared, conflict)
      conflictCheckpoint = await checkpoint(
        conflictTarget,
        conflict.result,
        conflictHistory.ours,
        conflictBody,
      )
      merge = conflict.result.merge
      assert.ok(merge?.id)
      assert.equal(merge.headOID, conflictCheckpoint)
      assert.equal(merge.incomingOID, conflictHistory.incoming)
      assert.equal(merge.baseOID, conflictHistory.base)
      assert.equal(await git(conflictTarget.root, 'rev-parse', 'HEAD'), conflictCheckpoint)
      assert.equal(await readFile(join(conflictTarget.root, 'note.md'), 'utf8'), conflictBody)
      stages = await gitBytes(conflictTarget.root, 'ls-files', '-u', '-z')
      const checkpointNote = (
        await git(conflictTarget.root, 'ls-tree', conflictCheckpoint, '--', 'note.md')
      ).match(/^(100(?:644|755)) blob ([0-9a-f]{40})\tnote\.md$/)
      assert.ok(checkpointNote)
      const expectedStages = conflictHistory.stages.map((entry) => {
        const oursNote = entry.path === 'note.md' && entry.stage === 2
        const mode = oursNote ? checkpointNote[1] : entry.mode
        const blob = oursNote ? checkpointNote[2] : entry.blob
        return `${mode} ${blob} ${entry.stage}\t${entry.path}`
      })
      assert.deepEqual(stages.toString().split('\0').filter(Boolean).sort(), expectedStages.sort())
      evidence.scenarios.push({
        name: 'cold-retained-native-conflict-stages',
        death,
        result: conflict,
      })
      await writeFile(join(conflictTarget.root, 'note.md'), edited)
    },
    async (death) => {
      const before = await readFile(join(target.root, 'note.md'))
      const head = await git(target.root, 'rev-parse', 'HEAD')
      const index = await readFile(join(target.root, '.git/index'))
      const wrong = await ordinaryRequest(
        'draft-wrong-identity',
        'coordinator-integrate-fetched',
        wrongIdentity,
        { metadata, offlineCredential: true },
      )
      refused(wrong)
      assert.notEqual(wrong.pid, death.pid)
      assert.notEqual(wrong.pid, wrongPrepared.pid)
      if (death.generation !== null) assert.equal(wrong.generation, death.generation + 1)
      assert.match(wrong.message, /identity/i)
      assert.deepEqual(await readFile(join(target.root, 'note.md')), before)
      assert.equal(await git(target.root, 'rev-parse', 'HEAD'), head)
      assert.deepEqual(await readFile(join(target.root, '.git/index')), index)
      evidence.scenarios.push({
        name: 'cold-wrong-identity-refused-before-publication',
        death,
        result: wrong,
      })
    },
    async (death) => {
      const recovered = await ordinaryRequest(
        'draft-conflict-cold-recovery',
        'coordinator-draft-state',
        conflictTarget,
        { offlineCredential: true },
      )
      passed(recovered)
      cold(death, conflictPrepared, recovered)
      assert.deepEqual(recovered.status.merge, merge)
      assert.deepEqual(await gitBytes(conflictTarget.root, 'ls-files', '-u', '-z'), stages)
      assert.equal(await readFile(join(conflictTarget.root, 'note.md'), 'utf8'), edited)
      assert.equal(await git(conflictTarget.root, 'rev-parse', 'HEAD'), conflictCheckpoint)
      evidence.scenarios.push({
        name: 'cold-retained-merge-preserves-newer-working-bytes',
        death,
        result: recovered,
      })
    },
  ]
  const captures = [
    'note-draft-integration-checkpoint',
    'note-draft-integration-retained-conflict',
    'note-draft-integration-wrong-identity',
    'note-draft-integration-cold-recovery',
  ]
  return {
    async afterDeath(death) {
      const stepIndex = evidence.scenarios.length
      const step = steps.shift()
      if (!step) return
      const previouslyOnline = fixture.available
      const online = stepIndex < 2
      if (online) await fixture.online()
      else await fixture.offline()
      const traffic = fixture.requests.length
      try {
        await capture(captures.shift(), () => step(death))
        if (!online) assert.equal(fixture.requests.length, traffic)
        await persist()
      } finally {
        if (previouslyOnline) await fixture.online()
        else await fixture.offline()
      }
    },
    complete() {
      assert.equal(steps.length, 0, 'Cold draft scenarios did not reach owned process barriers')
      assert.equal(evidence.scenarios.length, 4)
      return evidence
    },
  }
}
