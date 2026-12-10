import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isMachineStatePath,
  isRemote,
  vaultRelPath,
} from './path-safety'

export const HOLI_LINK_SCHEME = 'holi'
export const HOLI_LINK_WEB_BASE = 'https://syv-ai.github.io/holi/'

export interface HoliLink {
  remote: string
  path: string
  heading?: string
}

const MAX_HEADING = 200

const encode = (value: string): string => encodeURIComponent(value).replace(/%2F/g, '/')

const nfc = (value: string): string => value.normalize('NFC')

export function isHoliLinkable(path: string): boolean {
  return !isLocalOnlyPath(path) && !isMachineStatePath(path) && !isInIgnoredDir(path)
}

function payload({ remote, path, heading }: HoliLink): string {
  const query = [`vault=${encode(remote)}`, `path=${encode(nfc(path))}`]
  if (heading !== undefined && heading !== '') query.push(`heading=${encode(nfc(heading))}`)
  return query.join('&')
}

export function holiLink(link: HoliLink): string {
  return `${HOLI_LINK_SCHEME}://open?${payload(link)}`
}

export function holiWebLink(link: HoliLink): string {
  return `${HOLI_LINK_WEB_BASE}#${payload(link)}`
}

export type ParsedHoliLink = { ok: true; link: HoliLink } | { ok: false; reason: string }

export function parseHoliLink(raw: string): ParsedHoliLink {
  const refuse = (reason: string): ParsedHoliLink => ({ ok: false, reason })
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return refuse('This is not a Holi link.')
  }
  let params: URLSearchParams
  try {
    decodeURIComponent(url.protocol === `${HOLI_LINK_SCHEME}:` ? url.search : url.hash)
  } catch {
    return refuse('The link is not encoded correctly.')
  }
  if (url.protocol === `${HOLI_LINK_SCHEME}:` && url.hostname === 'open') {
    if (url.pathname !== '' && url.pathname !== '/')
      return refuse('Holi does not know this kind of link.')
    if (url.hash !== '') return refuse('Holi does not know this kind of link.')
    params = url.searchParams
  } else if (
    url.protocol === 'https:' &&
    url.origin === 'https://syv-ai.github.io' &&
    url.pathname === '/holi/' &&
    url.search === '' &&
    url.username === '' &&
    url.password === ''
  ) {
    if (!url.hash.startsWith('#') || url.hash.length < 2)
      return refuse('The link does not name a vault.')
    if (/%(?![0-9a-f]{2})/i.test(url.hash)) return refuse('The link is not encoded correctly.')
    params = new URLSearchParams(url.hash.slice(1))
  } else {
    return refuse('Holi does not know this kind of link.')
  }
  const keys = [...params.keys()]
  if (keys.some((key) => !['vault', 'path', 'heading'].includes(key)))
    return refuse('Holi does not know this kind of link.')
  if (['vault', 'path', 'heading'].some((key) => params.getAll(key).length > 1))
    return refuse('The link repeats a destination value.')
  const remote = params.get('vault') ?? ''
  if (!isRemote(remote)) return refuse('The link does not name a vault.')
  let path: string
  try {
    path = vaultRelPath(nfc(params.get('path') ?? ''))
  } catch {
    return refuse('The link does not name a file in the vault.')
  }
  if (isLocalOnlyPath(path) || isMachineStatePath(path)) {
    return refuse('The link points at a file that stays on one machine, so it cannot be shared.')
  }
  if (isInIgnoredDir(path)) return refuse('The link does not name a file in the vault.')
  const heading = nfc(params.get('heading') ?? '').trim()
  if (heading.length > MAX_HEADING) return refuse('The link names a heading Holi cannot read.')
  return { ok: true, link: heading === '' ? { remote, path } : { remote, path, heading } }
}

export function holiLinkInArgv(argv: readonly string[]): string | null {
  const prefix = `${HOLI_LINK_SCHEME}://`
  return argv.find((arg) => arg.slice(0, prefix.length).toLowerCase() === prefix) ?? null
}
