import assert from 'node:assert/strict'
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  assertCommitFixtureImage,
  createWorkingCopyCommitFixture,
  prepareCommitFixtureRefusal,
  snapshotCommitFixture,
  workingCopyFixtureGit,
} from '../test/working-copy-commit-fixture.mjs'
import { readOwnedFile } from './ios-acceptance-session.mjs'
import { selectIOSCommitCases } from './ios-acceptance-plan.mjs'

const IOS_COMMIT_DEATHS = 13
const proofPath = 'holi-commit-reclaim.json'
const basePath = 'holi-commit'
const working = (path) => path === '.git' || path.startsWith('.git/')
const journal = (path) =>
  path === `.git/${basePath}` ||
  path.startsWith(`.git/${basePath}/`) ||
  path === `.git/${proofPath}`
const metadata = {
  message: 'Save the offline tree\n\nExact UTF-8 message: café and 📝.\n',
  author: { name: 'Offline Fixture', email: 'offline@example.invalid' },
}
const absent = async (path) => {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return true
  }
}
const head = async ({ root }) =>
  (await workingCopyFixtureGit(root, 'rev-parse', 'HEAD')).toString().trim()
const atPhase = (observed, phase, occurrence = 1) => {
  const match = observed.filter((item) => item.phase === phase)[occurrence - 1]
  assert.ok(match, `Missing observed checkpoint ${phase} #${occurrence}`)
  return { ...match, name: phase, occurrence }
}
const pathProfile = (path) => path.replace(/txn-[a-f0-9-]{36}/i, 'txn-UUID')

export async function runWorkingCopyCommitIOSScenarios({
  artifacts,
  documents,
  runId,
  session,
  signal,
}) {
  const initial = session.summary()
  const evidence = { runId, requests: [], deaths: [], images: [] }
  let current
  let coldAfter
  const persist = () =>
    writeFile(
      join(artifacts, 'working-copy-commit-evidence.json'),
      JSON.stringify(evidence, null, 2),
    )
  const next = async ({ managed = false } = {}) => {
    current = await createWorkingCopyCommitFixture(documents, runId, { full: true, managed })
    return current
  }
  const request = async (name, action, fixture, { hold, otherRoot, revision, draftBody } = {}) => {
    signal.throwIfAborted()
    const caseId = `commit-${name}`
    const { root } = fixture
    const command = {
      phase: 'working-copy-commit',
      parameters: {
        action,
        root,
        message: metadata.message,
        authorName: metadata.author.name,
        authorEmail: metadata.author.email,
        ...(otherRoot ? { otherRoot } : {}),
        ...(revision ? { revision } : {}),
        ...(draftBody ? { draftBody } : {}),
        ...(hold
          ? {
              holdAt: hold.phase,
              holdOccurrence: String(hold.occurrence ?? 1),
              ...(hold.path.includes('txn-') ? {} : { holdPath: hold.path }),
            }
          : {}),
      },
    }
    const startedAt = Date.now()
    const correlated = (value, { pid, generation, sequence }) => {
      assert.deepEqual(
        {
          runId: value.runId,
          caseId: value.caseId,
          pid: value.pid,
          generation: value.generation,
          sequence: value.sequence,
          root: value.root,
          action: value.action,
        },
        { runId, caseId, pid, generation, sequence, root, action },
      )
      if (coldAfter) {
        assert.equal(generation, coldAfter.generation + 1)
        assert.notEqual(pid, coldAfter.pid)
        coldAfter.relaunched = { generation, pid, sequence, caseId }
        coldAfter = undefined
      }
    }
    if (!hold) {
      const result = await session.request(command, { caseId, signal })
      correlated(result, session.summary())
      evidence.requests.push(result)
      await persist()
      return result
    }
    const { checkpoint, interruptedPid } = await session.interrupt(command, {
      caseId,
      signal,
      async observeCheckpoint(identity) {
        const markerPath = join(documents, `commit-checkpoint-${runId}-${caseId}.json`)
        const until = startedAt + 45_000
        while (Date.now() < until) {
          identity.signal.throwIfAborted()
          const bytes = await readOwnedFile(markerPath, 4096)
          if (bytes !== undefined) {
            let marker
            try {
              marker = JSON.parse(bytes)
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error
            }
            if (marker) {
              correlated(marker, identity)
              assert.equal(marker.held, true)
              if (action === 'draft-retain') {
                assert.equal(marker.retained, draftBody)
                assert.equal(await readFile(join(root, 'note.md'), 'utf8'), 'after\n')
              }
              assert.equal(marker.phase, hold.phase)
              assert.equal(pathProfile(marker.path), pathProfile(hold.path))
              assert.equal(marker.occurrence, hold.occurrence ?? 1)
              assert.ok(marker.observedAt >= startedAt)
              assert.equal(marker.holdDeadline, marker.observedAt + 30_000)
              assert.ok(Date.now() < marker.holdDeadline)
              return marker
            }
          }
          await sleep(50, undefined, { signal: identity.signal })
        }
        throw new Error(`Commit checkpoint not observed: ${caseId}`)
      },
    })
    const deathObservedAt = Date.now()
    assert.equal(checkpoint.pid, interruptedPid)
    assert.ok(deathObservedAt < checkpoint.holdDeadline)
    coldAfter = { ...checkpoint, deathObservedAt, signal: 'SIGKILL' }
    evidence.deaths.push(coldAfter)
    assert.equal(session.summary().verifiedDeaths - initial.verifiedDeaths, evidence.deaths.length)
    await persist()
    return checkpoint
  }
  const passed = (response) => {
    assert.equal(response.ok, true, `${response.caseId}: ${response.error}`)
    return response.result
  }
  const clear = async ({ root }) => {
    const git = join(root, '.git')
    assert.ok(await absent(join(git, proofPath)), 'Commit reclamation proof remains')
    if (!(await absent(join(git, basePath))))
      assert.deepEqual(await readdir(join(git, basePath)), [])
    assert.deepEqual(
      (await snapshotCommitFixture(root)).filter(
        ({ path }) => path.startsWith('.git/') && path.endsWith('.lock'),
      ),
      [],
    )
  }
  const read = async (name, fixture, pending) => {
    const before = await snapshotCommitFixture(fixture.root)
    const result = await request(name, 'read', fixture)
    if (pending) {
      assert.equal(result.ok, false)
      assert.equal(result.refusal?.code, 'recovery-needed', result.error)
    } else assert.ok(passed(result).includes('keep.md'))
    assert.deepEqual(
      await snapshotCommitFixture(fixture.root),
      before,
      'Storage read modified the checkout',
    )
  }
  const assertRetry = async (name, fixture, image) => {
    const before = await snapshotCommitFixture(fixture.root)
    const result = passed(await request(name, 'managed-commit', fixture))
    assert.deepEqual(result, {
      outcome: 'unchanged',
      branch: fixture.branch,
      treeOID: image.treeOID,
      parentOID: image.commitOID,
    })
    assert.deepEqual(
      await snapshotCommitFixture(fixture.root),
      before,
      'No-op changed index, refs, history or working files',
    )
  }
  const image = async (name, fixture, options) => {
    const result = await assertCommitFixtureImage(fixture, metadata, options)
    evidence.images.push({ name, root: fixture.root, ...result })
    if (!options?.pending) await clear(fixture)
    return result
  }
  const receipt = (result, fixture, expected, parentOID = fixture.base) =>
    assert.deepEqual(result, {
      outcome: 'committed',
      branch: fixture.branch,
      parentOID,
      ...expected,
    })
  try {
    const pilot = await next({ managed: true })
    const pilotWorking = await snapshotCommitFixture(pilot.root, working)
    const discovery = await request('success', 'managed-commit', pilot)
    const committed = await image('success', pilot)
    receipt(passed(discovery), pilot, committed)
    assert.deepEqual(await snapshotCommitFixture(pilot.root, working), pilotWorking)
    await assertRetry('no-op', pilot, committed)
    const scenarios = selectIOSCommitCases(
      discovery.checkpoints.filter(({ phase }) => phase.startsWith('commit-')),
      discovery.checkpoints,
    )
    const reclaim = [
      atPhase(discovery.checkpoints, 'journal-proof-moved'),
      atPhase(discovery.checkpoints, 'journal-leaf-unlinked', 2),
      atPhase(discovery.checkpoints, 'journal-directory-removed'),
    ]
    assert.equal(reclaim[0].path, proofPath)
    assert.match(reclaim[1].path, /^holi-commit\/txn-[a-f0-9-]{36}\/lease$/i)
    assert.match(reclaim[2].path, /^holi-commit\/txn-[a-f0-9-]{36}$/i)
    for (const { name, observed } of scenarios) {
      const moveFirst = name === 'commit-ref-published'
      const saveFirst = name === 'commit-index-published'
      const independent = saveFirst ? await next() : undefined
      const fixture = await next({ managed: true })
      const original = await snapshotCommitFixture(fixture.root, working)
      const revision =
        moveFirst || saveFirst
          ? passed(await request(`revision-${name}`, 'revision', fixture))
          : undefined
      const indexBefore = await workingCopyFixtureGit(fixture.root, 'ls-files', '--stage', '-z')
      await request(`kill-${name}`, 'managed-commit', fixture, { hold: observed })
      const published = [
        'commit-ref-published',
        'commit-index-published',
        'commit-cleanup',
      ].includes(name)
      const atDeath = await head(fixture)
      assert.equal(atDeath !== fixture.base, published)
      await read(`pending-${name}`, fixture, name !== 'commit-prepared')
      if (moveFirst || (saveFirst && independent)) {
        if (moveFirst) {
          assert.deepEqual(
            await workingCopyFixtureGit(fixture.root, 'ls-files', '--stage', '-z'),
            indexBefore,
            'The interrupted move fixture must still have its pre-commit index',
          )
          assert.deepEqual(passed(await request('ordinary-move', 'move', fixture, { revision })), {
            path: 'moved.md',
            revision,
          })
          assert.equal((await image('ordinary-move-recovered', fixture)).commitOID, atDeath)
          const result = passed(await request('publish-ordinary-move', 'commit', fixture))
          receipt(
            result,
            fixture,
            await image('ordinary-move-published', fixture, {
              parent: atDeath,
              notePath: 'moved.md',
            }),
            atDeath,
          )
        } else {
          assert.equal(
            (await image('interrupted-save-parent', fixture, { pending: true })).commitOID,
            atDeath,
          )
          const result = passed(
            await request('contention', 'contend', fixture, {
              otherRoot: independent.root,
              revision,
            }),
          )
          assert.equal(result.saved.path, 'note.md')
          assert.notEqual(result.saved.revision, revision)
          assert.deepEqual(result.moved, { path: 'moved.md', revision: result.saved.revision })
          receipt(
            result.committed,
            fixture,
            await image('alias-contention', fixture, {
              parent: atDeath,
              notePath: 'moved.md',
              noteBytes: 'retained bytes\n',
            }),
            atDeath,
          )
          receipt(result.independent, independent, await image('independent-progress', independent))
        }
        await read(`read-after-${name}`, fixture, false)
        const moved = join(fixture.root, 'moved.md')
        assert.ok(await absent(join(fixture.root, 'note.md')))
        assert.equal(await readFile(moved, 'utf8'), moveFirst ? 'after\n' : 'retained bytes\n')
        const unaffected = ({ path }) => path !== 'note.md' && path !== 'moved.md'
        assert.deepEqual(
          (await snapshotCommitFixture(fixture.root, working)).filter(unaffected),
          original.filter(unaffected),
        )
        await assertRetry(
          `no-op-${name}`,
          fixture,
          await image(`final-${name}`, fixture, {
            parent: atDeath,
            notePath: 'moved.md',
            ...(saveFirst ? { noteBytes: 'retained bytes\n' } : {}),
          }),
        )
        continue
      }
      if (name === 'commit-cleanup') {
        const git = join(fixture.root, '.git')
        let independent
        let proof
        for (const hold of reclaim) {
          await request(`cold-${hold.name}`, 'recover', fixture, { hold })
          const path = join(git, proofPath)
          const info = await lstat(path)
          assert.ok(info.isFile() && info.nlink === 1)
          const observed = { inode: info.ino, bytes: await readFile(path) }
          if (proof) assert.deepEqual(observed, proof)
          proof = observed
          const current = await snapshotCommitFixture(fixture.root, journal)
          if (independent) assert.deepEqual(current, independent)
          independent = current
          const txns = await readdir(join(git, basePath))
          assert.equal(txns.length, hold.phase === 'journal-directory-removed' ? 0 : 1)
          if (hold.phase === 'journal-leaf-unlinked')
            assert.deepEqual(await readdir(join(git, basePath, txns[0])), [])
          await read(`pending-${hold.name}`, fixture, true)
        }
        const result = passed(await request(`recover-${name}`, 'managed-commit', fixture))
        assert.equal(result.outcome, 'unchanged')
        assert.equal(result.parentOID, atDeath)
        assert.deepEqual(await snapshotCommitFixture(fixture.root, journal), independent)
      } else if (name === 'commit-journal') {
        const result = passed(await request(`recover-${name}`, 'managed-commit', fixture))
        receipt(result, fixture, await image(`managed-retry-${name}`, fixture))
      } else passed(await request(`recover-${name}`, 'recover', fixture))
      if (name !== 'commit-journal')
        assert.equal(
          await head(fixture),
          atDeath,
          'Recovery changed the pre/post-publication disposition',
        )
      await clear(fixture)
      if (!published && name !== 'commit-journal') {
        const result = passed(await request(`retry-${name}`, 'commit', fixture))
        receipt(result, fixture, await image(name, fixture))
      }
      const recovered = await image(`recovered-${name}`, fixture)
      if (published) assert.equal(recovered.commitOID, atDeath)
      await assertRetry(`no-op-${name}`, fixture, recovered)
      assert.deepEqual(await snapshotCommitFixture(fixture.root, working), original)
    }
    for (const [kind, label] of [
      ['unmerged index', 'conflict'],
      ['unsafe symlink', 'unsupported'],
    ]) {
      const fixture = await next({ managed: true })
      await prepareCommitFixtureRefusal(fixture, kind)
      const before = await snapshotCommitFixture(fixture.root)
      const result = await request(`refuse-${label}`, 'commit', fixture)
      assert.equal(result.ok, false)
      assert.equal(result.refusal?.code, 'rejected', result.error)
      assert.ok(result.refusal.nativeError, 'Expected a native publication refusal')
      assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
    }
    const draftFixture = await next()
    await request('draft-retain', 'draft-retain', draftFixture, {
      draftBody: 'checkpointed',
      hold: { phase: 'draft-retained', path: 'note.md' },
    })
    const draftResult = passed(await request('draft-checkpoint', 'draft-checkpoint', draftFixture))
    assert.equal(draftResult.pending, false)
    const draftImage = await image('draft-checkpoint', draftFixture, {
      noteBytes: 'checkpointed',
    })
    assert.deepEqual(draftResult.commit, {
      outcome: 'committed',
      branch: draftFixture.branch,
      parentOID: draftFixture.base,
      ...draftImage,
    })
    for (const phase of ['commit-journal', 'commit-ref-published']) {
      const fixture = await next()
      await request(`draft-${phase}`, 'draft-checkpoint', fixture, {
        draftBody: 'interrupted checkpoint',
        hold: atPhase(discovery.checkpoints, phase),
      })
      const published = phase === 'commit-ref-published'
      const interruptedHead = await head(fixture)
      assert.equal(interruptedHead !== fixture.base, published)
      const retried = passed(await request(`draft-retry-${phase}`, 'draft-checkpoint', fixture))
      assert.equal(retried.pending, false)
      const recovered = await image(`draft-recovered-${phase}`, fixture, {
        noteBytes: 'interrupted checkpoint',
      })
      if (published) {
        assert.equal(recovered.commitOID, interruptedHead)
        assert.deepEqual(retried.commit, {
          outcome: 'unchanged',
          branch: fixture.branch,
          treeOID: recovered.treeOID,
          parentOID: interruptedHead,
        })
      } else receipt(retried.commit, fixture, recovered)
      const repeated = passed(await request(`draft-repeat-${phase}`, 'draft-checkpoint', fixture))
      assert.equal(repeated.commit.outcome, 'unchanged')
      assert.equal(await head(fixture), recovered.commitOID)
    }
    assert.equal(evidence.deaths.length, IOS_COMMIT_DEATHS)
    assert.ok(evidence.deaths.every(({ relaunched }) => relaunched))
    await persist()
    return {
      committedImages: evidence.images.length,
      physicalDeaths: evidence.deaths.length,
      contention: true,
    }
  } catch (error) {
    evidence.failure = {
      error: String(error),
      stack: error.stack,
      root: current?.root,
      session: session.summary(),
    }
    await persist().catch((failure) =>
      console.error('Commit evidence could not be saved:', failure),
    )
    throw error
  }
}
