/**
 * A document's frontmatter as YAML text, in a CodeMirror field of its own
 * (`frontmatterYamlExtensions`).
 */
import { useEffect, useRef } from 'react'
import { yamlParses } from '@holi/shared'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import { registerBuffer } from '@/lib/buffer-registry'
import { frontmatterYamlExtensions } from '@/editor/extensions'

/** How long typing pauses before the YAML is written back. */
const COMMIT_DELAY_MS = 600

function validFrontmatterYaml(text: string): boolean {
  return yamlParses(text) && !/^(?:---|\.\.\.)(?:\s+#.*)?\s*$/m.test(text)
}

export function FrontmatterYaml({
  yaml,
  onCommit,
  onValidChange,
}: {
  yaml: string
  onCommit: (text: string) => Promise<void>
  onValidChange: (valid: boolean) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** The latest YAML supplied by the file, distinct from an in-progress draft. */
  const written = useRef(yaml)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  const validRef = useRef(onValidChange)
  validRef.current = onValidChange

  useEffect(() => {
    if (host.current === null) return
    let timer: number | undefined
    let changed = false
    const flush = async (editor: EditorView) => {
      window.clearTimeout(timer)
      timer = undefined
      const text = editor.state.doc.toString()
      if (!changed || text === written.current) return
      if (!validFrontmatterYaml(text)) throw new Error('Frontmatter YAML is not valid.')
      await commitRef.current(text)
      written.current = text
      changed = false
    }
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: written.current,
        extensions: [
          ...frontmatterYamlExtensions(),
          EditorView.contentAttributes.of({ 'aria-label': 'Frontmatter YAML' }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return
            changed = update.state.doc.toString() !== written.current
            const valid = validFrontmatterYaml(update.state.doc.toString())
            validRef.current(valid)
            window.clearTimeout(timer)
            timer =
              valid && changed
                ? window.setTimeout(
                    () => void flush(update.view).catch(() => undefined),
                    COMMIT_DELAY_MS,
                  )
                : undefined
          }),
          EditorView.domEventHandlers({
            blur: (_event, current) => {
              void flush(current).catch(() => undefined)
              return false
            },
          }),
        ],
      }),
    })
    view.current = editor
    validRef.current(validFrontmatterYaml(editor.state.doc.toString()))
    const deregister = registerBuffer(
      () => flush(editor),
      async () => {
        if (validFrontmatterYaml(editor.state.doc.toString())) await flush(editor)
      },
    )
    return () => {
      window.clearTimeout(timer)
      deregister()
      // Buffer lifecycle callers flush before unmount. Do not start an
      // unawaited write from cleanup, where rename/quit cannot observe errors.
      validRef.current(true)
      view.current = null
      editor.destroy()
    }
  }, [])

  // A file change replaces the field unless there is an actual local draft.
  useEffect(() => {
    const editor = view.current
    if (editor === null) return
    const previous = written.current
    written.current = yaml
    if (previous === yaml) return
    const current = editor.state.doc.toString()
    const localDraft = current !== previous
    if (!localDraft) {
      editor.dispatch({ changes: { from: 0, to: current.length, insert: yaml } })
      validRef.current(validFrontmatterYaml(yaml))
    }
  }, [yaml])

  return <div ref={host} className="bg-muted overflow-hidden rounded-md" />
}
