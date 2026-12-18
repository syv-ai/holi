import { render } from '@/test/render'
import { useEffect, useRef } from 'react'
import { expect, test } from 'vitest'
import { EditorState } from '@codemirror/state'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { THEME_FILE } from '@holi/shared'
import { plainTextExtensions } from '../extensions'

function mount(doc: string): EditorView {
  let view: EditorView | null = null
  function Host(): React.JSX.Element {
    const host = useRef<HTMLDivElement | null>(null)
    useEffect(() => {
      const state = EditorState.create({ doc, extensions: plainTextExtensions(THEME_FILE) })
      expect(ensureSyntaxTree(state, state.doc.length)).not.toBeNull()
      view = new EditorView({
        state: state.update({}).state,
        parent: host.current!,
      })
      return () => view?.destroy()
    }, [])
    return <div ref={host} />
  }
  render(<Host />)
  return view!
}

test('a hex in a CSS file gets the published swatch', () => {
  const view = mount("[data-theme='dark'] {\n  --primary: #8b5cf6;\n}\n")
  expect(view.dom.querySelector('.cm-css-color-picker-wrapper')).not.toBeNull()
  view.destroy()
})

test('the swatch carries no outline of its own', () => {
  const view = mount("[data-theme='dark'] {\n  --primary: #8b5cf6;\n}\n")
  const rules = [...document.styleSheets]
    .flatMap((sheet) => {
      try {
        return [...sheet.cssRules].map((r) => r.cssText)
      } catch {
        return []
      }
    })
    .filter((text) => text.includes('cm-css-color-picker-wrapper'))

  expect(rules.some((r) => r.includes('outline: none'))).toBe(true)
  view.destroy()
})
