import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { findNext, findPrev, getSearchState, setSearchState } from 'prosemirror-search'
import { TextSelection } from '@tiptap/pm/state'

import { isMac } from '@/lib/platform'

import type { FindRequest } from './document-find-bar'

export function useDocumentFind(
  editor: Editor | null,
  viewRef: React.RefObject<HTMLDivElement | null>,
  active = true,
) {
  const apple = isMac()
  const [find, setFind] = useState<FindRequest | null>(null)
  const previous = useRef<{
    doc: Editor['state']['doc']
    selection: Editor['state']['selection']
    query: NonNullable<ReturnType<typeof getSearchState>>['query']
  } | null>(null)

  function isFindKey(event: KeyboardEvent | React.KeyboardEvent) {
    const mod = apple ? event.metaKey : event.ctrlKey
    return mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f'
  }

  function openFind(vimSearch = false) {
    if (!editor) return
    const { from, to, $from, $to } = editor.state.selection
    const query = getSearchState(editor.state)?.query
    if (vimSearch && !find?.vimSearch && query)
      previous.current = { doc: editor.state.doc, selection: editor.state.selection, query }
    const text = vimSearch
      ? find && !find.vimSearch
        ? (query?.search ?? null)
        : null
      : from < to && $from.sameParent($to)
        ? editor.state.doc.textBetween(from, to)
        : null
    setFind((current) => ({ token: (current?.token ?? 0) + 1, text, vimSearch }))
  }

  function cancelFind() {
    if (find?.vimSearch && editor && !editor.isDestroyed && previous.current) {
      const tr = setSearchState(editor.state.tr, previous.current.query)
      if (editor.state.doc === previous.current.doc)
        tr.setSelection(previous.current.selection).scrollIntoView()
      editor.view.dispatch(tr)
    }
    setFind(null)
  }

  function nextVimMatch(reverse: boolean) {
    if (!editor) return
    const { state, view } = editor
    if (!reverse && state.selection.empty) {
      const query = getSearchState(state)?.query
      if (!query?.valid) return
      const hit = query.findNext(state, state.selection.head + 1) ?? query.findNext(state, 0)
      if (hit)
        view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, hit.from, hit.to)).scrollIntoView(),
        )
      return
    }
    ;(reverse ? findPrev : findNext)(state, view.dispatch)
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

  return { find, setFind, apple, isFindKey, openFind, cancelFind, nextVimMatch }
}
