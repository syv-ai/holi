import { resolveMarkdownHref } from '@holi/shared'

import { parentOf } from '@/lib/tree-paths'

import { documentTitle } from './markdown'

export function resolveLink(
  target: string,
  from: string,
  docs: readonly { path: string }[],
  mdxFiles: readonly { path: string }[] = [],
): string | null {
  if (target.toLowerCase().endsWith('.mdx'))
    return mdxFiles.find((file) => file.path.toLowerCase() === target.toLowerCase())?.path ?? null
  const wanted = target.toLowerCase().replace(/\.md$/, '')
  const exact = docs.find((doc) => doc.path.toLowerCase().replace(/\.md$/, '') === wanted)
  if (exact) return exact.path
  const named = docs.filter((doc) => documentTitle(doc.path).toLowerCase() === wanted)
  const folder = parentOf(from)
  return named.find((doc) => parentOf(doc.path) === folder)?.path ?? named[0]?.path ?? null
}

export { resolveMarkdownHref }
