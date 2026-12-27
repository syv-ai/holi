import { OrderedList } from '@tiptap/extension-list'
const baseTokenizer = OrderedList.config.markdownTokenizer

export const RichTextOrderedList = OrderedList.extend({
  addAttributes() {
    return { ...this.parent?.(), delimiter: { default: '.', rendered: false } }
  },
  parseMarkdown(token, helpers) {
    if (token.type !== 'list' || !token.ordered || token.typeMarker)
      return this.parent?.(token, helpers) ?? []
    const start = token.start ?? 1
    const items = token.items ?? []
    const content = helpers.parseChildren(items)
    content.forEach((item, index) => {
      const checked = items[index]?.checked
      const paragraph = item.content?.[0]
      if (typeof checked === 'boolean' && paragraph?.type === 'paragraph') {
        paragraph.content = [
          { type: 'text', text: checked ? '[x] ' : '[ ] ' },
          ...(paragraph.content ?? []),
        ]
      }
      const marker = /^\s*(\d+)[.)]/.exec(items[index]?.raw ?? '')
      if (marker && Number(marker[1]) !== start + index)
        item.attrs = { ...item.attrs, sourceNumber: Number(marker[1]) }
    })
    return {
      type: 'orderedList',
      attrs: { start, delimiter: /^\s*\d+\)/.test(token.raw ?? '') ? ')' : '.' },
      content,
    }
  },
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    tokenize(source, tokens, lexer) {
      if (/^ {0,3}\d+[.)]\s/.test(source)) return undefined
      return baseTokenizer?.tokenize?.(source, tokens, lexer)
    },
  },
})
