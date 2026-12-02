/**
 * A note's text as a form field: the note editor's preset and markdown
 * (`createNoteFieldExtensions`), so what it hands back is what the same text
 * in a note would write. Formatting, `[[wiki-links]]` and `@` for a vault
 * member; no slash menu and no block handles. It grows with its text up to a
 * cap, then scrolls. Enter is a new line; ⌘Enter submits.
 */
import { useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import { EditorContent, Extension, useEditor } from '@tiptap/react'

import { InputGroup } from '@/components/ui/input-group'
import { cn } from '@/lib/cn'
import { memberLoginsAtom } from '@/state/members'
import { createNoteFieldExtensions } from './document-extensions'
import { RICH_TEXT_FIELD_PROSE } from './rich-text/rich-text-content'

export function NoteField({
  label,
  placeholder,
  defaultValue = '',
  onChange,
  onSubmit,
}: {
  /** The field's accessible name. */
  label: string
  placeholder: string
  /** Markdown to start from; later changes are not read. */
  defaultValue?: string
  /** The text as markdown, on every edit. */
  onChange: (markdown: string) => void
  /** ⌘Enter. */
  onSubmit?: () => void
}) {
  const members = useAtomValue(memberLoginsAtom)
  const latest = useRef({ members, onChange, onSubmit })
  latest.current = { members, onChange, onSubmit }

  // Built once: useEditor rebuilds the editor when its extensions change.
  const [extensions] = useState(() => [
    ...createNoteFieldExtensions({ placeholder, members: () => latest.current.members }),
    Extension.create({
      name: 'noteFieldSubmit',
      // Above StarterKit's 100, whose hard break also claims ⌘Enter.
      priority: 200,
      addKeyboardShortcuts: () => ({
        'Mod-Enter': () => {
          latest.current.onSubmit?.()
          return true
        },
      }),
    }),
  ])

  const editor = useEditor({
    extensions,
    content: defaultValue,
    contentType: 'markdown',
    immediatelyRender: false,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-label': label,
        'aria-multiline': 'true',
        // The group draws its focus ring off its control.
        'data-slot': 'input-group-control',
      },
    },
    onUpdate: ({ editor: current }) => latest.current.onChange(current.getMarkdown()),
  })

  return (
    <InputGroup>
      <EditorContent
        editor={editor}
        className={cn(
          RICH_TEXT_FIELD_PROSE,
          'max-h-60 min-h-16 w-full overflow-y-auto px-2.5 py-2',
        )}
      />
    </InputGroup>
  )
}
