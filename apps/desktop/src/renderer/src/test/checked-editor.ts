import type { Editor } from '@tiptap/react'
import { afterEach } from 'vitest'

const checked = new WeakSet<Editor>()
const validationFailures: unknown[] = []

afterEach(() => {
  const failures = validationFailures.splice(0)
  if (failures.length > 0) throw new AggregateError(failures, 'Editor document validation failed')
})

export function checkedEditor(editor: Editor): Editor {
  try {
    editor.state.doc.check()
  } catch (error) {
    editor.destroy()
    throw error
  }
  if (checked.has(editor)) return editor
  checked.add(editor)
  editor.on('transaction', () => {
    try {
      editor.state.doc.check()
    } catch (error) {
      validationFailures.push(error)
    }
  })
  return editor
}
