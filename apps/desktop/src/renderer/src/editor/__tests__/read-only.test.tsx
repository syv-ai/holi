import { insertNewlineAndIndent } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it } from 'vitest'
import { plainTextExtensions } from '../extensions'

let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
})

it('locks a plain file too — a conflicted config is the common case', () => {
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  view = new EditorView({
    state: EditorState.create({
      doc: '{}\n',
      extensions: plainTextExtensions('.holi/settings/app.yaml', true),
    }),
    parent,
  })
  expect(insertNewlineAndIndent(view)).toBe(false)
  expect(view.state.doc.toString()).toBe('{}\n')
})
