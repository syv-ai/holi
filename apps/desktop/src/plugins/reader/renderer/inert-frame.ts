import { openExternal } from '@/plugin-api'

const INERT_CSP = [
  "default-src 'none'",
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data: blob:',
  "style-src 'unsafe-inline' data: blob:",
  "form-action 'none'",
].join('; ')

export function inertFrameDocument({
  css = '',
  background,
}: {
  css?: string
  background: string
}): string {
  return `<!doctype html>
<html><head>
<meta http-equiv="Content-Security-Policy" content="${INERT_CSP}">
<meta charset="utf-8">
<style>html, body { margin: 0; background: ${background}; }</style>
${css === '' ? '' : `<style>${css}</style>`}
</head><body></body></html>`
}

const EXTERNAL = /^(https?:\/\/|mailto:)/i

const XLINK = 'http://www.w3.org/1999/xlink'

const SCHEME = /^[a-z][a-z0-9+.-]*:/i

export function followLink(event: MouseEvent, onInternal?: (href: string) => void): void {
  const anchor = (event.target as Element | null)?.closest?.('a, area')
  if (anchor == null) return
  event.preventDefault()
  const href = (anchor.getAttribute('href') ?? anchor.getAttributeNS(XLINK, 'href') ?? '').trim()
  if (!openOutside(href) && !SCHEME.test(href) && href !== '') onInternal?.(href)
}

export function openOutside(href: string): boolean {
  if (!EXTERNAL.test(href.trim())) return false
  openExternal(href.trim())
  return true
}

const XHTML = 'http://www.w3.org/1999/xhtml'
const BLANK_PAGE = `<html xmlns="${XHTML}"><head><title></title></head><body></body></html>`

export function withInertPolicy(
  markup: string,
  type: 'application/xhtml+xml' | 'text/html',
): string {
  const doc = new DOMParser().parseFromString(markup, type)
  const root = doc.documentElement
  if (root.namespaceURI !== XHTML || root.localName !== 'html')
    return withInertPolicy(BLANK_PAGE, 'application/xhtml+xml')
  const head =
    [...root.children].find(
      (child) => child.namespaceURI === XHTML && child.localName === 'head',
    ) ?? doc.createElementNS(XHTML, 'head')
  root.prepend(head)
  const meta = doc.createElementNS(XHTML, 'meta')
  meta.setAttribute('http-equiv', 'Content-Security-Policy')
  meta.setAttribute('content', INERT_CSP)
  head.prepend(meta)
  return type === 'text/html'
    ? `<!doctype html>${root.outerHTML}`
    : new XMLSerializer().serializeToString(root)
}

export function forwardShortcuts(doc: Document, target: EventTarget): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.metaKey && !event.ctrlKey) return
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: event.key,
        code: event.code,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        bubbles: true,
        cancelable: true,
      }),
    )
  }
  doc.addEventListener('keydown', onKeyDown)
  return () => doc.removeEventListener('keydown', onKeyDown)
}
