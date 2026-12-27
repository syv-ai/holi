import { OrderedList } from '@tiptap/extension-list'
const baseTokenizer = OrderedList.config.markdownTokenizer

export const RichTextOrderedList = OrderedList.extend({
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
