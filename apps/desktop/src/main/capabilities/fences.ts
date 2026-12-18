import { readFile } from 'node:fs/promises'
import {
  isAgentSurfacePath,
  isAppFencedPath,
  isAppWritablePath,
  shownPathOrNull,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError } from './error'
import type { CapabilityContext } from './registry'

export const VAULT_NOT_OPEN = 'vault-not-open'

export function vaultNotOpen(): CapabilityError {
  return new CapabilityError(
    'UNAVAILABLE',
    VAULT_NOT_OPEN,
    'Holi does not have this vault open; tell the person, do not retry',
  )
}

export function requireOpen(ctx: CapabilityContext): void {
  if (ctx.core.syncState() === null) throw vaultNotOpen()
}

export function shownPath(path: string): VaultRelPath {
  try {
    vaultRelPath(path)
  } catch (err) {
    throw new CapabilityError('BAD_REQUEST', (err as Error).message)
  }
  const rel = shownPathOrNull(path)
  if (rel === null) throw new CapabilityError('FORBIDDEN', path)
  return rel
}

export function readablePath(path: string): VaultRelPath {
  if (isAgentSurfacePath(path)) throw new CapabilityError('FORBIDDEN', path)
  const rel = shownPath(path)
  if (isAppFencedPath(rel)) throw new CapabilityError('FORBIDDEN', path)
  return rel
}

export function readableOrNull(path: string): VaultRelPath | null {
  try {
    return readablePath(path)
  } catch {
    return null
  }
}

export async function knownPath(ctx: CapabilityContext, path: string): Promise<VaultRelPath> {
  return inSnapshot(ctx, readablePath(path), path)
}

export async function inSnapshot(
  ctx: CapabilityContext,
  rel: VaultRelPath,
  path: string,
): Promise<VaultRelPath> {
  const snapshot = await ctx.snapshot()
  const known =
    snapshot.docs.some((d) => d.path === rel) ||
    snapshot.files.some((f) => f.path === rel) ||
    Object.values(snapshot.claimed).some(
      (set) => set.items.some((i) => i.path === rel) || set.broken.some((b) => b.path === rel),
    )
  if (!known) throw new CapabilityError('NOT_FOUND', path)
  return rel
}

export async function readNote(ctx: CapabilityContext, path: string): Promise<string> {
  const rel = await knownPath(ctx, path)
  const abs = await exactPath(ctx.root, rel)
  if (abs === null) throw new CapabilityError('FORBIDDEN', path)
  const text = await readFile(abs, 'utf8').catch(() => null)
  if (text === null) throw new CapabilityError('NOT_FOUND', path)
  return text
}

export function writablePath(path: string): VaultRelPath {
  const rel = readablePath(path)
  if (!isAppWritablePath(rel)) throw new CapabilityError('FORBIDDEN', path)
  return rel
}

export async function writableFile(ctx: CapabilityContext, rel: VaultRelPath): Promise<string> {
  const abs = await exactPath(ctx.root, rel)
  if (abs === null) throw new CapabilityError('FORBIDDEN', rel)
  return abs
}
