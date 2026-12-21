import type { Editor } from '@tiptap/react'
import { expect, it, vi } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'
import { render, screen } from '@/test/render'

import { NoteField } from '../note-field'

async function open(markdown: string) {
  render(
    <NoteField label="Description" placeholder="" defaultValue={markdown} onChange={vi.fn()} />,
  )
  const box = await screen.findByRole('textbox', { name: 'Description' })
  return checkedEditor((box as HTMLElement & { editor: Editor }).editor)
}

it.each([
  ['a code block followed by a paragraph', '```\ncode\n```\n\ntail'],
  ['a table', '| A | B |\n| - | - |\n| x | y |'],
])('loads %s as a valid document', async (_shape, markdown) => {
  expect((await open(markdown)).state.doc.check()).toBeUndefined()
})
