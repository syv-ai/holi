import { fileKind, parseWikiLinks, resolveImageRef } from '@holi/shared'
import { GFM, parser } from '@lezer/markdown'
import { commentSafeString } from './mermaid'

export type LoadImage = (vaultPath: string) => Promise<Uint8Array>

const FORMATS: Record<string, string> = {
  png: 'png',
  jpg: 'jpg',
  jpeg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  svg: 'svg',
}

interface Found {
  from: number
  to: number
  alt: string
  source: 'markdown' | 'wiki'
  target: { kind: 'vault'; path: string } | { kind: 'external'; url: string }
}

const markdownParser = parser.configure(GFM)

const VERBATIM = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'CommentBlock',
  'Comment',
  'HTMLBlock',
  'HTMLTag',
])

const labelKey = (label: string): string =>
  label
    .replace(/^\[|\]$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()

function decode(target: string): string {
  try {
    return decodeURIComponent(target)
  } catch {
    return target
  }
}

const destination = (url: string): string => decode(url.replace(/^<(.*)>$/, '$1'))

function findImages(markdown: string, notePath: string): Found[] {
  const tree = markdownParser.parse(markdown)
  const verbatim: [number, number][] = []
  const definitions = new Map<string, string>()
  const images: { from: number; to: number; alt: string; url?: string; label?: string }[] = []
  tree.iterate({
    enter: (node) => {
      if (VERBATIM.has(node.name)) {
        verbatim.push([node.from, node.to])
        return false
      }
      if (node.name === 'LinkReference') {
        const label = node.node.getChild('LinkLabel')
        const url = node.node.getChild('URL')
        if (label !== null && url !== null) {
          const key = labelKey(markdown.slice(label.from, label.to))
          if (!definitions.has(key)) definitions.set(key, markdown.slice(url.from, url.to))
        }
        return false
      }
      if (node.name !== 'Image') return
      let altEnd = node.to
      let url: string | undefined
      let label: string | undefined
      for (let c = node.node.firstChild; c !== null; c = c.nextSibling) {
        const text = markdown.slice(c.from, c.to)
        if (c.name === 'LinkMark' && text === ']' && url === undefined && label === undefined)
          altEnd = c.from
        else if (c.name === 'URL') url = text
        else if (c.name === 'LinkLabel') label = text
      }
      const alt = markdown.slice(node.from + 2, altEnd).trim()
      images.push({
        from: node.from,
        to: node.to,
        alt,
        ...(url === undefined ? {} : { url }),
        ...(label === undefined ? {} : { label }),
      })
      return false
    },
  })

  const found: Found[] = []
  for (const image of images) {
    const url =
      image.url ??
      definitions.get(
        labelKey(image.label === undefined || image.label === '[]' ? image.alt : image.label),
      )
    if (url === undefined) continue
    found.push({
      from: image.from,
      to: image.to,
      alt: image.alt,
      source: 'markdown',
      target: resolveImageRef(notePath, destination(url)),
    })
  }
  const inVerbatim = (at: number): boolean => verbatim.some(([from, to]) => at >= from && at < to)
  for (const link of parseWikiLinks(markdown)) {
    if (fileKind(link.target) !== 'image' || inVerbatim(link.start)) continue
    const from = markdown[link.start - 1] === '!' ? link.start - 1 : link.start
    if (found.some((f) => from < f.to && link.end > f.from)) continue
    found.push({
      from,
      to: link.end,
      alt: link.label ?? link.target,
      source: 'wiki',
      target: { kind: 'vault', path: link.target },
    })
  }
  return found.sort((a, b) => a.from - b.from)
}

function unusable(bytes: Uint8Array, format: string): string | null {
  const starts = (sig: number[], at = 0): boolean => sig.every((b, i) => bytes[at + i] === b)
  const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0))
  const ok: Record<string, () => boolean> = {
    png: () => starts([0x89, 0x50, 0x4e, 0x47]),
    jpg: () => starts([0xff, 0xd8, 0xff]),
    gif: () => starts(ascii('GIF8')),
    webp: () => starts(ascii('RIFF')) && starts(ascii('WEBP'), 8),
    svg: () => /<svg[\s>]/.test(new TextDecoder().decode(bytes)),
  }
  if (!ok[format]!()) return `is not a ${format === 'jpg' ? 'jpeg' : format} file`
  if (format === 'svg') {
    const svg = new TextDecoder().decode(bytes)
    for (const m of svg.matchAll(/(?:xlink:)?href\s*=\s*["']\s*([^"'\s]*)/g)) {
      if (!/^(#|data:)/i.test(m[1]!)) return 'is an SVG that links to another file'
    }
  }
  return null
}

function imageTypst(bytes: Uint8Array, format: string, alt: string): string {
  const altArg = alt === '' ? '' : `, alt: ${commentSafeString(alt)}`
  return `#image(bytes((${bytes.join(',')})), format: "${format}"${altArg})`
}

export function hasSingleMarkdownImage(markdown: string, from: number, to: number): boolean {
  const images = findImages(markdown, '').filter(
    (image) => image.source === 'markdown' && image.from >= from && image.to <= to,
  )
  if (images.length !== 1) return false
  const image = images[0]!
  return (
    markdown.slice(from, image.from).trim() === '' && markdown.slice(image.to, to).trim() === ''
  )
}

export async function inlineImages(
  markdown: string,
  notePath: string,
  load: LoadImage,
  generatedImage: (typst: string, from: number) => string = (typst) => `<!--raw-typst ${typst}-->`,
): Promise<{ markdown: string; warnings: string[] }> {
  const images = findImages(markdown, notePath)
  if (images.length === 0) return { markdown, warnings: [] }

  const warnings: string[] = []
  let out = ''
  let at = 0
  for (const image of images) {
    out += markdown.slice(at, image.from)
    at = image.to
    const line = markdown.slice(0, image.from).split('\n').length
    const leftOut = (why: string): void => {
      warnings.push(`The image on line ${line} is left out: ${why}`)
      out += image.alt
    }
    if (image.target.kind === 'external') {
      leftOut(`${image.target.url} is a web address, and a PDF only takes images from the vault`)
      continue
    }
    const path = image.target.path
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    const format = FORMATS[ext]
    if (format === undefined) {
      leftOut(`${path} is not an image Typst can read (png, jpg, gif, webp or svg)`)
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = await load(path)
    } catch (err) {
      leftOut(`${path}: ${(err as Error).message}`)
      continue
    }
    const why = unusable(bytes, format)
    if (why === null) out += generatedImage(imageTypst(bytes, format, image.alt), image.from)
    else leftOut(`${path} ${why}`)
  }
  return { markdown: out + markdown.slice(at), warnings }
}
