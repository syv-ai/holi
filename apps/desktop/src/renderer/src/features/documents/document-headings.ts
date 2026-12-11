import { headingAnchors, headingSlug } from '@holi/shared'
import type { Editor } from '@tiptap/react'

function headings(editor: Editor): number[] {
  const at: number[] = []
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name === 'heading') at.push(offset)
  })
  return at
}

export function headingAtCaret(editor: Editor, text: string): string | null {
  const caret = editor.state.selection.from
  const anchors = headingAnchors(text)
  let index = -1
  headings(editor).forEach((pos, i) => {
    if (pos < caret) index = i
  })
  return index === -1 ? null : (anchors[index]?.slug ?? null)
}

export function landOnHeading(editor: Editor, text: string, heading: string): boolean {
  const anchors = headingAnchors(text)
  const exact = heading.normalize('NFC').trim()
  const words = headingSlug(heading)
  let index = anchors.findIndex((anchor) => anchor.slug === exact)
  if (index === -1 && words !== '') {
    index = anchors.findIndex((anchor) => anchor.slug === words)
  }
  const pos = index === -1 ? undefined : headings(editor)[index]
  if (pos === undefined) return false
  editor
    .chain()
    .focus()
    .setTextSelection(pos + 1)
    .scrollIntoView()
    .run()
  return true
}
