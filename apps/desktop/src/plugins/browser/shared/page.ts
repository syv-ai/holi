export interface PageError {
  code: number
  description: string
  url: string
}

export interface PageInfo {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  favicon: string | null
  error: PageError | null
}

export interface PageRead {
  id: string
  url: string
  title: string
  text: string
  truncated: boolean
}

export interface PageHintScope {
  tab: string
  nonce: string
  attachment: string
  request: number
}

export interface PageHintTarget {
  id: string
  label: string
  x: number
  y: number
}

export interface PageHintSnapshot {
  owner: PageHintOwner
  targets: PageHintTarget[]
}

export interface PageHintOwner extends PageHintScope {
  origin: string
  snapshot: number
  geometry: number
}

export interface PageHintLabel {
  id: string
  key: string
}

export type PageHintEvent =
  | (PageHintScope & { origin: string } & ({ type: 'request' } | { type: 'cancel' }))
  | (PageHintOwner & {
      type: 'key' | 'revoke'
      key?: string
      code?: string
      repeat?: boolean
      isComposing?: boolean
      metaKey?: boolean
      ctrlKey?: boolean
      altKey?: boolean
      shiftKey?: boolean
    })

export type ScrollTo = 'down' | 'up' | 'top' | 'bottom'
export const SCROLL_TO: readonly ScrollTo[] = ['down', 'up', 'top', 'bottom']

const SEARCH = 'https://duckduckgo.com/?q='

export function isPageUrl(url: string): boolean {
  if (url === 'about:blank') return true
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function addressFor(typed: string): string | null {
  const text = typed.trim()
  if (text === '') return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(about|javascript|data|file):/i.test(text)) {
    return isPageUrl(text) ? text : null
  }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)
  if (local) return `http://${text}`
  const host = /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(text) && !/\s/.test(text)
  if (host) return `https://${text}`
  return SEARCH + encodeURIComponent(text)
}

export function pageLabel(page: Pick<PageInfo, 'title' | 'url'>): string {
  if (page.title.trim() !== '') return page.title.trim()
  try {
    const { host } = new URL(page.url)
    if (host !== '') return host.replace(/^www\./, '')
  } catch {}
  return 'New Tab'
}
