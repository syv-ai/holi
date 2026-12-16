import { File, knownFolders } from '@nativescript/core'
import type { IOSAcceptanceRequest } from './ios-acceptance-protocol'
import { createNativeFiles, nativeFiles } from './native-files.ios'
import { createNativeWorkingCopyCommit, gitRecoveryPending } from './native-recovery.ios'
import { nativeWorkingCopy } from './native-working-copy.ios'
import { withVaultOperation } from './operation-gate'
import { createVaultStorage } from './vault-storage'
import { commitWorkingCopy } from './working-copy'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createNoteDrafts } from './note-drafts'
import { noteMetadataSettings } from './note-metadata-settings.ios'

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
    else if (action === 'managed-commit')
      result = await createManagedWorkingCopyIOS(vault, undefined, {
        onNativeIntegrationCheckpoint: checkpoint,
      }).commitLocal(metadata)
    else if (action === 'recover') {
      const files = createNativeFiles({ onNativeIntegrationCheckpoint: checkpoint })
      await withVaultOperation(files, vault.root, async () => undefined)
      result = await store.list()
    } else if (action === 'read') result = await store.list()
    else if (action === 'draft-retain' || action === 'draft-checkpoint') {
      const drafts = createNoteDrafts({
        remote: vault.remote,
        branch: vault.branch,
        storage: store,
        settings: noteMetadataSettings,
        recoverBeforeCheckpoint: async () => {
          await withVaultOperation(nativeFiles, vault.root, async () => undefined)
        },
        commitWorkingCopy: (commitMetadata) =>
          commitWorkingCopy(nativeFiles, nativeCommit, vault, commitMetadata),
      })
      const draftKey = `holi.mobile.note-draft.v2:${encodeURIComponent(vault.remote)}:${encodeURIComponent(vault.branch)}:note.md`
      if (action === 'draft-retain') {
        noteMetadataSettings.remove(draftKey)
        const draft = await drafts.open('note.md')
        draft.change(parameters.draftBody ?? 'checkpointed')
        const retained = draft.getState().currentLFBody
        result = { retained }
        if (holdAt === 'draft-retained') {
          const observedAt = Date.now()
          const holdDeadline = observedAt + 30_000
          File.fromPath(`${documents}/commit-checkpoint-${runId}-${caseId}.json`).writeTextSync(
            JSON.stringify({
              ...identity,
              phase: holdAt,
              path: 'note.md',
              occurrence,
              observedAt,
              holdDeadline,
              held: true,
              retained,
            }),
            (error) => {
              if (error) throw error
            },
          )
          while (Date.now() < holdDeadline) NSThread.sleepForTimeInterval(0.01)
          throw new Error('Owned commit checkpoint hold expired without host termination')
        }
      } else {
        if (parameters.draftBody !== undefined) {
          const draft = await drafts.open('note.md')
          draft.change(parameters.draftBody)
        }
        result = await drafts.checkpoint(metadata)
        noteMetadataSettings.remove(draftKey)
      }
    } else if (action === 'revision') result = (await store.read('note.md')).revision
    else if (action === 'move') {
      if (!parameters.revision) throw new Error('Missing pre-interruption note revision')
      const { path, revision } = await store.move('note.md', 'moved.md', parameters.revision)
      result = { path, revision }
    } else if (action === 'contend') {
      if (!parameters.revision) throw new Error('Missing pre-interruption note revision')
      const other = { ...vault, root: owned(parameters.otherRoot) }
      const replacement = await createVaultStorage(nativeFiles, other).read('keep.md')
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
          async staged({ root }) {
            if (gitRecoveryPending(root)) throw new Error('Save staged before Git recovered')
            entered()
            await held
          },
        }),
        vault,
      )
      const saving = paused.save('note.md', replacement.bytes, parameters.revision)
      await Promise.race([
        staged,
        saving.then(() => {
          throw new Error('Save did not hold its root')
        }),
      ])
      let sameRootFinished = false
      const alias = { ...vault, root: `${vault.root}/.` }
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
      const [saved, moved, committed] = await queued
      result = {
        independent,
        committed,
        saved: { path: saved.path, revision: saved.revision },
        moved: { path: moved.path, revision: moved.revision },
      }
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
