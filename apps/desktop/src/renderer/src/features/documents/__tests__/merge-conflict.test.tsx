import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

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
  return editor
}

describe('merge conflict markdown', () => {
  it('round-trips conflict markers and markdown alternatives literally', () => {
    const source =
      'Before\n\n<<<<<<< local\n| A | B |\n| - | - |\n| x | y |\n=======\n- first\n- second\n||||||| base\nbase text\n>>>>>>> incoming\n\nAfter'
    const instance = open(source)
    expect(instance.getMarkdown()).toBe(source)
    expect(
      instance.view.dom.querySelector('pre[data-holi-merge-conflict]')?.getAttribute('aria-label'),
    ).toBe('Unresolved conflict')
    expect(instance.state.doc.content.content.map((node) => node.type.name)).toContain(
      'mergeConflict',
    )
    instance.destroy()
    editor = new Editor({
      extensions: createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      content: instance.getMarkdown(),
      contentType: 'markdown',
    })
    expect(editor.getMarkdown()).toBe(source)
  })

  it('saves edited conflict text and leaves ordinary markdown unaffected', () => {
    const source = '<<<<<<< local\nold\n=======\nincoming\n>>>>>>> incoming'
    const instance = open(source)
    const conflict = instance.state.doc.firstChild!
    instance.commands.insertContentAt({ from: 2, to: conflict.nodeSize - 1 }, 'edited')
    expect(instance.getMarkdown()).toContain('edited')
    expect(instance.getMarkdown()).not.toContain('old')
    instance.destroy()
    editor = new Editor({
      extensions: createDocumentExtensions({
        folder: 'notes',
        placeholder: '',
        onOpenLink: () => undefined,
      }),
      content: 'A **normal** paragraph.',
      contentType: 'markdown',
    })
    expect(editor.getMarkdown()).toBe('A **normal** paragraph.')
  })
})
