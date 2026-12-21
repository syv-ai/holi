import { Text } from '@tiptap/extension-text'

export const RichTextText = Text.extend({
  parseMarkdown(token, helpers) {
    if (!Array.isArray(token.tokens)) return this.parent?.(token, helpers) ?? []
    return helpers.parseChildren([{ ...token, type: 'paragraph' }])
  },
})
