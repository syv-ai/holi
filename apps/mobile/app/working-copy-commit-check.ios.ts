import { nativeWorkingCopy } from './native-working-copy.ios'
import { nativeFiles } from './native-files.ios'
import { createNativeWorkingCopyCommit } from './native-working-copy-commit.ios'
import { commitWorkingCopy, type WorkingCopyCommitMetadata } from './working-copy'

export type { WorkingCopyCommitMetadata } from './working-copy'

/** Commit through the public managed-working-copy seam; errors remain observable to acceptance. */
export async function runWorkingCopyCommitCheck(
  root: string,
  remote: string,
  branch: string,
  metadata: WorkingCopyCommitMetadata,
  observer?: (phase: string, path: string) => void,
) {
  return commitWorkingCopy(
    nativeFiles,
    { ...nativeWorkingCopy, ...createNativeWorkingCopyCommit(observer) },
    { root, remote, branch },
    metadata,
  )
}
