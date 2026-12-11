import { useEffect, useRef, useState } from 'react'
import { findNext, findPrevious, replaceAll, replaceNext } from '@codemirror/search'
import { EditorSelection } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import {
  EMPTY_FIND_OPTIONS,
  FindBar,
  type FindCount,
  type FindOptions,
  type FindRequest,
} from '../../composites/find-bar'
import { codeQuery, setCodeQuery } from './code-find'

export function CodeFindBar({
  view,
  request,
  count,
  onClose,
}: {
  view: EditorView
  request: FindRequest
  count: FindCount
  onClose: () => void
}) {
  const [options, setOptions] = useState<FindOptions>({
    ...EMPTY_FIND_OPTIONS,
    search: request.text ?? '',
  })
  const [replacing, setReplacing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const anchor = useRef(view.state.selection.main.from)
  const query = codeQuery(options)

  useEffect(() => {
    anchor.current = view.state.selection.main.from
    if (request.text !== null) {
      const text = request.text
      setOptions((current) => ({ ...current, search: text }))
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [view, request])

  useEffect(() => {
    setCodeQuery(view, options, true)
    const next = codeQuery(options)
    if (!next.valid) return
    let hit = next.getCursor(view.state, anchor.current).next()
    if (hit.done) hit = next.getCursor(view.state).next()
    if (hit.done) return
    view.dispatch({
      selection: EditorSelection.single(hit.value.from, hit.value.to),
      scrollIntoView: true,
    })
  }, [view, options])

  useEffect(
    () => () => {
      setCodeQuery(view, EMPTY_FIND_OPTIONS, false)
    },
    [view],
  )

  return (
    <FindBar
      label="Find in file"
      inputRef={inputRef}
      options={options}
      onOptionsChange={(patch) => setOptions((current) => ({ ...current, ...patch }))}
      count={count}
      invalid={options.regexp && options.search !== '' && !query.valid}
      editable={!view.state.readOnly}
      replacing={replacing}
      onReplacingChange={setReplacing}
      onNext={() => findNext(view)}
      onPrev={() => findPrevious(view)}
      onReplace={() => replaceNext(view)}
      onReplaceAll={() => replaceAll(view)}
      onClose={() => {
        onClose()
        view.focus()
      }}
    />
  )
}
