import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { sanitizeMailHtml } from './mail-html'

const MAX_RICH_CONVERSION_LENGTH = 32_768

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
  if (html.length > MAX_RICH_CONVERSION_LENGTH) return oversizedHtmlAsText(html)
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

function oversizedHtmlAsText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const parts: string[] = []
  let node = walker.nextNode()
  while (node !== null) {
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.textContent ?? '')
    else if (node instanceof HTMLElement && ['TD', 'TH'].includes(node.tagName)) parts.push('\t')
    else if (node instanceof HTMLElement && ['P', 'DIV', 'TR', 'BR'].includes(node.tagName))
      parts.push('\n')
    node = walker.nextNode()
  }
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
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
