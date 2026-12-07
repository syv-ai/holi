import { Provider, createStore } from 'jotai'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { EditorView } from '@codemirror/view'
import { forEachDiagnostic } from '@codemirror/lint'
import { emptyVaultSnapshot } from '@holi/shared'
import { TooltipProvider } from '@/components/ui/tooltip'
import { FileView } from '@/features/files/file-view'
import { activeRemoteAtom, openedRemoteAtom, snapshotAtom } from '@/state/vaults'
import { sessionAtom } from '@/state/session'
import { pendingHeadingAtom } from '@/state/open-document'
import { colorSchemeAtom } from '@/state/color-scheme'
import '../src/renderer/src/index.css'

const remote = 'fixture/isolated-mdx'
const path = 'notes/fixture.mdx'
const store = createStore()
store.set(activeRemoteAtom, remote)
store.set(openedRemoteAtom, remote)
store.set(sessionAtom, { login: 'fixture-user' })
store.set(snapshotAtom, {
  ...emptyVaultSnapshot(),
  files: [{ path, updatedAt: '1' }],
})

const errors: string[] = []
const layoutNotifications: string[] = []
window.addEventListener('error', (event) => {
  // Chromium defers remaining resize delivery to the next frame, without throwing.
  if (
    event.message === 'ResizeObserver loop completed with undelivered notifications.' &&
    !event.error &&
    (!event.filename || event.filename === window.location.href) &&
    event.lineno === 0 &&
    event.colno === 0
  ) {
    layoutNotifications.push(event.message)
  } else errors.push(event.message)
})
window.addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)))

function Fixture() {
  const [currentPath, setCurrentPath] = useState(path)
  useEffect(() => {
    return window.holi.vault.onOpen((request) => {
      if (request.remote !== remote || !request.path.endsWith('.mdx')) return
      store.set(
        pendingHeadingAtom,
        request.heading === undefined
          ? null
          : {
              path: request.path,
              heading: request.heading,
            },
      )
      setCurrentPath(request.path)
    })
  }, [])
  useEffect(() => {
    Object.assign(window, {
      __mdxSmoke: {
        errors,
        layoutNotifications,
        path: currentPath,
        open(nextPath: string) {
          store.set(pendingHeadingAtom, null)
          setCurrentPath(nextPath)
        },
        editor() {
          const element = document.querySelector('.cm-editor') as HTMLElement | null
          const view = element ? EditorView.findFromDOM(element) : null
          if (!view) throw new Error('Production FileView CodeMirror is not mounted')
          return view
        },
        state() {
          return document.querySelector('[data-testid="diagnostic-state"]')?.textContent
        },
        source() {
          return this.editor().state.doc.toString()
        },
        diagnostics() {
          const view = this.editor()
          const result: Array<{ line: number; column: number; message: string }> = []
          forEachDiagnostic(view.state, (diagnostic, from) => {
            const line = view.state.doc.lineAt(from)
            result.push({
              line: line.number,
              column: from - line.from + 1,
              message: diagnostic.message,
            })
          })
          return result
        },
        setSource(text: string) {
          const view = this.editor()
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
        },
        theme(mode: 'light' | 'dark') {
          document.documentElement.dataset.theme = mode
          document.documentElement.classList.toggle('dark', mode === 'dark')
          store.set(colorSchemeAtom, mode)
        },
      },
    })
  }, [currentPath])
  return (
    <Provider store={store}>
      <TooltipProvider>
        <FileView key={currentPath} path={currentPath} visible focused />
      </TooltipProvider>
    </Provider>
  )
}

createRoot(document.getElementById('root')!).render(<Fixture />)

declare global {
  interface Window {
    __mdxSmoke: {
      path: string
      open(path: string): void
      errors: string[]
      layoutNotifications: string[]
      editor(): EditorView
      state(): string | null
      source(): string
      diagnostics(): Array<{ line: number; column: number; message: string }>
      setSource(text: string): void
      theme(mode: 'light' | 'dark'): void
    }
  }
}
