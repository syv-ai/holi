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

it('keeps fenced examples inside code blocks when saving', async () => {
  const markdown = '````md\n~~~md\n```ts\nconst value = 1\n```\n~~~\n````'
  const editor = await open(markdown)
  const saved = editor.getMarkdown()
  expect(saved).toContain('const value = 1')
  expect(saved).toContain('```ts')
  expect(saved).toContain('~~~md')
  expect(saved.match(/^`{4} md$/m)).toHaveLength(1)
  expect(saved).toMatch(/^```` md\n[\s\S]*\n````\n*$/)
})

it.each([
  ['a code block followed by a paragraph', '```\ncode\n```\n\ntail', ['codeBlock', 'paragraph']],
  ['a table', '| A | B |\n| - | - |\n| x | y |', ['table', 'paragraph']],
])('loads %s without dropping content', async (_shape, markdown, expectedTypes) => {
  const editor = await open(markdown)
  const blockTypes: string[] = []
  editor.state.doc.forEach((node) => blockTypes.push(node.type.name))
  expect(blockTypes).toEqual(expectedTypes)
  expect(editor.state.doc.textContent).toContain(_shape === 'a table' ? 'x' : 'code')
  expect(editor.state.doc.textContent).toContain(_shape === 'a table' ? 'y' : 'tail')
  if (_shape === 'a table') expect(editor.getMarkdown()).toContain('| x')
})
