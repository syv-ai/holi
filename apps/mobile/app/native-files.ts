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

export interface NativeFiles {
  recoverGit(root: string): Promise<void>
  gitRecoveryPending(root: string): Promise<boolean>
  operationId(): string
  canonicalRoot(root: string): Promise<string>
  list(root: string): Promise<Entry[]>
  read(root: string, relativePath: string): Promise<Uint8Array>
  readBounded(
    root: string,
    relativePath: string,
    maxBytes: number,
  ): Promise<{ bytes: Uint8Array; oversized: boolean }>
  readOptional(root: string, relativePath: string): Promise<Uint8Array | null>
  checkMovePath(root: string, relativePath: string): Promise<void>
  confirm(root: string, relativePath: string, expected: Uint8Array | null): Promise<void>
  publish(
    root: string,
    relativePath: string,
    bytes: Uint8Array,
    expected: Uint8Array | null,
  ): Promise<void>
  create(
    root: string,
    relativePath: string,
    bytes: Uint8Array,
    options?: { createParents?: boolean },
  ): Promise<void>
  privateList(root: string): Promise<string[]>
  privateRead(root: string, name: string): Promise<Uint8Array>
  privatePublish(
    root: string,
    name: string,
    bytes: Uint8Array,
    expected: Uint8Array | null,
  ): Promise<void>
  privateRemove(root: string, name: string, expected: Uint8Array): Promise<void>
  privateConfirm(root: string, name: string, expected: Uint8Array): Promise<void>
  remove(root: string, relativePath: string, expected: Uint8Array): Promise<void>
}
