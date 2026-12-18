import type { VaultSnapshot } from './types'

export function resolveMarkdownHref(
  href: string,
  from: string,
  snapshot: Pick<VaultSnapshot, 'docs' | 'files' | 'claimed'>,
): { path: string; heading?: string } | null {
  const resolved = resolveVaultLink(href, from, snapshot)
  if (!resolved || (!href.trim().startsWith('#') && !resolved.path.toLowerCase().endsWith('.md')))
    return null
  return resolved
}

export function resolveVaultLink(
  href: string,
  from: string,
  snapshot: Pick<VaultSnapshot, 'docs' | 'files' | 'claimed'>,
): { path: string; heading?: string } | null {
  const target = href.trim()
  if (
    /^[a-z][a-z\d+.-]*:/i.test(target) ||
    target.startsWith('//') ||
    target.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(target)
  )
    return null
  let url: URL
  try {
    const path = target.split(/[?#]/, 1)[0]!
    let depth = path.startsWith('/') ? 0 : from.split('/').length - 1
    for (const raw of path.split('/')) {
      const segment = decodeURIComponent(raw)
      if (/[\u0000-\u001f\u007f/\\]/.test(segment)) return null
      if (segment === '..') {
        if (depth === 0) return null
        depth -= 1
      } else if (segment !== '' && segment !== '.') depth += 1
    }
    const base = `https://holi.invalid/${from.split('/').map(encodeURIComponent).join('/')}`
    url = new URL(target, base)
  } catch {
    return null
  }
  if (url.origin !== 'https://holi.invalid' || url.search) return null
  const notes = [
    ...snapshot.docs,
    ...snapshot.files,
    ...Object.values(snapshot.claimed).flatMap(({ items, broken }) => [...items, ...broken]),
  ]
  if (target.startsWith('#')) {
    let heading: string
    try {
      heading = decodeURIComponent(url.hash.slice(1))
    } catch {
      return null
    }
    return notes.some((doc) => doc.path === from) ? { path: from, heading } : null
  }
  let segments: string[]
  let heading: string | undefined
  try {
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    heading = url.hash ? decodeURIComponent(url.hash.slice(1)) : undefined
  } catch {
    return null
  }
  const stack: string[] = []
  for (const segment of segments) {
    if (segment === '.' || segment === '') continue
    if (segment === '..') {
      if (!stack.length) return null
      stack.pop()
    } else {
      if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return null
      stack.push(segment)
    }
  }
  const candidate = stack.join('/')
  if (!/\.(?:md|mdx)$/i.test(candidate)) return null
  const found = notes.find((doc) => doc.path === candidate)
  return found ? { path: found.path, ...(heading === undefined ? {} : { heading }) } : null
}
