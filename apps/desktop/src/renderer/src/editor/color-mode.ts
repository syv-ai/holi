import { Compartment, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'

function isDark(): boolean {
  return document.documentElement.dataset['theme'] !== 'light'
}

const mode = new Compartment()

export function colorModeAware(): Extension {
  return [
    mode.of(EditorView.darkTheme.of(isDark())),
    ViewPlugin.fromClass(
      class {
        private dark = isDark()
        private readonly observer: MutationObserver

        constructor(view: EditorView) {
          this.observer = new MutationObserver(() => {
            const dark = isDark()
            if (dark === this.dark) return
            this.dark = dark
            view.dispatch({ effects: mode.reconfigure(EditorView.darkTheme.of(dark)) })
          })
          this.observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
          })
        }

        destroy(): void {
          this.observer.disconnect()
        }
      },
    ),
  ]
}
