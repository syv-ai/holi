import {
  IGNORED_DIRS,
  isInIgnoredDir,
  isLocalOnlyPath,
  isRemote,
  isSecretPath,
  shownPathOrNull,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import type { NativeFiles, StorageCheckpointCallback } from './native-files'
import { moveNote } from './storage-move'
import { withVaultOperation, validateStoragePath as validatePath } from './operation-gate'

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

export type Revision = string
export type StoredDocument = { path: VaultRelPath; bytes: Uint8Array; revision: Revision }

function revision(bytes: Uint8Array): Revision {
  let encoded = `${bytes.length}:`
  for (const byte of bytes) encoded += byte.toString(16).padStart(2, '0')
  return encoded
}

export function createVaultStorage(
  adapter: NativeFiles,
  vault: { remote: string; root: string },
  options: { checkpoint?: StorageCheckpointCallback; createParents?: boolean } = {},
) {
  if (!isRemote(vault.remote)) throw new Error('Invalid vault identity')
  const serialize = <T>(work: (root: string) => Promise<T>, access: 'read' | 'write' = 'write') =>
    withVaultOperation(adapter, vault.root, work, options.checkpoint, access)

  const publicEntries = (entries: Awaited<ReturnType<NativeFiles['list']>>) =>
    entries.filter(({ path }) => {
      const safe = shownPathOrNull(path)
      return Boolean(
        safe &&
        !isSecretPath(path) &&
        !isLocalOnlyPath(path) &&
        !isInIgnoredDir(path) &&
        !IGNORED_DIRS.has(path) &&
        !path.split('/').some((part) => part.startsWith('.holi-storage-')),
      )
    })

  return {
    async entries(): Promise<Array<{ path: VaultRelPath; kind: 'file' | 'directory' }>> {
      return serialize(
        async (resolved) =>
          publicEntries(await adapter.list(resolved))
            .map(({ path, kind }) => ({ path: vaultRelPath(path), kind }))
            .sort((a, b) => a.path.localeCompare(b.path)),
        'read',
      )
    },
    async list(): Promise<VaultRelPath[]> {
      return serialize(
        async (resolved) =>
          publicEntries(await adapter.list(resolved))
            .filter(({ kind }) => kind === 'file')
            .map(({ path }) => vaultRelPath(path))
            .sort(),
        'read',
      )
    },
    async read(rawPath: string): Promise<StoredDocument> {
      const path = validatePath(rawPath)
      return serialize(async (resolved) => {
        const bytes = await adapter.read(resolved, path)
        return { path, bytes, revision: revision(bytes) }
      }, 'read')
    },
    async readBounded(rawPath: string, maxBytes: number) {
      const path = validatePath(rawPath)
      return serialize((resolved) => adapter.readBounded(resolved, path, maxBytes), 'read')
    },
    async create(rawPath: string, bytes: Uint8Array): Promise<StoredDocument> {
      const path = validatePath(rawPath)
      return serialize(async (resolved) => {
        await adapter.create(resolved, path, bytes, {
          createParents: options.createParents,
        })
        const saved = await adapter.read(resolved, path)
        return { path, bytes: saved, revision: revision(saved) }
      })
    },
    async move(
      rawFrom: string,
      rawTo: string,
      expectedRevision: Revision,
    ): Promise<StoredDocument> {
      const from = validatePath(rawFrom)
      const to = validatePath(rawTo)
      if (isLocalOnlyPath(from) || isLocalOnlyPath(to))
        throw new Error('Move note path is not public')
      return serialize(async (resolved) => {
        const moved = await moveNote(
          adapter,
          resolved,
          from,
          to,
          expectedRevision,
          validatePath,
          revision,
          options.checkpoint,
        )
        return { ...moved, path: to }
      })
    },
    async save(
      rawPath: string,
      bytes: Uint8Array,
      expectedRevision: Revision,
    ): Promise<StoredDocument> {
      const path = validatePath(rawPath)
      return serialize(async (resolved) => {
        const current = await adapter.read(resolved, path)
        if (revision(current) !== expectedRevision) throw new Error('Stale document revision')
        if (equalBytes(current, bytes)) return { path, bytes: current, revision: revision(current) }
        await adapter.publish(resolved, path, bytes, current)
        const saved = await adapter.read(resolved, path)
        if (!equalBytes(saved, bytes)) throw new Error('Published bytes did not verify')
        return { path, bytes: saved, revision: revision(saved) }
      })
    },
  }
}
