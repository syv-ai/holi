import { useEffect, useState } from 'react'
import postcss, { type Declaration } from 'postcss'
import valueParser from 'postcss-value-parser'

export interface MailPalette {
  background: string
  foreground: string
  muted: string
  border: string
  link: string
  scheme: 'light' | 'dark'
}

const TOKENS: Record<Exclude<keyof MailPalette, 'scheme'>, string> = {
  background: '--card',
  foreground: '--card-foreground',
  muted: '--muted-foreground',
  border: '--border',
  link: '--primary',
}

const PAPER: MailPalette = {
  background: '#ffffff',
  foreground: '#1a1a1a',
  muted: '#666666',
  border: '#d4d4d4',
  link: '#0b57d0',
  scheme: 'light',
}

const DARK: MailPalette = {
  background: '#121212',
  foreground: '#f5f5f5',
  muted: '#a3a3a3',
  border: '#3f3f46',
  link: '#8ab4f8',
  scheme: 'dark',
}

/** @public */
export function bringsOwnDesign(html: string): boolean {
  return (
    /(?:^|[\s;"'{])(?=[a-z-]*(?:color|background))[a-z-]+\s*:/i.test(html) ||
    /<font\b/i.test(html) ||
    /\sbgcolor\s*=/i.test(html) ||
    /<img\b/i.test(html)
  )
}

export function canvasFor(html: string, themed: MailPalette): MailPalette {
  return themed.scheme === 'dark' || !bringsOwnDesign(html) ? themed : PAPER
}

function safeCssValue(value: string): string {
  return value.trim().replace(/[^\w\s#(),./%-]/g, '')
}

function safeStylesheet(css: string): string {
  return css.replace(/<\/+/g, '')
}

/** @public */
export function readMailPalette(root: HTMLElement = document.documentElement): MailPalette {
  const computed = getComputedStyle(root)
  const scheme = root.dataset.theme === 'light' ? 'light' : 'dark'
  const fallback = scheme === 'light' ? PAPER : DARK
  const read = (token: string, fallbackValue: string): string => {
    const value = safeCssValue(computed.getPropertyValue(token))
    return value === '' ? fallbackValue : value
  }
  return {
    background: read(TOKENS.background, fallback.background),
    foreground: read(TOKENS.foreground, fallback.foreground),
    muted: read(TOKENS.muted, fallback.muted),
    border: read(TOKENS.border, fallback.border),
    link: read(TOKENS.link, fallback.link),
    scheme,
  }
}

function same(a: MailPalette, b: MailPalette): boolean {
  return (Object.keys(a) as (keyof MailPalette)[]).every((key) => a[key] === b[key])
}

export function useMailPalette(): MailPalette {
  const [palette, setPalette] = useState(readMailPalette)

  useEffect(() => {
    const update = () =>
      setPalette((previous) => {
        const next = readMailPalette()
        return same(previous, next) ? previous : next
      })
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'data-theme'],
    })
    update()
    return () => observer.disconnect()
  }, [])

  return palette
}

export interface MailFrameOptions {
  html: string
  css?: string
  palette: MailPalette
  allowRemoteContent: boolean
}

export function mailFrameDocument({
  html,
  css = '',
  palette,
  allowRemoteContent,
}: MailFrameOptions): string {
  const imgSrc = allowRemoteContent ? 'img-src data: https: http:' : 'img-src data:'
  const csp = [
    "default-src 'none'",
    imgSrc,
    "style-src 'unsafe-inline'",
    "form-action 'none'",
  ].join('; ')

  const content = palette.scheme === 'dark' ? normalizeDarkMail(html, css) : { html, css }

  const sheets = [
    defaults(palette),
    content.css === '' ? '' : safeStylesheet(content.css),
    INVARIANTS,
  ]
    .filter((sheet) => sheet !== '')
    .map((sheet) => `<style>${sheet}</style>`)
    .join('\n')

  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
${sheets}
</head><body>${content.html}</body></html>`
}

function normalizeDarkMail(html: string, css: string): { html: string; css: string } {
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const normalized = new Map<string, string>()
  let remaining = 32_768
  for (const element of parsed.body.querySelectorAll('body, body *')) {
    for (const attribute of ['color', 'bgcolor', 'text', 'link', 'vlink', 'alink']) {
      element.removeAttribute(attribute)
    }
    const inline = element.getAttribute('style')
    if (inline !== null) {
      let style = normalized.get(inline)
      if (style === undefined && inline.length <= remaining && normalized.size < 512) {
        remaining -= inline.length
        style = normalizeDeclarations(`x{${inline}}`)
        normalized.set(inline, style)
      }
      if (style) element.setAttribute('style', style)
      else element.removeAttribute('style')
    }
  }

  return {
    html: parsed.body.innerHTML,
    css: css.length <= remaining ? stripStylesheetPaint(css) : '',
  }
}

const BACKGROUND_LAYOUT_WORDS = new Set([
  'left',
  'right',
  'top',
  'bottom',
  'center',
  'cover',
  'contain',
  'repeat',
  'no-repeat',
  'repeat-x',
  'repeat-y',
  'space',
  'round',
  'local',
  'fixed',
  'scroll',
  'border-box',
  'padding-box',
  'content-box',
  'text',
  'none',
])

function normalizeDeclarations(css: string): string {
  try {
    const root = postcss.parse(css)
    root.walkDecls((declaration) => normalizeDeclaration(declaration))
    const rule = root.first
    return rule?.type === 'rule' ? (rule.nodes?.map((node) => node.toString()).join(';') ?? '') : ''
  } catch {
    return ''
  }
}

function decodeCssIdentifier(identifier: string): string {
  return identifier.replace(
    /\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\r\f ])?|\\([^\n\r\f])/g,
    (_match, hex: string | undefined, escaped: string | undefined) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16)
        return String.fromCodePoint(
          codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)
            ? 0xfffd
            : codePoint,
        )
      }
      return escaped ?? ''
    },
  )
}

type BackgroundToken = {
  type: valueParser.Node['type']
  value: string
  nodes: valueParser.Node[]
}

function backgroundTokens(nodes: valueParser.Node[]): BackgroundToken[] {
  const tokens: BackgroundToken[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    const previous = tokens.at(-1)
    const next = nodes[index + 1]
    if (
      previous?.type === 'word' &&
      /(?<!\\)(?:\\\\)*\\[0-9a-f]{1,6}$/i.test(previous.nodes.at(-1)!.value) &&
      node.type === 'space' &&
      /^(?:\r\n|[\t\n\r\f ])$/.test(node.value) &&
      (next?.type === 'word' || next?.type === 'function')
    ) {
      previous.nodes.push(node, next)
      previous.value += node.value + next.value
      previous.type = next.type
      index += 1
      continue
    }
    tokens.push({ type: node.type, value: node.value, nodes: [node] })
  }
  return tokens
}

function preserveEscapedImportant(declaration: Declaration): void {
  const parsed = valueParser(declaration.value)
  const nodes = parsed.nodes.flatMap((node): valueParser.Node[] => {
    if (node.type !== 'word') return [node]
    let escaped = false
    for (let index = 0; index < node.value.length; index += 1) {
      const character = node.value[index]
      if (character === '!' && !escaped && index > 0) {
        return [
          { ...node, value: node.value.slice(0, index) },
          { ...node, value: node.value.slice(index) },
        ]
      }
      escaped = character === '\\' && !escaped
    }
    return [node]
  })
  const isTrivia = (node: valueParser.Node) => node.type === 'space' || node.type === 'comment'
  let end = nodes.length - 1
  while (end >= 0 && isTrivia(nodes[end]!)) end -= 1
  const priority = backgroundTokens(nodes.slice(0, end + 1)).at(-1)
  if (priority?.type !== 'word') return
  const decoded = decodeCssIdentifier(priority.value).toLowerCase()
  const priorityStart = nodes.indexOf(priority.nodes[0]!)
  if (decoded === '!important') {
    nodes.splice(priorityStart, priority.nodes.length)
  } else {
    if (decoded !== 'important') return
    let bang = priorityStart - 1
    while (bang >= 0 && isTrivia(nodes[bang]!)) bang -= 1
    if (nodes[bang]?.type !== 'word' || nodes[bang]?.value !== '!') return
    nodes.splice(bang, nodes.indexOf(priority.nodes.at(-1)!) - bang + 1)
  }
  declaration.value = valueParser.stringify(nodes).trimEnd()
  declaration.important = true
}

function normalizeDeclaration(declaration: Declaration): void {
  preserveEscapedImportant(declaration)
  const property = decodeCssIdentifier(declaration.prop).toLowerCase()
  if (property === 'color' || property.endsWith('-color')) {
    declaration.remove()
  } else if (property === 'background') {
    const layers: valueParser.Node[][] = [[]]
    for (const node of valueParser(declaration.value).nodes) {
      if (node.type === 'div' && node.value === ',') layers.push([])
      else layers[layers.length - 1]!.push(node)
    }
    declaration.value = layers
      .map((nodes) => {
        const tokens = backgroundTokens(nodes)
        const kept = tokens
          .filter((token) => {
            if (token.type === 'function')
              return ['url', 'calc', 'min', 'max', 'clamp', 'env'].includes(
                decodeCssIdentifier(token.value).toLowerCase(),
              )
            if (token.type !== 'word') return token.type === 'div' || token.type === 'space'
            const identifier = decodeCssIdentifier(token.value).toLowerCase()
            return (
              BACKGROUND_LAYOUT_WORDS.has(identifier) ||
              /^[-+]?(?:\d*\.)?\d+(?:%|[a-z]+)?$/i.test(identifier)
            )
          })
          .flatMap((token) => token.nodes)
        const hadGradient = tokens.some(
          (token) =>
            token.type === 'function' &&
            decodeCssIdentifier(token.value).toLowerCase().endsWith('-gradient'),
        )
        const hasUrl = backgroundTokens(kept).some(
          (token) =>
            token.type === 'function' && decodeCssIdentifier(token.value).toLowerCase() === 'url',
        )
        if (hadGradient && !hasUrl) kept.unshift(valueParser('none').nodes[0]!)
        const layer = valueParser.stringify(kept).trim()
        return layer || 'none'
      })
      .join(', ')
    if (declaration.value === '') declaration.remove()
  } else if (property === 'background-image') {
    const layers: valueParser.Node[][] = [[]]
    for (const node of valueParser(declaration.value).nodes) {
      if (node.type === 'div' && node.value === ',') layers.push([])
      else layers[layers.length - 1]!.push(node)
    }
    declaration.value = layers
      .map((nodes) => {
        const images = backgroundTokens(nodes).flatMap((token): valueParser.Node[] => {
          if (token.type !== 'function') return []
          if (decodeCssIdentifier(token.value).toLowerCase() === 'url') return token.nodes
          if (decodeCssIdentifier(token.value).toLowerCase().endsWith('-gradient'))
            return [valueParser('none').nodes[0]!]
          return []
        })
        return images.length === 0 ? 'none' : valueParser.stringify(images)
      })
      .join(', ')
    if (declaration.value === '') declaration.remove()
  }
}

function stripStylesheetPaint(css: string): string {
  try {
    const root = postcss.parse(safeStylesheet(css))
    root.walkDecls(normalizeDeclaration)
    return root.toString()
  } catch {
    return ''
  }
}

function defaults(palette: MailPalette): string {
  return `
html { color-scheme: ${palette.scheme}; }
body {
  margin: 0; padding: 12px;
  background: ${palette.background}; color: ${palette.foreground};
  font: 13px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
  overflow-wrap: break-word;
}
img { max-width: 100%; height: auto; }
table { max-width: 100%; }
a { color: ${palette.link}; }
blockquote {
  margin: 0.5em 0; padding-left: 0.75em;
  border-left: 2px solid ${palette.border}; color: ${palette.muted};
}
`
}

const INVARIANTS = `
html { overflow-y: hidden; }
body { overflow-x: auto; }
`

export function openableLink(href: string | null): string | null {
  if (href === null) return null
  return /^\s*(https?|mailto):/i.test(href) ? href.trim() : null
}
