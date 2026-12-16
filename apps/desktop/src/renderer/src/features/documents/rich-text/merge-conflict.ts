import { Node } from '@tiptap/react'

export const MergeConflict = Node.create({
  name: 'mergeConflict',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  isolating: true,
  parseHTML() {
    return [{ tag: 'pre[data-holi-merge-conflict]' }]
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'pre',
      {
        ...HTMLAttributes,
        'data-holi-merge-conflict': '',
        'aria-label': 'Unresolved conflict',
        class:
          'whitespace-pre-wrap rounded-md border border-destructive/40 bg-destructive/5 p-3 text-destructive',
      },
      0,
    ]
  },
  renderMarkdown(node) {
    return node.content?.map((part) => part.text ?? '').join('') ?? ''
  },
})
