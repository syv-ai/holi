import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider, createStore, useAtomValue } from 'jotai'
import { HostHintLayer } from '../src/renderer/src/features/shell/host-hint-layer'
import { useShortcutDispatcher } from '../src/renderer/src/hooks/use-shortcuts'
import { Button } from '../src/renderer/src/components/ui/button'
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip'
import { activeRemoteAtom } from '../src/renderer/src/state/vaults'
import { sessionAtom } from '../src/renderer/src/state/session'
import { vimCodeEditingAtom } from '../src/renderer/src/state/preferences'
import { AgentSurface } from '../src/plugins/agent/renderer/agent-surface'
import { AgentsView } from '../src/plugins/agent/renderer/agents/agents-view'
import {
  agentEvents,
  agentSessionsAtom,
  agentTerminalsAtom,
} from '../src/plugins/agent/renderer/state/sessions'
import { discoverHostHintTargets } from '../src/renderer/src/lib/host-hints'
import '../src/renderer/src/index.css'

const store = createStore()
const remote = 'native-fixture/pi-links'
const id = 'native-pi-hint-session'
const terminalId = 'native-pi-hint-terminal'
const hintEvents: unknown[] = []
const pointerObservations: Array<{
  trusted: boolean
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  x: number
  y: number
  terminalId: string | null
}> = []
document.addEventListener(
  'pointerdown',
  (event) => {
    const target = event.target
    const terminal =
      target instanceof Element ? target.closest<HTMLElement>('[data-session-terminal]') : null
    if (!terminal) return
    pointerObservations.push({
      trusted: event.isTrusted,
      button: event.button,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      x: event.clientX,
      y: event.clientY,
      terminalId: terminal.getAttribute('data-session-terminal'),
    })
  },
  true,
)
function recordHintEvent(kind: string, event?: Event) {
  const pane = document.querySelector<HTMLElement>('[data-pane]')
  hintEvents.push({
    kind,
    at: performance.now(),
    key: event instanceof KeyboardEvent ? event.key : undefined,
    trusted: event?.isTrusted,
    hints: Boolean(document.querySelector('[data-host-hints]')),
    targets: pane
      ? discoverHostHintTargets(pane).map(({ label, token }) => ({ label, token }))
      : [],
  })
}
window.addEventListener('keydown', (event) => recordHintEvent('keydown', event), true)
window.addEventListener('blur', (event) => recordHintEvent('blur', event), true)
window.addEventListener('focusin', (event) => recordHintEvent('focusin', event), true)
document.addEventListener('visibilitychange', (event) => recordHintEvent('visibility', event))
let hinted = false
new MutationObserver(() => {
  const current = Boolean(document.querySelector('[data-host-hints]'))
  if (current !== hinted) {
    hinted = current
    recordHintEvent('hint-presentation')
  }
}).observe(document.documentElement, { childList: true, subtree: true })
const owned = { id, name: 'Native Pi', provider: 'pi' as const, state: 'idle' as const }
store.set(sessionAtom, { login: 'isolated-native-fixture' })
store.set(activeRemoteAtom, remote)
store.set(vimCodeEditingAtom, true)
store.set(agentSessionsAtom, [owned])
store.set(agentTerminalsAtom, [{ id: terminalId, launchedFor: id, title: 'Native Pi' }])

type Controls = {
  path?: 'surface' | 'agents'
  visible?: boolean
  provider?: 'pi' | 'claude'
  owner?: string | null
  account?: string
  remote?: string
  vim?: boolean
  theme?: 'light' | 'dark'
}
;(window as unknown as { piHintFixtureState: () => unknown }).piHintFixtureState = () => ({
  account: store.get(sessionAtom),
  remote: store.get(activeRemoteAtom),
  sessions: store.get(agentSessionsAtom),
  terminals: store.get(agentTerminalsAtom),
  vim: store.get(vimCodeEditingAtom),
  focused: document.hasFocus(),
  hintEvents,
  active: document.activeElement?.outerHTML,
  targets: discoverHostHintTargets(document.querySelector('[data-pane]')!).map((target) => ({
    label: target.label,
    token: target.token,
    x: target.x,
    y: target.y,
  })),
  pointerObservations,
})
;(
  window as unknown as { piHintObservePointer: () => typeof pointerObservations }
).piHintObservePointer = () => pointerObservations.splice(0)
function Fixture() {
  const [path, setPath] = useState<'surface' | 'agents'>('surface')
  const [visible, setVisible] = useState(true)
  useShortcutDispatcher()
  useEffect(
    () =>
      window.holi.plugin.on('agent', (raw) => {
        const event = raw as { name: string; remote: string; payload: unknown }
        agentEvents[event.name]?.(event, store)
      }),
    [],
  )
  ;(window as unknown as { piHintFixture: (value: Controls) => void }).piHintFixture = (value) => {
    if (value.path !== undefined) setPath(value.path)
    if (value.visible !== undefined) setVisible(value.visible)
    if (value.provider !== undefined)
      store.set(agentSessionsAtom, [{ ...owned, provider: value.provider }])
    if (value.owner !== undefined)
      store.set(agentTerminalsAtom, [
        { id: terminalId, launchedFor: value.owner, title: 'Native Pi' },
      ])
    if (value.account !== undefined) store.set(sessionAtom, { login: value.account })
    if (value.remote !== undefined) store.set(activeRemoteAtom, value.remote)
    if (value.vim !== undefined) store.set(vimCodeEditingAtom, value.vim)
    if (value.theme !== undefined) document.documentElement.dataset.theme = value.theme
  }
  const renderedAccount = useAtomValue(sessionAtom)
  return (
    <TooltipProvider>
      <div
        className="flex h-screen flex-col"
        data-pane="primary"
        data-pane-focused="true"
        data-fixture-account={renderedAccount?.login ?? ''}
      >
        <div className="flex shrink-0 items-center gap-2 px-4 py-2">
          <Button id="host-focus" variant="quiet">
            Native Pi link acceptance
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col" hidden={!visible}>
          {path === 'surface' ? (
            <AgentSurface id={terminalId} visible={visible} />
          ) : (
            <AgentsView selection={{ owner: 'agent', id: `session:${id}` }} visible={visible} />
          )}
        </div>
        <HostHintLayer scopeKey="native-pi-links" />
      </div>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <Fixture />
  </Provider>,
)
