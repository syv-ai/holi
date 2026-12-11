import { escapeHtml } from '@holi/shared'
import { Marked } from 'marked'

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
  return renderer.parse(markdown, { async: false })
}
