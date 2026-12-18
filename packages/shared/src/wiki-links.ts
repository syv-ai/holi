const WIKI_LINK_BODY = '\\[\\[([^\\]\\n]+)\\]\\]'

export function wikiLinkRegex(): RegExp {
  return new RegExp(WIKI_LINK_BODY, 'g')
}

export interface WikiLinkMatch {
  raw: string
  target: string
  label: string | undefined
  start: number
  end: number
}

export function parseWikiLinks(text: string): WikiLinkMatch[] {
  const re = wikiLinkRegex()
  const out: WikiLinkMatch[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const body = m[1]?.trim()
    if (!body) continue
    const pipe = body.indexOf('|')
    const target = (pipe >= 0 ? body.slice(0, pipe) : body).trim()
    const label = pipe >= 0 ? body.slice(pipe + 1).trim() || undefined : undefined
    if (!target) continue
    out.push({ raw: m[0], target, label, start: m.index, end: m.index + m[0].length })
  }
  return out
}

export function formatWikiLink(target: string, label?: string): string {
  return label ? `[[${target}|${label}]]` : `[[${target}]]`
}

export function wikiLinkDisplay(link: WikiLinkMatch): string {
  if (link.label) return link.label
  const base = link.target.split('/').at(-1) ?? link.target
  return base.replace(/\.md$/i, '')
}

export function wikiLinkChipText(link: WikiLinkMatch): string {
  return link.label ?? link.target.replace(/\.md$/i, '')
}

export function wikiLinksToText(text: string): string {
  const links = parseWikiLinks(text)
  if (links.length === 0) return text
  let out = ''
  let cursor = 0
  for (const link of links) {
    out += text.slice(cursor, link.start) + wikiLinkDisplay(link)
    cursor = link.end
  }
  return out + text.slice(cursor)
}

export function rewriteWikiLinksLosslessly(
  text: string,
  fromPath: string,
  toPath: string,
): { text: string; count: number } {
  const links = parseWikiLinks(text)
  const replacements = links
    .filter((link) => link.target === fromPath)
    .map((link) => {
      const body = link.raw.slice(2, -2)
      const pipe = body.indexOf('|')
      const rawTarget = pipe < 0 ? body : body.slice(0, pipe)
      const leadingWhitespace = rawTarget.length - rawTarget.trimStart().length
      const trailingWhitespace = rawTarget.length - rawTarget.trimEnd().length
      const start = link.start + 2 + leadingWhitespace
      const end = link.start + 2 + rawTarget.length - trailingWhitespace
      return { start, end }
    })

  if (replacements.length === 0) return { text, count: 0 }

  let result = ''
  let cursor = 0
  for (const replacement of replacements) {
    result += text.slice(cursor, replacement.start) + toPath
    cursor = replacement.end
  }
  return { text: result + text.slice(cursor), count: replacements.length }
}

export function rewriteWikiLinks(
  text: string,
  fromPath: string,
  toPath: string,
): { text: string; count: number } {
  const links = parseWikiLinks(text)
  let out = ''
  let cursor = 0
  let count = 0
  for (const link of links) {
    if (link.target !== fromPath) continue
    out += text.slice(cursor, link.start) + formatWikiLink(toPath, link.label)
    cursor = link.end
    count += 1
  }
  if (count === 0) return { text, count: 0 }
  return { text: out + text.slice(cursor), count }
}

export function rewriteWikiLinksMulti(
  text: string,
  moves: Map<string, string>,
): { text: string; count: number } {
  const links = parseWikiLinks(text)
  let out = ''
  let cursor = 0
  let count = 0
  for (const link of links) {
    const to = moves.get(link.target)
    if (to === undefined) continue
    out += text.slice(cursor, link.start) + formatWikiLink(to, link.label)
    cursor = link.end
    count += 1
  }
  return count === 0 ? { text, count: 0 } : { text: out + text.slice(cursor), count }
}
