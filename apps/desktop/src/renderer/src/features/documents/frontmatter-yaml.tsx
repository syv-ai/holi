/**
 * A document's frontmatter as YAML text, in a CodeMirror field of its own
 * (`frontmatterYamlExtensions`): for a file whose frontmatter is not ours to
 * draw as rows (a skill, the agent surface), one that is not a mapping, or a
 * note someone asked to see as YAML.
 *
 * What is typed goes back to the file once it parses: after a pause, on leaving
 * the field, and when the field goes away. YAML that does not parse is held,
 * never written, and `onValidChange` says so for the section's chevron; folded
 * away while it does not parse, it is dropped rather than written. A change
 * from disk replaces the text only while the field is not being typed in.
 */
import { useEffect, useRef } from 'react'
import { yamlParses } from '@holi/shared'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

import { frontmatterYamlExtensions } from '@/editor/extensions'

/** How long typing pauses before the YAML is written back. */
const COMMIT_DELAY_MS = 600

export function FrontmatterYaml({
  yaml,
  onCommit,
  onValidChange,
}: {
  yaml: string
  onCommit: (text: string) => void
  onValidChange: (valid: boolean) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  /** The YAML the file holds, so a commit of the same text writes nothing. */
  const written = useRef(yaml)
  written.current = yaml
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit
  const validRef = useRef(onValidChange)
  validRef.current = onValidChange

  useEffect(() => {
    if (host.current === null) return
    let timer: number | undefined
    const flush = (editor: EditorView) => {
      window.clearTimeout(timer)
      timer = undefined
      const text = editor.state.doc.toString()
      if (text !== written.current && yamlParses(text)) commitRef.current(text)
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
            const valid = yamlParses(update.state.doc.toString())
            validRef.current(valid)
            window.clearTimeout(timer)
            timer = valid ? window.setTimeout(() => flush(update.view), COMMIT_DELAY_MS) : undefined
          }),
          EditorView.domEventHandlers({
            blur: (_event, editor) => {
              flush(editor)
              return false
            },
          }),
        ],
      }),
    })
    view.current = editor
    return () => {
      flush(editor)
      // YAML that never parsed goes with the field; nothing is held any more.
      validRef.current(true)
      view.current = null
      editor.destroy()
    }
  }, [])

  // The file changed under the field: take it, unless it is being typed in.
  useEffect(() => {
    const editor = view.current
    if (editor === null || editor.hasFocus) return
    const text = editor.state.doc.toString()
    if (text === yaml) return
    editor.dispatch({ changes: { from: 0, to: text.length, insert: yaml } })
  }, [yaml])

  return <div ref={host} className="bg-muted overflow-hidden rounded-md" />
}
