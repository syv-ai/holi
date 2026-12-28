import { escapeHtml } from '@holi/shared'
import { Marked } from 'marked'

export function richTextFits(text: string): boolean {
  if (text.length > 32_768) return false
  let delimiters = 0
  for (const char of text) {
    if ('*_~[]<>|`'.includes(char) && ++delimiters > 512) return false
  }
  return true
}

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
  if (richTextFits(markdown)) return renderer.parse(markdown, { async: false })
  const quote = markdown.indexOf('\n\n> ')
  const split = quote >= 0 && richTextFits(markdown.slice(0, quote)) ? quote + 2 : 0
  const intro = split ? renderer.parse(markdown.slice(0, split), { async: false }) : ''
  return (
    intro + '<div style="white-space: pre-wrap">' + escapeHtml(markdown.slice(split)) + '</div>'
  )
}
