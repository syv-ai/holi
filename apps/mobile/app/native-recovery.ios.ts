import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'
import {
  checkedNativeGit,
  nativeIntegrationRecoveryPending,
  recoverNativeIntegration,
} from './native-integration.ios'
import type { NativeCommitPublication } from './working-copy'
import { parseWorkingCopyCommitResult } from './working-copy'

/** Probe and replay every native transaction before portable storage recovery. */
export function gitRecoveryPending(root: string): boolean {
  const client = HoliNativeGit.alloc().init()
  const integration = nativeIntegrationRecoveryPending(root)
  const commit = checkedNativeGit((error) => client.commitRecoveryPendingError(root, error))
  if (integration && commit) throw new Error('Competing native Git transactions need recovery')
  return integration || commit
}

export function recoverGit(root: string, checkpoint?: (phase: string, path: string) => void): void {
  const integrationPending = nativeIntegrationRecoveryPending(root)
  const commitPending = checkedNativeGit((error) =>
    HoliNativeGit.alloc().init().commitRecoveryPendingError(root, error),
  )
  if (integrationPending && commitPending)
    throw new Error('Competing native Git transactions need recovery')
  // Replay the pending owner first: native integration refuses any commit
  // evidence. Its own finalized records are not pending for readers, but
  // writers must still reclaim them, including on a cold reopen.
  if (commitPending) {
    const recovered = checkedNativeGit((error) =>
      HoliNativeGit.alloc()
        .init()
        .recoverCommitPolicyCheckpointError(root, mobileGitPathPolicy, checkpoint ?? null, error),
    )
    if (!recovered) throw new Error('Native Git recovery refused')
  }
  recoverNativeIntegration(root, checkpoint)
  if (gitRecoveryPending(root)) throw new Error('Native Git recovery did not finish')
}

export function createNativeWorkingCopyCommit(
  checkpoint?: (phase: string, path: string) => void,
): NativeCommitPublication {
  return {
    async commitWorkingCopy(root, remote, branch, policy, metadata) {
      recoverGit(root, checkpoint)
      let rejection: unknown
      const guardedCheckpoint = checkpoint
        ? (phase: string, path: string) => {
            try {
              checkpoint(phase, path)
            } catch (error) {
              rejection = error
            }
          }
        : null
      let result: NSDictionary<string, NSObject>
      try {
        result = checkedNativeGit((error) =>
          HoliNativeGit.alloc()
            .init()
            .commitWorkingCopyRemoteBranchPolicyMetadataCheckpointError(
              root,
              remote,
              branch,
              (path) => {
                try {
                  return policy(path)
                } catch (error) {
                  rejection = error
                  return -1
                }
              },
              JSON.stringify(metadata),
              guardedCheckpoint,
              error,
            ),
        )
      } catch (error) {
        if (rejection !== undefined) {
          Object.assign(error as object, { cause: rejection })
        }
        throw error
      }
      if (rejection !== undefined) throw rejection
      const invalid = () => new Error('Native Git returned an invalid working-copy commit')
      if (!(result instanceof NSDictionary)) throw invalid()
      const text = (key: string) => {
        const value: unknown = result.objectForKey(key)
        if (typeof value === 'string') return value
        if (value instanceof NSString) return String(value)
        throw invalid()
      }
      const outcome = text('outcome')
      if (result.allKeys.count !== (outcome === 'committed' ? 5 : 4)) throw invalid()
      return parseWorkingCopyCommitResult(
        {
          outcome,
          treeOID: text('treeOID'),
          parentOID: text('parentOID'),
          branch: text('branch'),
          ...(outcome === 'committed' ? { commitOID: text('commitOID') } : {}),
        },
        branch,
      )
    },
  }
}
