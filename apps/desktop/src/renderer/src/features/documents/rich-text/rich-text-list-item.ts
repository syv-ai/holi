import { ListItem } from '@tiptap/extension-list'

export const RichTextListItem = ListItem.extend({
  parseMarkdown(token, helpers) {
    const parsed = this.parent?.(token, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed)) return parsed
    if (parsed.type !== 'listItem') return parsed
    const content = parsed.content ?? []
    if (content[0]?.type === 'paragraph') return parsed
    return { ...parsed, content: [{ type: 'paragraph', content: [] }, ...content] }
  },
})
