import { createNativeWorkingCopyCommit } from './native-recovery.ios'

/** Production commit adapter; callers serialize it with the canonical-root gate. */
export const nativeWorkingCopyCommit = createNativeWorkingCopyCommit()
