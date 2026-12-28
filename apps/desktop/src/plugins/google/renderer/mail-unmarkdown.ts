import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { richTextFits } from './mail-markdown'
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
  if (html.length > MAX_RICH_CONVERSION_LENGTH || html.split('<', 1025).length > 1024)
    return oversizedHtmlAsText(html)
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
  const template = document.createElement('template')
  template.innerHTML = html
  const walker = document.createTreeWalker(
    template.content,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode(node) {
        return /^(SCRIPT|STYLE|NOSCRIPT|IFRAME|OBJECT|TEXTAREA|SELECT|BUTTON|TITLE)$/i.test(
          node.nodeName,
        )
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT
      },
    },
  )
  const block =
    /^(P|DIV|TR|LI|H[1-6]|BLOCKQUOTE|PRE|HR|SECTION|ARTICLE|TABLE|UL|OL|ADDRESS|FIGURE|HEADER|FOOTER)$/
  const parts: string[] = []
  let node = walker.firstChild()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.textContent ?? '')
    else {
      const element = node as Element
      if (block.test(element.tagName) || element.tagName === 'BR') parts.push('\n')
      if (element.tagName === 'TH' || element.tagName === 'TD') parts.push('\t')
      if (element.tagName === 'A') {
        const href = element.getAttribute('href')?.trim()
        if (href && /^(https?:\/\/|mailto:)/i.test(href)) parts.push(href, ' ')
      }
      if (element.tagName === 'IMG') parts.push(element.getAttribute('alt') ?? '')
    }
    node = walker.firstChild()
    while (!node) {
      if (block.test(walker.currentNode.nodeName)) parts.push('\n')
      node = walker.nextSibling()
      if (!node && !walker.parentNode()) break
    }
  }
  const text = parts
    .join('')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!richTextFits(text)) return text
  return text
    .replace(/[\\`*_~[\]<>|&]/g, '\\$&')
    .replace(/^( {0,3}(?:\d+(?=[.)]))?)([#=+\-.)])/gm, '$1\\$2')
}

export function quoteAsMarkdown(text: string): string {
  if (text === '') return ''
  return text
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}
