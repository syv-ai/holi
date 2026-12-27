import { getListMarker, ListItem } from '@tiptap/extension-list'

export const RichTextListItem = ListItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      sourceNumber: { default: null, rendered: false, keepOnSplit: false },
      blankAfter: { default: false, rendered: false, keepOnSplit: false },
    }
  },
  parseMarkdown(token, helpers) {
    const parsed = this.parent?.(token, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.type !== 'listItem') return parsed
    const content = parsed.content ?? []
    if (content[0]?.type !== 'paragraph') content.unshift({ type: 'paragraph' })
    return { ...parsed, content, attrs: { blankAfter: /\n\s*\n$/.test(token.raw ?? '') } }
  },
  renderMarkdown(node, helpers, context) {
    const attrs = context?.meta?.parentAttrs
    const index = context?.index ?? 0
    const marker =
      context?.parentType === 'orderedList'
        ? getListMarker(
            attrs?.type,
            (node.attrs?.sourceNumber ?? (attrs?.start ?? 1) + index) - 1,
            attrs?.delimiter === ')' ? ') ' : '. ',
          )
        : '- '
    const blocks = node.content ?? []
    const lines: string[] = []
    blocks.forEach((block, i) => {
      if (i === 0 && !block.content?.length && blocks.length > 1 && blocks[1]?.type !== 'paragraph')
        return
      let text = helpers.renderChild?.(block, i) ?? helpers.renderChildren([block])
      if (block.type === 'paragraph')
        text = text
          .replace(/^([-+*])(?=\s)/gm, '\\$1')
          .replace(/^(\d{1,9})([.)])(?=\s)/gm, '$1\\$2')
      if (block.type === 'horizontalRule' && !lines.length && marker === '- ') text = '***'
      if (
        lines.length &&
        blocks[i - 1]?.type !== 'heading' &&
        ['paragraph', 'horizontalRule', 'image'].includes(block.type ?? '')
      )
        lines.push('')
      lines.push(...text.split('\n'))
    })
    const indent = ' '.repeat(marker.length)
    if (context?.parentType === 'orderedList' && lines[0])
      lines[0] = lines[0].replace(/^\\\[([ xX])\\\] /, '[$1] ')
    const body = lines.map((line, i) => (i && line ? indent + line : line)).join('\n')
    return marker + body + (node.attrs?.blankAfter ? '\n' : '')
  },
})
