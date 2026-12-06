import { File, knownFolders } from '@nativescript/core'
import type { IOSAcceptanceRequest } from './ios-acceptance-protocol'
import { createNativeFiles, nativeFiles } from './native-files.ios'
import { createNativeWorkingCopyCommit } from './native-recovery.ios'
import { nativeWorkingCopy } from './native-working-copy.ios'
import { withVaultOperation } from './operation-gate'
import { createVaultStorage } from './vault-storage'
import { commitWorkingCopy } from './working-copy'

/** Offline acceptance requests, all through the same gate as ordinary storage and commits. */
export async function runWorkingCopyCommitCheck(request: IOSAcceptanceRequest) {
  const { runId, generation, sequence, caseId, expectedPid: pid } = request
  const parameters = request.command.parameters ?? {}
  const { action, holdAt, holdPath } = parameters
  const occurrence = Number(parameters.holdOccurrence ?? '1')
  const documents = knownFolders.documents().path
  const owned = (root: string | undefined) => {
    const prefix = `${documents}/holi-${runId}-commit-`
    if (!root?.startsWith(prefix) || !/^[a-zA-Z0-9-]+(?:\/\.)?$/.test(root.slice(prefix.length)))
      throw new Error('Commit fixture is not owned by this acceptance run')
    return root
  }
  const vault = { root: owned(parameters.root), remote: 'fixture/vault', branch: 'fixture-start' }
  const metadata = {
    message: parameters.message ?? '',
    author: { name: parameters.authorName ?? '', email: parameters.authorEmail ?? '' },
  }
  if (!Number.isSafeInteger(occurrence) || occurrence < 1 || occurrence > 1000)
    throw new Error('Invalid commit checkpoint occurrence')
  const identity = { runId, generation, sequence, caseId, pid, action, root: vault.root }
  const checkpoints: { phase: string; path: string }[] = []
  let matched = 0
  let checkpointFailure: unknown
  const checkpoint = (phase: string, path: string) => {
    checkpoints.push({ phase, path })
    if (
      holdAt !== phase ||
      (holdPath !== undefined && holdPath !== path) ||
      ++matched !== occurrence
    )
      return
    const observedAt = Date.now()
    const holdDeadline = observedAt + 30_000
    try {
      File.fromPath(`${documents}/commit-checkpoint-${runId}-${caseId}.json`).writeTextSync(
        JSON.stringify({
          ...identity,
          phase,
          path,
          occurrence,
          observedAt,
          holdDeadline,
          held: true,
        }),
        (error) => {
          if (error) throw error
        },
      )
      while (Date.now() < holdDeadline) NSThread.sleepForTimeInterval(0.01)
      throw new Error('Owned commit checkpoint hold expired without host termination')
    } catch (error) {
      // Do not unwind a JavaScript exception through an Objective-C callback.
      checkpointFailure = error
    }
  }
  const nativeCommit = {
    identity: nativeWorkingCopy.identity,
    ...createNativeWorkingCopyCommit(checkpoint),
  }
  const store = createVaultStorage(nativeFiles, vault)
  try {
    let result: unknown
    if (action === 'commit')
      result = await commitWorkingCopy(nativeFiles, nativeCommit, vault, metadata)
    else if (action === 'recover') {
      const files = createNativeFiles({ onNativeIntegrationCheckpoint: checkpoint })
      await withVaultOperation(files, vault.root, async () => undefined)
      result = await store.list()
    } else if (action === 'read') result = await store.list()
    else if (action === 'contend') {
      const other = { ...vault, root: owned(parameters.otherRoot) }
      let entered!: () => void
      let release!: () => void
      const staged = new Promise<void>((resolve) => {
        entered = resolve
      })
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const paused = createVaultStorage(
        createNativeFiles({
          async staged() {
            entered()
            await held
          },
        }),
        vault,
      )
      const original = await store.read('note.md')
      const replacement = await store.read('keep.md')
      const saving = paused.save('note.md', replacement.bytes, original.revision)
      await Promise.race([
        staged,
        saving.then(() => {
          throw new Error('Save did not hold its root')
        }),
      ])
      let sameRootFinished = false
      const alias = { ...vault, root: `${vault.root}/.` }
      // The public revision from an equal document is the expected saved revision.
      const markFinished = () => {
        sameRootFinished = true
      }
      const move = createVaultStorage(nativeFiles, alias)
        .move('note.md', 'moved.md', replacement.revision)
        .finally(markFinished)
      const commit = commitWorkingCopy(nativeFiles, nativeCommit, alias, metadata).finally(
        markFinished,
      )
      const queued = Promise.all([saving, move, commit])
      void queued.catch(() => {})
      let independent
      try {
        independent = await commitWorkingCopy(nativeFiles, nativeCommit, other, metadata)
        if (sameRootFinished) throw new Error('Same-root save/move/commit did not serialize')
      } finally {
        release()
        await Promise.allSettled([saving, move, commit])
      }
      result = { independent, committed: (await queued)[2] }
    } else throw new Error('Unknown working-copy commit acceptance action')
    if (checkpointFailure) throw checkpointFailure
    return { ...identity, ok: true, result, checkpoints }
  } catch (error) {
    const failure = checkpointFailure ?? error
    return {
      ...identity,
      ok: false,
      error: String(failure),
      checkpoints,
      refusal: failure instanceof Error && 'refusal' in failure ? failure.refusal : undefined,
    }
  }
}
