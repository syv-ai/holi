import { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { createDocumentExtensions } from '../document-extensions'

let editor: Editor | null = null
afterEach(() => editor?.destroy())

function roundTrip(markdown: string): string {
  editor = new Editor({
    extensions: createDocumentExtensions({
      folder: 'notes',
      placeholder: '',
      onOpenLink: () => undefined,
    }),
    content: markdown,
    contentType: 'markdown',
  })
  return checkedEditor(editor).getMarkdown()
}

describe('task item continuations', () => {
  it('keeps a plain paragraph separate from a following task', () => {
    const source = '- plain\n- [ ] task\n\n  second'
    const saved = roundTrip(source)
    expect(saved).toContain('- plain\n\n- [ ] task')
    const doc = editor!.state.doc
    expect(doc.childCount).toBe(2)
    expect(doc.firstChild?.textContent).toBe('plain')
    const task = doc.lastChild?.firstChild
    expect(task?.childCount).toBe(2)
    expect(task?.firstChild?.textContent).toBe('task')
    expect(task?.lastChild?.textContent).toBe('second')
  })

  it('keeps a nested continuation in its task paragraph', () => {
    const source = '- parent\n  - [ ] task\n    continuation'
    const saved = roundTrip(source)
    expect(saved).toBe(source)
    const task = editor!.state.doc.firstChild!.firstChild!.lastChild!.firstChild!
    expect(task.childCount).toBe(1)
    expect(task.firstChild?.textContent).toBe('task\ncontinuation')
  })

  it('keeps an unblanked continuation in its paragraph', () => {
    const source = '- [ ] t1\n  cont'
    expect(roundTrip(source)).toBe('- [ ] t1\n  cont')
    const task = editor!.state.doc.firstChild!.firstChild!
    expect(task.childCount).toBe(1)
    expect(task.firstChild?.textContent).toBe('t1\ncont')
    editor?.destroy()
    expect(roundTrip('- [ ] t1\n  cont')).toBe('- [ ] t1\n  cont')
  })

  it.each(['- [ ] a  \n  b\n\n  c', '- [ ] a<br>b\n\n  c'])(
    'keeps a hard break and following paragraph inside the task item: %s',
    (source) => {
      const saved = roundTrip(source)
      expect(saved).toContain('- [ ] a  \n  b')
      expect(saved).toContain('\n\n  c')
      const task = editor!.state.doc.firstChild!.firstChild!
      expect(task.childCount).toBe(2)
      expect(task.firstChild?.textContent).toBe('ab')
      expect(task.lastChild?.textContent).toBe('c')
      editor?.destroy()
      expect(roundTrip(saved)).toBe(saved)
    },
  )
})
