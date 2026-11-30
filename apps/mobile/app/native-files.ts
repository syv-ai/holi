export type Entry = { path: string; kind: 'file' | 'directory' }

type StorageCheckpoint =
  | 'journal-before'
  | 'journal-after'
  | 'file-before'
  | 'file-after'
  | 'cleanup-before'
  | 'cleanup-after'
export type StorageCheckpointCallback = (event: {
  phase: StorageCheckpoint
  direction: 'before' | 'after'
  operationId: string
  path?: string
}) => Promise<void>

/** Native filesystem operations required by the portable vault store. */
export interface NativeFiles {
  /** Offline recovery, called under the canonical-root lock before storage work. */
  recoverIntegration(root: string): Promise<void>
  /** Read-only metadata probe; unsafe or unreadable recovery state must throw. */
  integrationRecoveryPending(root: string): Promise<boolean>
  operationId(): string
  canonicalRoot(root: string): Promise<string>
  list(root: string): Promise<Entry[]>
  read(root: string, relativePath: string): Promise<Uint8Array>
  readOptional(root: string, relativePath: string): Promise<Uint8Array | null>
  /** Reject spelling collisions on every path component without creating directories. */
  checkMovePath(root: string, relativePath: string): Promise<void>
  /** Verify the visible image and make its file/directory entry durable. */
  confirm(root: string, relativePath: string, expected: Uint8Array | null): Promise<void>
  publish(
    root: string,
    relativePath: string,
    bytes: Uint8Array,
    expected: Uint8Array | null,
  ): Promise<void>
  create(root: string, relativePath: string, bytes: Uint8Array): Promise<void>
  privateList(root: string): Promise<string[]>
  privateRead(root: string, name: string): Promise<Uint8Array>
  privatePublish(
    root: string,
    name: string,
    bytes: Uint8Array,
    expected: Uint8Array | null,
  ): Promise<void>
  privateRemove(root: string, name: string, expected: Uint8Array): Promise<void>
  /** Verify a surviving journal and make its bytes and namespace durable. */
  privateConfirm(root: string, name: string, expected: Uint8Array): Promise<void>
  remove(root: string, relativePath: string, expected: Uint8Array): Promise<void>
}
