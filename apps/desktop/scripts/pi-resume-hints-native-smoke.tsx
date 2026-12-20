import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider, createStore } from 'jotai'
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
  type AgentSession,
  type AgentTerminal,
} from '../src/plugins/agent/renderer/state/sessions'
import {
  activateHostHint,
  captureHostHintAdapters,
  discoverHostHintTargets,
  hostHintsUnchanged,
  type HostHintTarget,
} from '../src/renderer/src/lib/host-hints'
import '../src/renderer/src/index.css'

const store = createStore()
store.set(sessionAtom, { login: 'isolated-native-fixture' })
store.set(activeRemoteAtom, 'native-fixture/pi-links')
store.set(vimCodeEditingAtom, true)
type LiveState = {
  sessionId: string
  terminalId: string | null
  sessions: AgentSession[]
  terminals: AgentTerminal[]
}
type Controls = {
  state?: LiveState
  mounted?: boolean
  path?: 'surface' | 'agents'
  theme?: 'light' | 'dark'
  compact?: boolean
}
const keyEvents: Array<{
  type: 'keydown' | 'keyup'
  key: string
  code: string
  modifiers: { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }
  trusted: boolean
  target: string
  terminalId: string | null
}> = []
const recordKeyEvent = (event: KeyboardEvent) => {
  const target = event.target instanceof HTMLTextAreaElement ? event.target : null
  keyEvents.push({
    type: event.type as 'keydown' | 'keyup',
    key: event.key,
    code: event.code,
    modifiers: {
      alt: event.altKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    },
    trusted: event.isTrusted,
    target: target ? 'terminal' : 'other',
    terminalId:
      target?.closest('[data-session-terminal]')?.getAttribute('data-session-terminal') ?? null,
  })
}
window.addEventListener('keydown', recordKeyEvent, true)
window.addEventListener('keyup', recordKeyEvent, true)
let remembered: HostHintTarget | undefined
let rememberedDiscovery: HostHintTarget[] = []
let admittedDiscovery: HostHintTarget[] = []
const targets = () => {
  const pane = document.querySelector<HTMLElement>('[data-pane]')
  return pane ? discoverHostHintTargets(pane) : []
}
const fixture = window as unknown as {
  piHintFixture(value: Controls): void
  piHintFixtureState(): unknown
  piHintRemember(): boolean
  piHintRememberedCurrent(): boolean
  piHintAdmit(): boolean
  piHintAdmittedCurrent(): boolean
  piHintActivateRemembered(): boolean | Promise<boolean>
}
fixture.piHintFixtureState = () => ({
  sessions: store.get(agentSessionsAtom),
  terminals: store.get(agentTerminalsAtom),
  keyEvents,
  targets: targets().map(({ label, token }) => ({ label, token })),
  text: document.querySelector('[data-session-terminal]')?.textContent,
  account: store.get(sessionAtom),
  remote: store.get(activeRemoteAtom),
  path: document.querySelector<HTMLElement>('[data-fixture-path]')?.dataset.fixturePath,
  theme: document.documentElement.dataset.theme,
  displayedTerminalId:
    document.querySelector<HTMLElement>('[data-session-terminal]')?.dataset.sessionTerminal,
})
fixture.piHintAdmit = () => {
  admittedDiscovery = targets()
  return (
    admittedDiscovery.some(
      (target) => target.adapter && target.label === 'https://example.invalid/fixture',
    ) && hostHintsUnchanged(admittedDiscovery)
  )
}
fixture.piHintAdmittedCurrent = () =>
  admittedDiscovery.length > 0 && hostHintsUnchanged(admittedDiscovery)
fixture.piHintRemember = () => {
  const pane = document.querySelector<HTMLElement>('[data-pane]')
  if (!pane) return false
  captureHostHintAdapters(pane)
  rememberedDiscovery = discoverHostHintTargets(pane)
  remembered = rememberedDiscovery.find(
    (target) => target.adapter && target.label === 'https://example.invalid/fixture',
  )
  return Boolean(remembered)
}
fixture.piHintRememberedCurrent = () =>
  remembered && rememberedDiscovery.length > 0 ? hostHintsUnchanged(rememberedDiscovery) : false
fixture.piHintActivateRemembered = () => (remembered ? activateHostHint(remembered) : false)
function Fixture() {
  const [live, setLive] = useState<LiveState | null>(null)
  const [mounted, setMounted] = useState(false)
  const [path, setPath] = useState<'surface' | 'agents'>('surface')
  const [compact, setCompact] = useState(false)
  useShortcutDispatcher()
  useEffect(
    () =>
      window.holi.plugin.on('agent', (raw) => {
        const event = raw as { name: string; remote: string; payload: unknown }
        agentEvents[event.name]?.(event, store)
      }),
    [],
  )
  fixture.piHintFixture = (value) => {
    if (value.state) {
      store.set(agentSessionsAtom, value.state.sessions)
      store.set(agentTerminalsAtom, value.state.terminals)
      setLive(value.state)
    }
    if (value.mounted !== undefined) setMounted(value.mounted)
    if (value.path !== undefined) setPath(value.path)
    if (value.theme !== undefined) document.documentElement.dataset.theme = value.theme
    if (value.compact !== undefined) setCompact(value.compact)
  }
  return (
    <TooltipProvider>
      <div
        className="flex h-screen flex-col"
        data-pane="primary"
        data-pane-focused="true"
        data-fixture-path={path}
      >
        <div className="flex shrink-0 items-center gap-2 px-4 py-2">
          <Button id="host-focus" variant="quiet">
            Native Pi resume acceptance
          </Button>
        </div>
        <div
          className={
            compact
              ? 'flex h-72 w-[640px] shrink-0 flex-col overflow-hidden'
              : 'flex min-h-0 flex-1 flex-col'
          }
        >
          {mounted &&
            live?.terminalId &&
            (path === 'surface' ? (
              <AgentSurface id={live.terminalId} visible />
            ) : (
              <AgentsView selection={{ owner: 'agent', id: 'session:' + live.sessionId }} visible />
            ))}
        </div>
        <HostHintLayer scopeKey="native-pi-resume" />
      </div>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <Fixture />
  </Provider>,
)
