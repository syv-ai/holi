import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'

import { isMac } from '@/lib/platform'

import type { FindRequest } from './document-find-bar'

export function useDocumentFind(
  editor: Editor | null,
  viewRef: React.RefObject<HTMLDivElement | null>,
  active = true,
) {
  const apple = isMac()
  const [find, setFind] = useState<FindRequest | null>(null)

  function isFindKey(event: KeyboardEvent | React.KeyboardEvent) {
    const mod = apple ? event.metaKey : event.ctrlKey
    return mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f'
  }

  function openFind() {
    if (!editor) return
    const { from, to, $from, $to } = editor.state.selection
    const text = from < to && $from.sameParent($to) ? editor.state.doc.textBetween(from, to) : null
    setFind((current) => ({ token: (current?.token ?? 0) + 1, text }))
  }

  const openFindRef = useRef(openFind)
  openFindRef.current = openFind
  useEffect(() => {
    if (!editor || !active) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || !isFindKey(event)) return
      const root = viewRef.current
      const target = event.target instanceof Element ? event.target : null
      if (!root || target?.closest("[data-pane], [role='dialog']")) return
      event.preventDefault()
      openFindRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, apple, active])

  return { find, setFind, apple, isFindKey, openFind }
}
