import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { createDocumentExtensions } from '../document-extensions'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function open(markdown: string) {
  editor = new Editor({
    extensions: createDocumentExtensions({
      folder: 'notes',
      placeholder: '',
      onOpenLink: () => undefined,
    }),
    content: markdown,
    contentType: 'markdown',
  })
  editor.state.doc.check()
  return editor
}

describe('mixed inline images', () => {
  it('keeps an image in a text paragraph schema-valid and round-trips its source', () => {
    const source = 'a ![alt](x.png) cap'
    open(source)

    expect(editor!.state.doc.firstChild?.type.name).toBe('paragraph')
    expect(editor!.state.doc.firstChild?.child(1).type.name).toBe('inlineDocumentImage')
    expect(checkedEditor(editor!).getMarkdown()).toBe(source)

    editor!.destroy()
    open(source)
    expect(checkedEditor(editor!).getMarkdown()).toBe(source)
  })

  it('keeps a standalone image as the existing block image', () => {
    open('![alt](x.png)')

    expect(editor!.state.doc.firstChild?.type.name).toBe('image')
    expect(checkedEditor(editor!).getMarkdown()).toBe('![alt](x.png)')
  })
})
