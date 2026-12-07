import { resolveMarkdownHref, type VaultSnapshot } from '@holi/shared'
import { externalUrl } from './window-guard'

export type MdxNavigationResult =
  { kind: 'local'; path: string; heading?: string } | { kind: 'external'; url: string } | null

export function resolveMdxNavigation(
  href: string,
  sourcePath: string,
  snapshot: Pick<VaultSnapshot, 'docs' | 'files' | 'claimed'>,
): MdxNavigationResult {
  const local = resolveMarkdownHref(href, sourcePath, snapshot)
  if (local) return { kind: 'local', ...local }
  let parsed: URL
  try {
    parsed = new URL(href)
  } catch {
    return null
  }
  const url = externalUrl(href)
  if (
    !url ||
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:')
  )
    return null
  return { kind: 'external', url }
}
