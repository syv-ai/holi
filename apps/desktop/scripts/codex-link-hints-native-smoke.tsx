import { useEffect, useState } from 'react'
import { useAtomValue } from 'jotai'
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
import { discoverHostHintTargets, type HostHintTarget } from '../src/renderer/src/lib/host-hints'
import '../src/renderer/src/index.css'

const store = createStore()
const remote = 'fixture/codex-links'
const id = 'p0123456789ab'
const owned = { id, name: 'Native Codex', provider: 'codex' as const, state: 'idle' as const }
store.set(sessionAtom, { login: 'isolated-native-fixture' })
store.set(activeRemoteAtom, remote)
store.set(vimCodeEditingAtom, true)
store.set(agentSessionsAtom, [owned])
store.set(agentTerminalsAtom, [])

type Controls = {
  path?: 'surface' | 'agents'
  visible?: boolean
  provider?: 'codex' | 'claude'
  owner?: string | null
  account?: string
  remote?: string
  sessionId?: string
  terminalId?: string | null
  vim?: boolean
  theme?: 'light' | 'dark'
  restart?: boolean
  layout?: 'normal' | 'compact'
  native?: {
    remote?: string
    sessionId?: string
    terminalId?: string | null
    sessions: AgentSession[]
    terminals: AgentTerminal[]
  }
  stop?: boolean
}
const keyEvents: Array<{
  key: string
  code: string
  modifiers: { alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }
  trusted: boolean
  target: string
  terminalId: string | null
}> = []
window.addEventListener(
  'keydown',
  (event) => {
    const target = event.target instanceof HTMLTextAreaElement ? event.target : null
    keyEvents.push({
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
  },
  true,
)
type Presentation = {
  epoch: number
  remote: string | null
  sessionId: string
  terminalId: string | null
  account: string | null
  path: 'surface' | 'agents'
  theme: string
  visible: boolean
}
let presentation: Presentation | null = null
let visitEpoch = 0
let remembered: HostHintTarget | undefined
const targets = () => {
  const pane = document.querySelector<HTMLElement>('[data-pane]')
  return pane ? discoverHostHintTargets(pane) : []
}
const fixture = window as unknown as {
  codexHintFixture(value: Controls): void
  codexHintFixtureState(): unknown
  codexHintCurrent(): boolean
  codexHintRemember(): boolean
  codexHintActivateRemembered(): boolean | Promise<boolean>
  codexHintObservePointer(): Array<{
    trusted: boolean
    button: number
    metaKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    altKey: boolean
    x: number
    y: number
    terminalId: string | null
  }>
}
const rendererDeliveries: Array<{
  order: number
  remote: string
  terminalId: string
  displayedTerminalId: string | null
  selectedSessionId: string | null
  rendererEpoch: number | null
  bytes: number
  beforeToken: unknown
  invalidatedDuringDispatch: boolean
  afterToken: unknown
}> = []
const nativeHintToken = () =>
  targets().find((target) => target.adapter && target.label === 'https://example.invalid/fixture')
    ?.token ?? null
fixture.codexHintFixtureState = () => ({
  presentation,
  rendererDeliveries,
  path: document.querySelector('[data-agents-main="session"]') ? 'agents' : 'surface',
  theme: document.documentElement.dataset.theme,
  account: store.get(sessionAtom),
  remote: store.get(activeRemoteAtom),
  sessions: store.get(agentSessionsAtom),
  terminals: store.get(agentTerminalsAtom),
  keyEvents,
  vim: store.get(vimCodeEditingAtom),
  focused: document.hasFocus(),
  active: document.activeElement?.outerHTML,
  targets: targets().map((target) => ({
    label: target.label,
    x: target.x,
    y: target.y,
    element: target.element.outerHTML,
    key: target.key,
    root: target.root.dataset.pane ?? null,
    surface: target.surface?.host.tagName ?? null,
    adapter: target.adapter !== undefined,
    token: target.token,
  })),
})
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
    const pointerRoot =
      target instanceof Element ? target.closest<HTMLElement>('[data-session-terminal]') : null
    if (!pointerRoot) return
    pointerObservations.push({
      trusted: event.isTrusted,
      button: event.button,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      x: event.clientX,
      y: event.clientY,
      terminalId: pointerRoot.getAttribute('data-session-terminal'),
    })
  },
  true,
)
fixture.codexHintObservePointer = () => pointerObservations.splice(0)
fixture.codexHintCurrent = () => remembered?.adapter?.unchanged([remembered]) ?? false
fixture.codexHintRemember = () => {
  remembered = targets().find(
    (target) => target.adapter && target.label === 'https://example.invalid/fixture',
  )
  return Boolean(remembered)
}
fixture.codexHintActivateRemembered = () => remembered?.adapter?.activate(remembered) ?? false
function Fixture() {
  const [path, setPath] = useState<'surface' | 'agents'>('surface')
  const [visible, setVisible] = useState(true)
  const [epoch, setEpoch] = useState(0)
  const [selectedId, setSelectedId] = useState(id)
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light')
  const selectedRemote = useAtomValue(activeRemoteAtom)
  const [layout, setLayout] = useState<'normal' | 'compact'>('normal')
  const terminals = useAtomValue(agentTerminalsAtom)
  const account = useAtomValue(sessionAtom)
  const [attached, setAttached] = useState(false)
  useShortcutDispatcher()
  useEffect(
    () =>
      window.holi.plugin.on('agent', (raw) => {
        const event = raw as {
          name: string
          remote: string
          fixtureDelivery?: number
          payload: { id?: string; data?: string }
        }
        const beforeToken = typeof event.fixtureDelivery === 'number' ? nativeHintToken() : null
        const observation =
          beforeToken !== null &&
          event.name === 'pty-data' &&
          typeof event.fixtureDelivery === 'number' &&
          typeof event.payload.id === 'string' &&
          typeof event.payload.data === 'string'
            ? {
                order: event.fixtureDelivery,
                remote: event.remote,
                terminalId: event.payload.id,
                displayedTerminalId:
                  document
                    .querySelector('[data-session-terminal]')
                    ?.getAttribute('data-session-terminal') ?? null,
                selectedSessionId:
                  store.get(agentTerminalsAtom).find((terminal) => terminal.id === event.payload.id)
                    ?.launchedFor ?? null,
                rendererEpoch: presentation?.epoch ?? null,
                bytes: new TextEncoder().encode(event.payload.data).length,
                beforeToken,
                invalidatedDuringDispatch: false,
                afterToken: null as unknown,
              }
            : null
        agentEvents[event.name]?.(event, store)
        if (observation) {
          observation.invalidatedDuringDispatch =
            observation.beforeToken !== null && nativeHintToken() === null
          rendererDeliveries.push(observation)
          const deadline = Date.now() + 10000
          const observe = () => {
            observation.afterToken = nativeHintToken()
            if (observation.afterToken === null && Date.now() < deadline)
              requestAnimationFrame(observe)
          }
          requestAnimationFrame(observe)
        }
      }),
    [],
  )
  fixture.codexHintFixture = (value) => {
    const nextRemote = value.remote ?? value.native?.remote
    const nextSessionId = value.sessionId ?? value.native?.sessionId
    const nextTerminalId =
      value.terminalId !== undefined ? value.terminalId : value.native?.terminalId
    if (nextRemote !== undefined) store.set(activeRemoteAtom, nextRemote)
    if (nextSessionId !== undefined) setSelectedId(nextSessionId)
    if (nextTerminalId !== undefined) setSelectedTerminalId(nextTerminalId)
    if (value.native) {
      store.set(agentSessionsAtom, value.native.sessions)
      store.set(agentTerminalsAtom, value.native.terminals)
      if (value.native.terminals.length || nextSessionId !== undefined) setAttached(true)
      if (nextTerminalId === undefined)
        setSelectedTerminalId(
          value.native.terminals.find(
            (terminal) => terminal.launchedFor === (nextSessionId ?? selectedId),
          )?.id ?? null,
        )
    }
    if (value.restart) setEpoch((epoch) => epoch + 1)
    if (value.stop) {
      setAttached(true)
      store.set(agentTerminalsAtom, [])
    }
    if (value.layout !== undefined) setLayout(value.layout)
    if (value.path !== undefined) setPath(value.path)
    if (value.visible !== undefined) setVisible(value.visible)
    if (value.provider !== undefined)
      store.set(
        agentSessionsAtom,
        store
          .get(agentSessionsAtom)
          .map((session) =>
            session.id === (nextSessionId ?? selectedId)
              ? { ...session, provider: value.provider! }
              : session,
          ),
      )
    if (value.owner !== undefined) {
      store.set(
        agentTerminalsAtom,
        store
          .get(agentTerminalsAtom)
          .map((terminal) =>
            terminal.id === (nextTerminalId ?? selectedTerminalId)
              ? { ...terminal, launchedFor: value.owner! }
              : terminal,
          ),
      )
    }
    if (value.account !== undefined) store.set(sessionAtom, { login: value.account })
    if (value.vim !== undefined) store.set(vimCodeEditingAtom, value.vim)
    if (value.theme !== undefined) {
      document.documentElement.dataset.theme = value.theme
      setTheme(value.theme)
    }
    setRevision((revision) => revision + 1)
  }
  const terminalId =
    terminals.find((terminal) => terminal.id === selectedTerminalId)?.id ??
    terminals.find((terminal) => terminal.launchedFor === selectedId)?.id
  useEffect(() => {
    if (terminalId) setAttached(true)
  }, [terminalId])
  const surfaceId = terminalId ?? (!attached ? 'codex-1' : undefined)
  useEffect(() => {
    presentation = {
      epoch: ++visitEpoch,
      remote: selectedRemote,
      sessionId: selectedId,
      terminalId: surfaceId ?? null,
      account: account?.login ?? null,
      path,
      theme,
      visible,
    }
  }, [selectedRemote, selectedId, surfaceId, account, path, theme, visible, revision, epoch])
  return (
    <TooltipProvider>
      <div
        className="flex h-screen flex-col"
        data-pane="primary"
        data-pane-focused="true"
        data-fixture-account={account?.login}
      >
        <style>
          {layout === 'compact' ? '[data-terminal-layout]{width:72%;height:68%;flex:0 0 68%;}' : ''}
        </style>
        <div className="flex shrink-0 items-center gap-2 px-4 py-2">
          <Button id="host-focus" variant="quiet">
            Native Codex link acceptance
          </Button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col" data-terminal-layout hidden={!visible}>
          {path === 'surface'
            ? surfaceId && (
                <AgentSurface
                  key={`${epoch}:${selectedRemote}:${selectedId}:${surfaceId}`}
                  id={surfaceId}
                  visible={visible}
                />
              )
            : attached && (
                <AgentsView
                  key={`${epoch}:${selectedRemote}:${selectedId}`}
                  selection={{ owner: 'agent', id: `session:${selectedId}` }}
                  visible={visible}
                />
              )}
        </div>
        <HostHintLayer scopeKey="native-codex-links" />
      </div>
    </TooltipProvider>
  )
}
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <Fixture />
  </Provider>,
)
