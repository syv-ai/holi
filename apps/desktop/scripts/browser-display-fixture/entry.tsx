import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider, createStore, useAtomValue } from 'jotai'
import { TooltipProvider } from '../../src/renderer/src/components/ui/tooltip'
import { BrowserSurface } from '../../src/plugins/browser/renderer/browser-surface'
import { browserEvents, pagesAtom, vimModesAtom } from '../../src/plugins/browser/renderer/state'
import { activeRemoteAtom, vimCodeEditingAtom } from '../../src/renderer/src/plugin-api/index'
import { HostHintLayer } from '../../src/renderer/src/features/shell/host-hint-layer'
import { useShortcutDispatcher } from '../../src/renderer/src/hooks/use-shortcuts'
import { shellWorkspaceAtom } from '../../src/renderer/src/state/shell-tabs'
import { emptyWorkspace, focusedTab } from '../../src/renderer/src/state/shell-workspace'
import '../../src/renderer/src/index.css'
const store = createStore()
store.set(activeRemoteAtom, 'A')
window.qaPlatform.onEvent((event) => browserEvents[event.name]?.(event, store))
function ShortcutDispatcher() {
  useShortcutDispatcher()
  return null
}
function Fixture() {
  const [visible, setVisible] = useState(true)
  const [overlay, setOverlay] = useState(false)
  const [otherPane, setOtherPane] = useState(false)
  const workspace = useAtomValue(shellWorkspaceAtom, { store })
  const focused = focusedTab(workspace) ?? 'same'
  window.qa = {
    setVim: (value) => store.set(vimCodeEditingAtom, value),
    setVisible,
    setOverlay,
    setOtherPane: (value) => {
      store.set(shellWorkspaceAtom, {
        ...emptyWorkspace(),
        active: value ? 'split' : 'same',
        entries: value
          ? [{ id: 'split', views: ['same', 'other'], shares: [0.5, 0.5], focused: 'same' }]
          : ['same'],
      })
      setOtherPane(value)
    },
    setRemote: (value) => store.set(activeRemoteAtom, value),
    state: () => ({
      modes: store.get(vimModesAtom),
      focused: focusedTab(store.get(shellWorkspaceAtom)),
      pages: store.get(pagesAtom),
      badge: document.querySelector('[aria-label^="Vim "]')?.textContent ?? null,
    }),
  }
  return (
    <Provider store={store}>
      <TooltipProvider>
        <ShortcutDispatcher />
        <div style={{ display: 'flex', width: '100%', height: '100%' }}>
          <div
            data-pane="same"
            data-pane-focused={focused === 'same' || undefined}
            style={{ flex: 1, minWidth: 0 }}
          >
            <BrowserSurface id="same" visible={visible && !overlay} />
          </div>
          {otherPane ? (
            <div
              data-pane="other"
              data-pane-focused={focused === 'other' || undefined}
              style={{ flex: 1, minWidth: 0 }}
            >
              <BrowserSurface id="other" visible={visible && !overlay} />
            </div>
          ) : null}
        </div>
        {overlay ? (
          <div
            role="dialog"
            aria-label="Native acceptance overlay"
            style={{ position: 'fixed', inset: 80, background: 'var(--background)', zIndex: 100 }}
          >
            Temporary overlay
          </div>
        ) : null}
        <HostHintLayer scopeKey={`browser-display-native:${workspace.active}:${focused}`} />
      </TooltipProvider>
    </Provider>
  )
}
createRoot(document.getElementById('root')).render(<Fixture />)
