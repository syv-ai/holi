import DOMPurify from 'dompurify'

export interface SanitizedMail {
  html: string
  css: string
  blockedRemoteCount: number
}

export interface SanitizeMailOptions {
  allowRemoteContent?: boolean
}

const FORBID_TAGS = [
  'style',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'base',
  'link',
  'meta',
]

const FORBID_ATTR = ['target', 'ping', 'srcset', 'background', 'formaction', 'action']

const FETCHING_ATTRS = ['src', 'poster']

const REMOTE = /^\s*(?:https?:)?\/\//i
const DATA_URI = /^\s*data:/i
const CSS_REMOTE_URL = /url\(\s*['"]?\s*(?:https?:)?\/\//i

const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi

const CSS_IMPORT = /@import\b[^;}]*;?/gi

const CSS_REMOTE_DECLARATION = /[a-zA-Z-]+\s*:\s*[^;{}]*url\(\s*['"]?\s*(?:https?:)?\/\/[^;{}]*/g

export function sanitizeMailHtml(html: string, options: SanitizeMailOptions = {}): SanitizedMail {
  const fragment = DOMPurify.sanitize(html, {
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })

  let blockedRemoteCount = 0
  const allowRemote = options.allowRemoteContent === true

  for (const element of fragment.querySelectorAll('*')) {
    for (const attribute of FETCHING_ATTRS) {
      const value = element.getAttribute(attribute)
      if (value === null || value.trim() === '') continue
      if (DATA_URI.test(value)) continue
      if (REMOTE.test(value)) {
        if (allowRemote) continue
        element.removeAttribute(attribute)
        blockedRemoteCount++
        continue
      }
      element.removeAttribute(attribute)
    }

    const style = element.getAttribute('style')
    if (style !== null && !allowRemote) {
      const cleaned = stripRemoteCss(style)
      blockedRemoteCount += cleaned.blocked
      if (cleaned.blocked > 0) {
        if (cleaned.style === '') element.removeAttribute('style')
        else element.setAttribute('style', cleaned.style)
      }
    }
  }

  const stylesheet = stylesheetOf(html, allowRemote)
  blockedRemoteCount += stylesheet.blocked

  const host = document.createElement('div')
  host.append(fragment)
  return { html: host.innerHTML, css: stylesheet.css, blockedRemoteCount }
}

function stylesheetOf(html: string, allowRemote: boolean): { css: string; blocked: number } {
  const sheets = [...html.matchAll(STYLE_BLOCK)].map((match) => match[1] ?? '')
  if (sheets.length === 0) return { css: '', blocked: 0 }

  let css = sheets.join('\n').replace(CSS_IMPORT, '')

  let blocked = 0
  if (!allowRemote) {
    css = css.replace(CSS_REMOTE_DECLARATION, () => {
      blocked++
      return ''
    })
  }

  return { css: css.trim(), blocked }
}

function stripRemoteCss(style: string): { style: string; blocked: number } {
  let blocked = 0
  const kept = style
    .split(';')
    .filter((declaration) => {
      if (!CSS_REMOTE_URL.test(declaration)) return true
      blocked++
      return false
    })
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== '')

  return { style: kept.join('; '), blocked }
}
