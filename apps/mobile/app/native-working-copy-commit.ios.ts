import { checkedNativeGit } from './native-integration.ios'
import { parseWorkingCopyCommitResult, type NativeCommitPublication } from './working-copy'

/** iOS adapter for the future native commit transaction; not called by existing workflows. */
export const nativeWorkingCopyCommit: NativeCommitPublication = {
  async commitWorkingCopy(root, remote, branch, policy, { message, author: { name, email } }) {
    const metadata = JSON.stringify({ message, author: { name, email } })
    const result = checkedNativeGit((error) =>
      HoliNativeGit.alloc()
        .init()
        .commitWorkingCopyRemoteBranchPolicyMetadataCheckpointError(
          root,
          remote,
          branch,
          policy,
          metadata,
          null,
          error,
        ),
    )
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
