import { Marked, type TokenizerAndRendererExtension } from 'marked'
import {
  escapeHtml,
  parseWikiLinks,
  splitFrontmatter,
  wikiLinkDisplay,
  type WikiLinkMatch,
} from '@holi/shared'

interface WikiToken {
  type: 'wikiLink'
  raw: string
  embed: boolean
  link: WikiLinkMatch
}

const wikiLink: TokenizerAndRendererExtension = {
  name: 'wikiLink',
  level: 'inline',
  start: (src) => src.match(/!?\[\[/)?.index,
  tokenizer(src): WikiToken | undefined {
    const m = /^(!?)(\[\[[^\]\n]+\]\])/.exec(src)
    const link = m === null ? undefined : parseWikiLinks(m[2]!)[0]
    if (m === null || link === undefined) return undefined
    return { type: 'wikiLink', raw: m[0], embed: m[1] === '!', link }
  },
  renderer(token) {
    const { embed, link } = token as unknown as WikiToken
    const text = escapeHtml(wikiLinkDisplay(link))
    if (embed) return text
    return `<a href="#" data-holi-open="${escapeHtml(link.target)}">${text}</a>`
  },
}

const renderer = new Marked({
  gfm: true,
  breaks: false,
  extensions: [wikiLink],
  renderer: {
    html({ text }) {
      return escapeHtml(text)
    },
    image({ text }) {
      return escapeHtml(text)
    },
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens)
      if (!/^(https?:|mailto:)/i.test(href)) return text
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${text}</a>`
    },
  },
})

export function renderNote(markdown: string): string {
  let body = markdown
  try {
    body = splitFrontmatter(markdown).body
  } catch {}
  return renderer.parse(body, { async: false })
}
