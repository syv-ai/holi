import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import {
  claimedFiles,
  fileSlug,
  splitFrontmatter,
  type ClaimedFiles,
  type ClaimedItem,
  type SnapshotClaim,
  type VaultSnapshot,
} from '@holi/shared'
import { hostOf, isWebUrl } from './preview'

const LINK_PREFIX = 'link.'

const LINKS_CLAIM = 'links'

export interface LinkItem extends ClaimedItem {
  url: string
  tags: string[]
}

export function isLinkFilePath(rel: string): boolean {
  const base = rel.split('/').at(-1) ?? ''
  return base.startsWith(LINK_PREFIX) && base.endsWith('.md') && base.length > 'link..md'.length
}

export function linkTitle(rel: string): string {
  const base = rel.split('/').at(-1) ?? rel
  return base
    .slice(LINK_PREFIX.length)
    .replace(/(\.local)?\.md$/i, '')
    .replace(/-/g, ' ')
}

const NAME_MAX = 80

function linkName(title: string): string {
  return fileSlug(title, { max: NAME_MAX, fallback: 'link' })
}

export function linkFilePath(folder: string, title: string, n = 1): string {
  const name = `${LINK_PREFIX}${linkName(title)}${n > 1 ? `-${n}` : ''}.md`
  return folder === '' ? name : `${folder}/${name}`
}

export function titleFromUrl(url: string): string {
  try {
    const u = new URL(url)
    return `${hostOf(url)}${u.pathname === '/' ? '' : u.pathname}`
  } catch {
    return url
  }
}

export function linkFileText(url: string): string {
  return `---\n${stringifyYaml({ url }, { lineWidth: 0 })}---\n`
}

export function parseLinkFile(text: string, path: string): LinkItem {
  const { yaml } = splitFrontmatter(text)
  const front: unknown = yaml === null ? null : parseYaml(yaml)
  const map =
    front !== null && typeof front === 'object' && !Array.isArray(front)
      ? (front as Record<string, unknown>)
      : {}
  const url = typeof map.url === 'string' ? map.url.trim() : ''
  if (url === '') throw new Error('a link file needs a `url`')
  if (!isWebUrl(url)) throw new Error(`\`url\` must be an http(s) address, not "${url}"`)
  const tags = Array.isArray(map.tags)
    ? map.tags.filter((t): t is string => typeof t === 'string')
    : []
  return { path, url, tags }
}

export const linkClaim: SnapshotClaim = {
  match: isLinkFilePath,
  parse: (text, path) => parseLinkFile(text, path),
}

export function snapshotLinks(snapshot: VaultSnapshot): ClaimedFiles<LinkItem> {
  return claimedFiles(snapshot, LINKS_CLAIM) as ClaimedFiles<LinkItem>
}
