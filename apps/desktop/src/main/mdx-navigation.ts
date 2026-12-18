import { stat } from 'node:fs/promises'
import {
  isAgentSurfacePath,
  isInIgnoredDir,
  isLocalOnlyPath,
  isMachineStatePath,
  resolveVaultLink,
  vaultRelPath,
  type VaultSnapshot,
} from '@holi/shared'
import { exactPath, exactPathSync } from '@holi/shared/path-safety-node'
import { externalUrl } from './window-guard'

type MdxNavigationResult =
  { kind: 'local'; path: string; heading?: string } | { kind: 'external'; url: string } | null

function resolveMdxNavigation(
  href: string,
  sourcePath: string,
  snapshot: Pick<VaultSnapshot, 'docs' | 'files' | 'claimed'>,
): MdxNavigationResult {
  const local = resolveVaultLink(href, sourcePath, snapshot)
  if (local) return { kind: 'local', ...local }
  if (/[\u0000-\u001f\u007f]/.test(href)) return null
  const url = externalUrl(href)
  return url ? { kind: 'external', url } : null
}

export async function activateMdxLink(input: {
  href: string
  sourcePath: string
  root: string
  snapshot: Pick<VaultSnapshot, 'docs' | 'files' | 'claimed'>
  live(): boolean
  showPath(path: string, options: { heading?: string }): void
  openExternal(url: string): Promise<void>
}): Promise<{ heading: string } | null> {
  try {
    if (!input.live()) return null
    const target = resolveMdxNavigation(input.href, input.sourcePath, input.snapshot)
    if (!target) return null
    if (target.kind === 'external') {
      if (input.live()) await input.openExternal(target.url)
      return null
    }
    const path = vaultRelPath(target.path)
    if (
      isLocalOnlyPath(path) ||
      isAgentSurfacePath(path) ||
      isMachineStatePath(path) ||
      isInIgnoredDir(path)
    )
      return null
    const canonical = await exactPath(input.root, path)
    if (!canonical || !input.live()) return null
    const info = await stat(canonical)
    if (!info.isFile() || exactPathSync(input.root, path) !== canonical || !input.live())
      return null
    if (path === input.sourcePath && target.heading !== undefined)
      return { heading: target.heading }
    input.showPath(path, target.heading === undefined ? {} : { heading: target.heading })
    return null
  } catch {
    return null
  }
}
