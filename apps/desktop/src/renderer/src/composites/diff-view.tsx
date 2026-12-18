import { unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { useEffect, useRef } from 'react'
import { colorModeAware } from '@/editor/color-mode'
import { editorTheme } from '@/editor/theme'

const diffTheme = EditorView.theme({
  '&.cm-merge-b .cm-collapsedLines': {
    background: 'none',
    backgroundColor: 'color-mix(in srgb, var(--muted-foreground) 12%, transparent)',
    color: 'var(--muted-foreground)',
    border: 'none',
  },
  '&.cm-merge-b .cm-collapsedLines:hover': { color: 'var(--foreground)' },
  '&.cm-merge-b .cm-changedText': {
    background: 'color-mix(in srgb, var(--diff-added) 28%, transparent)',
  },
  '&.cm-merge-b .cm-deletedText, &.cm-merge-b .cm-deletedChunk .cm-deletedText': {
    background: 'color-mix(in srgb, var(--diff-removed) 30%, transparent)',
  },
  '&.cm-merge-b .cm-changedLine, &.cm-merge-b .cm-inlineChangedLine': {
    backgroundColor: 'color-mix(in srgb, var(--diff-added) 10%, transparent)',
  },
  '&.cm-merge-b .cm-deletedChunk': {
    backgroundColor: 'color-mix(in srgb, var(--diff-removed) 10%, transparent)',
  },
  '&.cm-merge-b .cm-changedLineGutter': { background: 'var(--diff-added)' },
  '&.cm-merge-b .cm-deletedLineGutter': { background: 'var(--diff-removed)' },
})

export function DiffView({
  before,
  after,
  onResolve,
}: {
  before: string
  after: string
  onResolve?: (text: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const resolve = useRef(onResolve)
  resolve.current = onResolve
  const resolvable = onResolve !== undefined

  useEffect(() => {
    if (host.current === null) return
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: after,
        extensions: [
          EditorState.readOnly.of(!resolvable),
          EditorView.editable.of(resolvable),
          EditorView.lineWrapping,
          editorTheme,
          colorModeAware(),
          diffTheme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) resolve.current?.(update.state.doc.toString())
          }),
          unifiedMergeView({
            original: before,
            mergeControls: resolvable,
            allowInlineDiffs: true,
            gutter: true,
            collapseUnchanged: { margin: 2 },
          }),
        ],
      }),
    })
    return () => view.destroy()
  }, [before, after, resolvable])

  return <div ref={host} className="h-full overflow-auto text-xs" />
}
