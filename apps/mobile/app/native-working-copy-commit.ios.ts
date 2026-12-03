import { checkedNativeGit } from './native-integration.ios'
import type {
  NativeCommitPublication,
  WorkingCopyCommitMetadata,
  WorkingCopyCommitResult,
} from './working-copy'

/** iOS adapter for the native recovery-first complete-tree commit transaction. */
export const nativeWorkingCopyCommit: NativeCommitPublication = createNativeWorkingCopyCommit()

export function createNativeWorkingCopyCommit(
  checkpoint?: (phase: string, path: string) => void,
): NativeCommitPublication {
  return {
    async commitWorkingCopy(
      root,
      remote,
      branch,
      policy,
      metadata,
    ): Promise<WorkingCopyCommitResult> {
      const actor: WorkingCopyCommitMetadata = metadata
      const nativeMetadata = JSON.stringify(actor)
      const result = checkedNativeGit((error) =>
        HoliNativeGit.alloc()
          .init()
          .commitWorkingCopyRemoteBranchPolicyMetadataCheckpointError(
            root,
            remote,
            branch,
            policy,
            nativeMetadata,
            checkpoint ?? null,
            error,
          ),
      ) as NSDictionary<string, NSObject> | null
      if (!result) throw new Error('Native Git returned no working-copy commit result')
      const value = (key: string) => result.objectForKey(key)
      const outcome = String(value('outcome'))
      const common = {
        treeOID: String(value('treeOID')),
        parentOID: String(value('parentOID')),
        branch: String(value('branch')),
      }
      if (outcome === 'unchanged') return { outcome, ...common }
      if (outcome === 'committed')
        return { outcome, ...common, commitOID: String(value('commitOID')) }
      throw new Error('Native Git returned an invalid working-copy commit outcome')
    },
  }
}
