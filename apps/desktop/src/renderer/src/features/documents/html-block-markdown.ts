import { Parser } from 'htmlparser2'
import type { Marked } from 'marked'

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'div',
  'dl',
  'fieldset',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'style',
  'table',
  'ul',
  'svg',
])
function takeElement(source: string): number | null {
  const leading = /^\s*/.exec(source)?.[0] ?? ''
  const tag = /^<([A-Za-z][\w:-]*)\b/.exec(source.slice(leading.length))
  if (!tag || !BLOCK_TAGS.has(tag[1]!.toLowerCase())) return null
  let depth = 0
  let end: number | null = null
  const parser = new Parser(
    {
      onopentag(name) {
        if (end !== null) return
        if (!depth && name.toLowerCase() !== tag[1]!.toLowerCase()) return
        depth++
      },
      onclosetag() {
        if (end !== null || !depth) return
        depth--
        if (!depth) end = parser.endIndex + 1
      },
    },
    { decodeEntities: false, recognizeSelfClosing: true },
  )
  const fence = /^(?: {0,3})(?:`{3,}|~{3,})/m.exec(source.slice(leading.length))
  parser.write(source.slice(leading.length, fence ? leading.length + fence.index : undefined))
  if (depth) return null
  parser.end()
  if (depth || end === null) return null
  return leading.length + end
}

export function installHtmlBlockMarkdown(marked: Marked) {
  marked.use({
    extensions: [
      {
        name: 'holiStaticHtmlBlock',
        level: 'block',
        tokenizer(source) {
          if (/^(?: {4}|\t)/.test(source) || /^\s*```/.test(source)) return
          const leading = /^\s*/.exec(source)?.[0] ?? ''
          const indentation = leading.slice(leading.lastIndexOf('\n') + 1)
          if (/^(?: {4}| {0,3}\t)/.test(indentation)) return
          const trimmed = source.slice(leading.length)
          const firstEnd = takeElement(trimmed)
          if (firstEnd === null) return
          let end: number = firstEnd
          while (end < trimmed.length) {
            const separator = /^\s*/.exec(trimmed.slice(end))?.[0] ?? ''
            if (/(?:^|\n)(?: {4}| {0,3}\t)[^\n]*$/.test(separator)) break
            const next = end + separator.length
            if (/^(?:```|<!--\s*holi:|<figure\b)/i.test(trimmed.slice(next))) break
            const fragmentEnd = takeElement(trimmed.slice(next))
            if (fragmentEnd === null) break
            end = next + fragmentEnd
          }
          const trailing = trimmed.slice(end)
          if (trailing && !/^\s*(?:\n|$)/.test(trailing)) return
          const horizontal = /^[ \t]*/.exec(trimmed.slice(end))?.[0] ?? ''
          const raw = leading + trimmed.slice(0, end) + horizontal
          const text = indentation + trimmed.slice(0, end) + horizontal
          return { type: 'html', block: true, raw, text, holiStatic: true } as never
        },
      },
    ],
  })
}
