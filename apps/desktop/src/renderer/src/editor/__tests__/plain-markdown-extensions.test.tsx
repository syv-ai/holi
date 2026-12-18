import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { plainMarkdownExtensions } from '../extensions'

let view: EditorView | null = null

function mount(doc: string): EditorView {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  view = new EditorView({
    state: EditorState.create({ doc, extensions: plainMarkdownExtensions() }),
    parent,
  })
  return view
}

afterEach(() => {
  view?.destroy()
  view = null
  document.body.innerHTML = ''
})

describe('plainMarkdownExtensions', () => {
  it('leaves a [[wiki link]] as literal text, with no chip', () => {
    const editor = mount('see [[projects/q2.md]] for the numbers')

    expect(editor.dom.querySelector('.cm-wikilink')).toBeNull()
    expect(editor.dom.textContent).toContain('[[projects/q2.md]]')
  })

  it('does not hide frontmatter — a mail beginning with --- is just a rule', () => {
    const editor = mount('---\ntitle: not frontmatter\n---\n\nHello.')

    expect(editor.dom.querySelector('.cm-frontmatter')).toBeNull()
    expect(editor.dom.textContent).toContain('title: not frontmatter')
  })

  it('holds the document it was given', () => {
    expect(mount('Hello.').state.doc.toString()).toBe('Hello.')
  })

  it('wraps long lines rather than scrolling sideways', () => {
    const editor = mount('x')

    expect(editor.dom.querySelector('.cm-lineWrapping')).not.toBeNull()
  })
})
