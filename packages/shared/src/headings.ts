const ATX = /^ {0,3}(#{1,6})\s+(.*)$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const TRAILING_HASHES = /\s+#+\s*$/

interface AtxHeading {
  index: number
  hashes: string
  text: string
}

function* atxHeadings(lines: readonly string[], from = 0): Generator<AtxHeading> {
  let fence: string | null = null
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]!
    const fenced = FENCE.exec(line)
    if (fenced !== null) {
      const marker = fenced[1]![0]!
      if (fence === null) fence = marker
      else if (marker === fence) fence = null
      continue
    }
    if (fence !== null) continue

    const heading = ATX.exec(line)
    if (heading === null) continue
    yield { index: i, hashes: heading[1]!, text: heading[2]!.replace(TRAILING_HASHES, '').trim() }
  }
}

export function firstHeading(body: string): string | null {
  for (const { text } of atxHeadings(body.split('\n'))) {
    if (text !== '') return text
  }
  return null
}

export function setFirstHeading(body: string, title: string): string {
  const lines = body.split('\n')
  for (const { index, hashes, text } of atxHeadings(lines)) {
    if (text === '') continue
    lines[index] = `${hashes} ${title}`
    return lines.join('\n')
  }

  const rest = body.trim()
  return rest === '' ? `# ${title}\n` : `# ${title}\n\n${rest}\n`
}

const CODE_SPAN = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g
const NOT_IN_SLUG = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu

function renderedText(text: string): string {
  const parts: string[] = []
  let at = 0
  const inline = (raw: string): string =>
    raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<(?:https?:|mailto:)[^>\s]*>/gi, (url) => url.slice(1, -1))
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
      .replace(/(^|[^\p{L}\p{N}\\])(_{1,3})(?=\S)([\s\S]*?\S)\2(?![\p{L}\p{N}])/gu, '$1$3')
      .replace(/\\([!-/:-@[-`{-~])/g, '$1')
  for (const span of text.matchAll(CODE_SPAN)) {
    parts.push(inline(text.slice(at, span.index)), span[2]!.replace(/^ (.*) $/s, '$1'))
    at = span.index + span[0].length
  }
  parts.push(inline(text.slice(at)))
  return parts.join('')
}

export function headingSlug(text: string): string {
  return renderedTextSlug(renderedText(text.normalize('NFC').trim()))
}

function renderedTextSlug(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(NOT_IN_SLUG, '').replace(/ /g, '-')
}

export interface HeadingAnchor {
  line: number
  slug: string
}

function slugAllocator(reserved: readonly string[] = []) {
  const seen = new Map(reserved.map((slug) => [slug, 0]))
  return (base: string) => {
    let slug = base
    while (seen.has(slug)) {
      const n = seen.get(base)! + 1
      seen.set(base, n)
      slug = `${base}-${n}`
    }
    seen.set(slug, 0)
    return slug
  }
}

export function renderedHeadingAnchors(headings: readonly { id: string; text: string }[]) {
  const allocate = slugAllocator(
    headings.filter(({ id }) => id !== '').map(({ id }) => id.normalize('NFC')),
  )
  return headings.map(({ id, text }) => ({
    id,
    slug: id ? id.normalize('NFC') : allocate(renderedTextSlug(text.trim())),
  }))
}

export function headingAnchors(text: string): HeadingAnchor[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let from = 0
  if (lines[0] === '---') {
    const close = lines.findIndex((line, i) => i > 0 && line.startsWith('---'))
    if (close !== -1) from = close + 1
  }
  const allocate = slugAllocator()
  const anchors: HeadingAnchor[] = []
  for (const { index, text: words } of atxHeadings(lines, from)) {
    anchors.push({ line: index + 1, slug: allocate(headingSlug(words)) })
  }
  return anchors
}

export function findHeadingLine(text: string, heading: string): number | null {
  const anchors = headingAnchors(text)
  const exact = heading.normalize('NFC').trim()
  const words = headingSlug(heading)
  if (exact === '') return null
  const found =
    anchors.find((anchor) => anchor.slug === exact) ??
    anchors.find((anchor) => words !== '' && anchor.slug === words)
  return found?.line ?? null
}
