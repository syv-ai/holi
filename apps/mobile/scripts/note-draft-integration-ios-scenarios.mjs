import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'

export async function runNoteDraftIntegrationIOSScenarios({
  fixture,
  targetFor,
  request,
  passed,
  refused,
  artifacts,
  capture,
}) {
  const history = await fixture.divergentHistory()
  const target = targetFor('draft-checkpoint-integration', history.branch)
  passed(await request('draft-integration-clone', 'acquire', target))
  const metadata = {
    message: 'Mobile note draft checkpoint',
    author: { name: 'Acceptance Author', email: 'acceptance@example.invalid' },
  }
  await writeFile(join(target.root, 'note.md'), 'cold draft source\n')
  await fixture.git(target.root, 'add', 'note.md')
  await fixture.git(target.root, 'commit', '-m', 'local draft base')
  const checkpointRequest = fixture.requests.length
  const integrated = await request('draft-coordinator-integrate', 'coordinator-integrate-fetched', target, {
    path: 'note.md',
    draftBody: 'cold retained draft contribution',
    metadata,
  })
  passed(integrated)
  assert.ok(integrated.result.checkpoint.commit)
  assert.equal(integrated.result.pending, false)
  assert.equal(fixture.requests.length, checkpointRequest + 1)
  assert.equal(await readFile(join(target.root, 'note.md'), 'utf8'), 'cold retained draft contribution\n')
  const checkpoint = integrated.result.checkpoint.commit.commitOID
  const head = await fixture.git(target.root, 'rev-parse', 'HEAD')
  assert.equal(await fixture.git(target.root, 'merge-base', '--is-ancestor', checkpoint, head).then(() => true), true)
  assert.equal(await fixture.git(target.root, 'show', '-s', '--format=%s', checkpoint), metadata.message)
  const ancestry = (await fixture.git(target.root, 'rev-list', '--parents', '-n', '2', 'HEAD')).split('\n')
  assert.equal(ancestry[0].split(' ')[1], checkpoint)
  assert.equal(await readFile(join(target.root, 'peer.md'), 'utf8'), 'peer contribution\n')
  await capture('note-draft-integration-checkpoint')

  const conflictHistory = await fixture.retainedHistory()
  const conflictTarget = targetFor('draft-checkpoint-conflict', conflictHistory.branch)
  passed(await request('draft-conflict-clone', 'acquire', conflictTarget))
  await writeFile(join(conflictTarget.root, 'note.md'), 'local conflict note\n')
  await fixture.git(conflictTarget.root, 'add', 'note.md')
  await fixture.git(conflictTarget.root, 'commit', '-m', 'local note conflict')
  await fixture.git(fixture.bare, 'update-ref', `refs/heads/${conflictHistory.branch}`, conflictHistory.incoming)
  const conflict = await request('draft-coordinator-conflict', 'coordinator-integrate-fetched', conflictTarget, {
    path: 'note.md',
    draftBody: 'retained conflict draft',
    metadata,
  })
  passed(conflict)
  assert.ok(conflict.result.merge)
  assert.equal(conflict.result.checkpoint.commit.message, metadata.message)
  assert.notEqual(await fixture.git(conflictTarget.root, 'rev-parse', 'HEAD'), conflict.result.merge.incomingOID)
  const unmerged = (await fixture.gitBytes(conflictTarget.root, 'ls-files', '-u')).toString()
  assert.match(unmerged, /note\.md/)
  const mergeIdentity = conflict.result.merge
  await fixture.offline()
  const offlineStart = fixture.requests.length
  const stop = await request('draft-conflict-stop', 'coordinator-draft-state', conflictTarget, { offlineCredential: true })
  passed(stop)
  assert.equal(fixture.requests.length, offlineStart)
  assert.deepEqual(stop.status.merge, mergeIdentity)
  assert.equal(await readFile(join(conflictTarget.root, 'note.md'), 'utf8'), 'local conflict note\n')
  await capture('note-draft-integration-retained-conflict')
  await fixture.online()

  const wrongIdentity = { ...target, remote: 'fixture/wrong-vault' }
  const before = await readFile(join(target.root, 'note.md'))
  const wrong = await request('draft-wrong-identity', 'coordinator-integrate-fetched', wrongIdentity, {
    path: 'note.md', draftBody: 'must not publish', metadata,
  })
  refused(wrong)
  assert.deepEqual(await readFile(join(target.root, 'note.md')), before)
  await writeFile(join(artifacts, 'note-draft-integration-ios.json'), JSON.stringify({
    scenarios: ['checkpoint-before-divergent-merge', 'retained-conflict-index', 'offline-retained-identity', 'wrong-identity-refusal'],
    conflictMerge: mergeIdentity,
    offlineRequests: 0,
  }, null, 2))
}
