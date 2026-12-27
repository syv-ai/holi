import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { createDocumentExtensions } from '../document-extensions'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function blockShape(markdown: string): string[] {
  editor = new Editor({
    extensions: createDocumentExtensions({
      folder: 'notes',
      placeholder: '',
      onOpenLink: () => undefined,
    }),
    content: markdown,
    contentType: 'markdown',
  })
  const shape: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name !== 'orderedList' && node.type.name !== 'bulletList') return
    const items: string[] = []
    node.forEach((item) => {
      const blocks: string[] = []
      item.forEach((block) => blocks.push(block.type.name))
      items.push(blocks.join(','))
    })
    shape.push(`${node.type.name}[${items.join(';')}]`)
  })
  return shape
}

describe('ordered list parsing', () => {
  it.each([
    ['html', '1. a\n   <div>\n   html\n   </div>', ['orderedList[paragraph,htmlBlock]']],
    ['first code block', '1. ```\n   code\n   ```', ['orderedList[paragraph,codeBlock]']],
    ['first quote', '1. > a', ['orderedList[paragraph,blockquote]']],
    ['roman marker', 'i. roman', ['orderedList[paragraph]']],
    ['alpha marker', 'a. alpha', ['orderedList[paragraph]']],
    [
      'mixed nested lists and continuation',
      '1. a\n   - b\n     1. c\n        d',
      [
        'orderedList[paragraph,bulletList]',
        'bulletList[paragraph,orderedList]',
        'orderedList[paragraph]',
      ],
    ],
  ])('loads %s into the expected list blocks', (_name, markdown, expected) => {
    expect(blockShape(markdown)).toEqual(expected)
  })
})
