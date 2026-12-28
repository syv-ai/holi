import { escapeHtml } from '@holi/shared'
import { Marked } from 'marked'

const MAX_MARKDOWN_PARSE_LENGTH = 16_384

const renderer = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text)
    },
  },
})

export function renderMailMarkdown(markdown: string): string {
  if (markdown.length > MAX_MARKDOWN_PARSE_LENGTH) return `<p>${escapeHtml(markdown)}</p>`
  return renderer.parse(markdown, { async: false })
}
