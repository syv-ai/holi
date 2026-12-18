import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { decodeHTML } from 'entities'
import { Parser } from 'htmlparser2'
import { hostOf, isWebUrl, type LinkPreview } from '../shared/preview'

const TIMEOUT_MS = 5_000
const MAX_BYTES = 1_000_000
const MAX_REDIRECTS = 5

/** @public */
export function parseHead(html: string, url: string): Omit<LinkPreview, 'url'> {
  const meta = new Map<string, string>()
  let title = ''
  let inTitle = false
  let icon: string | undefined
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'title') inTitle = true
        if (name === 'meta') {
          const key = (attrs['property'] ?? attrs['name'] ?? '').toLowerCase()
          const content = attrs['content']?.trim()
          if (key !== '' && content !== undefined && content !== '' && !meta.has(key)) {
            meta.set(key, content)
          }
        }
        if (name === 'link' && icon === undefined && attrs['href'] !== undefined) {
          const rel = (attrs['rel'] ?? '').toLowerCase().split(/\s+/)
          if (rel.includes('icon')) icon = attrs['href']
        }
        if (name === 'body') parser.pause()
      },
      ontext(text) {
        if (inTitle) title += text
      },
      onclosetag(name) {
        if (name === 'title') inTitle = false
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  )
  parser.write(html)
  parser.end()

  const absolute = (href: string | undefined): string | undefined => {
    if (href === undefined) return undefined
    try {
      const resolved = new URL(href, url).href
      return isWebUrl(resolved) ? resolved : undefined
    } catch {
      return undefined
    }
  }
  const text = (s: string | undefined): string | undefined => {
    const decoded = s !== undefined && /&(#\d+|#x[\da-f]+|[a-z]+\d*);/i.test(s) ? decodeHTML(s) : s
    const t = decoded?.replace(/\s+/g, ' ').trim()
    return t === undefined || t === '' ? undefined : t
  }
  const found = {
    title: text(meta.get('og:title') ?? meta.get('twitter:title') ?? title),
    description: text(
      meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'),
    ),
    image: absolute(meta.get('og:image') ?? meta.get('og:image:url') ?? meta.get('twitter:image')),
    siteName: text(meta.get('og:site_name')) ?? hostOf(url),
    icon: absolute(icon ?? '/favicon.ico'),
  }
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined)) as Omit<
    LinkPreview,
    'url'
  >
}

async function readHead(response: Response): Promise<string> {
  const charset = /charset=([^;]+)/i.exec(response.headers.get('content-type') ?? '')?.[1]
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(charset?.trim() ?? 'utf-8')
  } catch {
    decoder = new TextDecoder('utf-8')
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  let html = ''
  let bytes = 0
  try {
    while (bytes < MAX_BYTES) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      html += decoder.decode(value, { stream: true })
      if (/<\/head>|<body[\s>]/i.test(html)) break
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  return html
}

const LOCAL = (() => {
  const list = new BlockList()
  for (const [net, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    list.addSubnet(net, bits, 'ipv4')
  }
  list.addAddress('::', 'ipv6')
  list.addAddress('::1', 'ipv6')
  list.addSubnet('fc00::', 7, 'ipv6')
  list.addSubnet('fe80::', 10, 'ipv6')
  list.addSubnet('ff00::', 8, 'ipv6')
  list.addSubnet('64:ff9b::', 96, 'ipv6')
  list.addSubnet('2002::', 16, 'ipv6')
  return list
})()

export type Resolve = (host: string) => Promise<string[]>

const resolveHost: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)

function within<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function isLocal(url: string, resolve: Resolve, signal: AbortSignal): Promise<boolean> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) === 0 ? await within(resolve(host), signal) : [host]
  return addresses.some((a) => {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a)?.[1]
    if (mapped !== undefined) return LOCAL.check(mapped, 'ipv4')
    return LOCAL.check(a, isIP(a) === 6 ? 'ipv6' : 'ipv4')
  })
}

export interface Fetched {
  preview: LinkPreview
  keep: boolean
}

export async function fetchPreview(
  url: string,
  fetchImpl: typeof fetch = fetch,
  resolve: Resolve = resolveHost,
): Promise<Fetched> {
  const bare: LinkPreview = { url, siteName: hostOf(url) }
  if (!isWebUrl(url)) return { preview: bare, keep: true }
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  try {
    let at = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isWebUrl(at) || (await isLocal(at, resolve, signal))) {
        return { preview: bare, keep: true }
      }
      const response = await fetchImpl(at, {
        redirect: 'manual',
        signal,
        headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Holi link preview' },
      })
      const next = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && next !== null) {
        void response.body?.cancel().catch(() => {})
        at = new URL(next, at).href
        continue
      }
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok || !/text\/html|application\/xhtml/i.test(type)) {
        void response.body?.cancel().catch(() => {})
        return { preview: bare, keep: response.status < 500 && response.status !== 429 }
      }
      const head = parseHead(await readHead(response), at)
      for (const key of ['image', 'icon'] as const) {
        const href = head[key]
        if (href !== undefined && (await isLocal(href, resolve, signal))) delete head[key]
      }
      return { preview: { ...head, url }, keep: true }
    }
    return { preview: bare, keep: true }
  } catch {
    return { preview: bare, keep: false }
  }
}
