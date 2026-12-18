import { useEffect } from 'react'
import { useSetAtom } from 'jotai'
import type { Editor } from '@tiptap/react'

import { editorSelectionAtom } from '@/state/ui-report'

import { selectionLines } from './document-comments'

const SELECTION_DELAY_MS = 250

export function useSelectionReport(
  editor: Editor | null,
  path: string,
  head: React.RefObject<string>,
  active = true,
): void {
  const setEditorSelection = useSetAtom(editorSelectionAtom)
  useEffect(() => {
    if (!editor || !active) return
    let timer: number | undefined
    const report = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (editor.isDestroyed) return
        const lines = selectionLines(editor, head.current)
        setEditorSelection((was) => {
          if (lines === null) return was?.path === path ? null : was
          const same =
            was?.path === path &&
            was.lines.startLine === lines.startLine &&
            was.lines.endLine === lines.endLine
          return same ? was : { path, lines }
        })
      }, SELECTION_DELAY_MS)
    }
    report()
    editor.on('selectionUpdate', report)
    return () => {
      editor.off('selectionUpdate', report)
      window.clearTimeout(timer)
    }
  }, [editor, path, head, setEditorSelection, active])
}
