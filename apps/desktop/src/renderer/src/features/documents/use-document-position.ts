import { useEffect } from 'react'
import { useAtom } from 'jotai'
import type { Editor } from '@tiptap/react'

import { pendingHeadingAtom } from '@/state/open-document'
import { useViewMemory } from '@/state/view-memory'

import { landOnHeading } from './document-headings'
import { useEditorActivity } from '@/hooks/use-editor-activity'

export function useDocumentPosition({
  editor,
  remote,
  path,
  scrollerRef,
  markdown,
  active = true,
}: {
  editor: Editor | null
  remote: string | null
  path: string
  scrollerRef: React.RefObject<HTMLDivElement | null>
  markdown: () => string
  active?: boolean
}): void {
  const activity = useEditorActivity(editor)
  const memory = useViewMemory()
  const [pendingHeading, setPendingHeading] = useAtom(pendingHeadingAtom)
  const headingWaiting = pendingHeading?.path === path
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!editor || editor.isDestroyed || remote === null || scroller === null) return
    const spot = memory.get(remote, path)
    let frame: number | undefined
    if (activity.displayed && spot !== undefined && !headingWaiting) {
      const size = editor.state.doc.content.size
      const clamp = (at: number) => Math.min(Math.max(at, 1), size - 1)
      try {
        editor.commands.setTextSelection({
          from: clamp(spot.anchor),
          to: clamp(spot.head),
        })
      } catch {}
      scroller.scrollTop = spot.scrollTop
      const current = activity.capture()
      frame = requestAnimationFrame(() => {
        if (!current() || editor.isDestroyed) return
        scroller.scrollTop = spot.scrollTop
      })
    }
    const noteSelection = () => {
      const { anchor, head } = editor.state.selection
      memory.note(remote, path, { anchor, head })
    }
    const noteScroll = () => memory.note(remote, path, { scrollTop: scroller.scrollTop })
    editor.on('selectionUpdate', noteSelection)
    scroller.addEventListener('scroll', noteScroll, { passive: true })
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      editor.off('selectionUpdate', noteSelection)
      scroller.removeEventListener('scroll', noteScroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, remote, path, memory, activity])

  useEffect(() => {
    if (!active || !editor || editor.isDestroyed || pendingHeading?.path !== path) return
    landOnHeading(editor, markdown(), pendingHeading.heading)
    setPendingHeading(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, pendingHeading, path, active])
}
