import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { sanitizeMailHtml } from './mail-html'

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  emDelimiter: '_',
  bulletListMarker: '-',
})

turndown.use(gfm)

turndown.addRule('strikethrough', {
  filter: ['del', 's'],
  replacement: (content) => `~~${content}~~`,
})

function isDataTable(table: HTMLTableElement): boolean {
  const first = table.rows[0]
  if (first === undefined || first.cells.length === 0) return false
  return [...first.cells].every((cell) => cell.nodeName === 'TH')
}

function unwrapLayoutTables(root: HTMLElement): void {
  for (const table of root.querySelectorAll('table')) {
    if (isDataTable(table)) continue
    const replacement = root.ownerDocument.createElement('div')
    for (const row of table.rows) {
      for (const cell of row.cells) {
        const block = root.ownerDocument.createElement('div')
        block.append(...cell.childNodes)
        replacement.append(block)
      }
    }
    table.replaceWith(replacement)
  }
}

export function mailHtmlToMarkdown(html: string): string {
  const safe = sanitizeMailHtml(html, { allowRemoteContent: true })
  const host = document.createElement('div')
  host.innerHTML = safe.html
  unwrapLayoutTables(host)
  return turndown
    .turndown(host.innerHTML)
    .replace(/(?<![ \t])[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function quoteAsMarkdown(text: string): string {
  if (text === '') return ''
  return text
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}
