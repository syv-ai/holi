import { atom, createStore, Provider, useAtomValue } from 'jotai'
import { createRoot } from 'react-dom/client'
import '../src/renderer/src/index.css'
import { Button } from '../src/renderer/src/components/ui/button'
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip'
import { HostHintLayer } from '../src/renderer/src/features/shell/host-hint-layer'
import { useShortcutDispatcher } from '../src/renderer/src/hooks/use-shortcuts'
import {
  activateHostHint,
  discoverHostHintTargets,
  type HostHintTarget,
} from '../src/renderer/src/lib/host-hints'
import { activeRemoteAtom, vaultsAtom } from '../src/renderer/src/state/vaults'
import { sessionAtom } from '../src/renderer/src/state/session'
import { vimCodeEditingAtom } from '../src/renderer/src/state/preferences'
import { AgentSurface } from '../src/plugins/agent/renderer/agent-surface'
import { AgentsView } from '../src/plugins/agent/renderer/agents/agents-view'
import { agentCap } from '../src/plugins/agent/renderer/agent-cap'
import {
  agentEvents,
  agentSessionsAtom,
  agentTerminalsAtom,
} from '../src/plugins/agent/renderer/state/sessions'
import { viewTerminalsAtom } from '../src/plugins/agent/renderer/state/agents-view'

type Presentation = {
  caller: 'AgentSurface' | 'AgentsView'
  theme: 'light' | 'dark'
  remote: string
  vault: string
  sessionId: string
  terminalId: string
}
const store = createStore()
const presentationAtom = atom<Presentation | null>(null)
const visibleAtom = atom(true)
const presentations = new Map<string, Presentation>()
store.set(sessionAtom, { login: 'synthetic-fixture-A' })
store.set(vimCodeEditingAtom, true)
window.holi.plugin.on('agent', (raw) => {
  const event = raw as { remote: string; name: string; payload: unknown }
  if (event.remote !== store.get(activeRemoteAtom)) return
  const payload = event.payload as { id?: string; data?: string | Uint8Array } | undefined
  const details = {
    name: event.name,
    remote: event.remote,
    terminalId: payload?.id,
    ...(event.name === 'pty-data' && payload?.data !== undefined
      ? {
          bytes:
            typeof payload.data === 'string'
              ? new TextEncoder().encode(payload.data).length
              : payload.data.byteLength,
        }
      : {}),
  }
  recordDiagnostic({ phase: 'plugin-receive', ...details })
  agentEvents[event.name]?.(event, store)
  recordDiagnostic({ phase: 'plugin-delivered', ...details })
})
let rememberedHint: HostHintTarget | undefined
let diagnosticsEnabled = false
let diagnosticSequence = 0
let diagnosticDropped = 0
const diagnosticEvents: Record<string, unknown>[] = []
const diagnosticSnapshot = () => ({
  at: Date.now(),
  monotonic: performance.now(),
  hints: [...document.querySelectorAll<HTMLElement>('[data-host-hints] [data-hint-target]')].map(
    (element) => ({ target: element.dataset.hintTarget, key: element.dataset.hintKey }),
  ),
  activeElement: document.activeElement
    ? {
        tag: document.activeElement.tagName,
        className: document.activeElement.className,
        pane: document.activeElement.closest<HTMLElement>('[data-pane]')?.dataset.pane,
      }
    : null,
  displayedRemote: document.querySelector('[data-displayed-remote]')?.textContent ?? '',
})
const recordDiagnostic = (event: Record<string, unknown>) => {
  if (!diagnosticsEnabled) return
  diagnosticEvents.push({ sequence: ++diagnosticSequence, ...diagnosticSnapshot(), ...event })
  if (diagnosticEvents.length > 512) {
    diagnosticEvents.shift()
    diagnosticDropped++
  }
}
for (const type of ['keydown', 'keyup'] as const)
  window.addEventListener(
    type,
    (event) => {
      if (measuredKeys) {
        const terminal =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('[data-session-terminal]')
            : null
        if (measuredKeys.length < 4096)
          measuredKeys.push({
            type,
            key: event.key,
            code: event.code,
            trusted: event.isTrusted,
            repeat: event.repeat,
            modifiers: {
              alt: event.altKey,
              ctrl: event.ctrlKey,
              meta: event.metaKey,
              shift: event.shiftKey,
            },
            terminalId: terminal?.dataset.sessionTerminal ?? null,
            terminalInstanceCurrent: terminal === measuredTerminal,
            targetTag: event.target instanceof Element ? event.target.tagName : null,
            windowCurrent: event.view === window,
            display: displayedOwnership(),
            displayMatchesAnchor:
              JSON.stringify(displayedOwnership()) === JSON.stringify(measuredDisplay),
          })
        else measuredKeysDropped++
      }
      if (!diagnosticsEnabled) return
      const details = () => ({
        type,
        key: event.key,
        trusted: event.isTrusted,
        eventTime: event.timeStamp,
        defaultPrevented: event.defaultPrevented,
        repeat: event.repeat,
        modifiers: {
          alt: event.altKey,
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
        },
      })
      recordDiagnostic({ phase: 'key-capture', ...details() })
      setTimeout(() => recordDiagnostic({ phase: 'key-after-task', ...details() }), 0)
    },
    true,
  )
for (const type of ['focusin', 'blur', 'resize', 'visibilitychange'])
  window.addEventListener(
    type,
    () => {
      recordMeasuredInvalidation({ type, display: displayedOwnership() })
      recordDiagnostic({ phase: 'surface-event', type })
    },
    true,
  )
const diagnosticObserver = new MutationObserver((mutations) => {
  if (!diagnosticsEnabled) return
  const relevant = mutations.filter((mutation) => {
    const element =
      mutation.target instanceof Element ? mutation.target : mutation.target.parentElement
    return (
      element?.closest('[data-host-hints], [data-session-terminal] .xterm-rows') ||
      [...mutation.addedNodes, ...mutation.removedNodes].some(
        (node) => node instanceof Element && node.matches('[data-host-hints]'),
      )
    )
  })
  if (measuredInvalidations) {
    if (
      document.querySelector<HTMLElement>('[data-session-terminal]') !== measuredTerminal ||
      mutations.some((mutation) =>
        [...mutation.removedNodes].some(
          (node) =>
            node instanceof Element && measuredTerminal !== null && node.contains(measuredTerminal),
        ),
      )
    )
      recordMeasuredInvalidation({ type: 'terminal-instance-changed' })
    if (
      mutations.some((mutation) => {
        const target =
          mutation.target instanceof Element ? mutation.target : mutation.target.parentElement
        return target?.matches(
          '[data-displayed-remote], [data-displayed-login], [data-displayed-caller]',
        )
      })
    )
      recordMeasuredInvalidation({ type: 'display-mutated', display: displayedOwnership() })
  }
  if (relevant.length) recordDiagnostic({ phase: 'dom-mutation', mutations: relevant.length })
})
diagnosticObserver.observe(document.documentElement, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ['data-hint-key', 'data-hint-target'],
})
const displayedOwnership = () => {
  const terminals = [...document.querySelectorAll<HTMLElement>('[data-session-terminal]')]
  const terminalId = terminals.length === 1 ? terminals[0]?.dataset.sessionTerminal : ''
  const terminal = store.get(agentTerminalsAtom).find((row) => row.id === terminalId)
  const sessionId = terminal?.launchedFor
  const remote = document.querySelector('[data-displayed-remote]')?.textContent ?? ''
  const theme = document.documentElement.dataset.theme
  return {
    caller: document.querySelector<HTMLElement>('[data-displayed-caller]')?.dataset.displayedCaller,
    theme:
      document.documentElement.classList.contains('dark') === (theme === 'dark') ? theme : null,
    login: document.querySelector('[data-displayed-login]')?.textContent ?? '',
    remote,
    vault: store.get(vaultsAtom).find((vault) => vault.remote === remote)?.path,
    provider: store.get(agentSessionsAtom).find((row) => row.id === sessionId)?.provider,
    sessionId,
    terminalId,
    launchedFor: terminal?.launchedFor,
  }
}
let pointerEvents: Record<string, unknown>[] | null = null
let measuredKeys: Record<string, unknown>[] | null = null
let measuredInvalidations: Record<string, unknown>[] | null = null
let measuredTerminal: HTMLElement | null = null
let measuredDisplay: Record<string, unknown> | null = null
let measuredKeysDropped = 0
const recordMeasuredInvalidation = (event: Record<string, unknown>) => {
  if (!measuredInvalidations) return
  if (measuredInvalidations.length < 4096) measuredInvalidations.push(event)
  else measuredKeysDropped++
}
store.sub(sessionAtom, () => recordMeasuredInvalidation({ type: 'account-change' }))
store.sub(activeRemoteAtom, () => recordMeasuredInvalidation({ type: 'vault-change' }))
store.sub(presentationAtom, () => recordMeasuredInvalidation({ type: 'presentation-change' }))
store.sub(visibleAtom, () => recordMeasuredInvalidation({ type: 'presentation-visit' }))
const recordBindingChange = () => {
  if (measuredDisplay && JSON.stringify(displayedOwnership()) !== JSON.stringify(measuredDisplay))
    recordMeasuredInvalidation({ type: 'binding-change' })
}
store.sub(agentSessionsAtom, recordBindingChange)
store.sub(agentTerminalsAtom, recordBindingChange)
store.sub(vaultsAtom, recordBindingChange)
window.addEventListener(
  'pointerdown',
  (event) => {
    if (!pointerEvents) return
    const terminal =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-session-terminal]')
        : null
    const bounds = terminal?.getBoundingClientRect()
    pointerEvents.push({
      type: event.type,
      trusted: event.isTrusted,
      isPrimary: event.isPrimary,
      pointerType: event.pointerType,
      button: event.button,
      x: event.clientX,
      y: event.clientY,
      modifiers: {
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
      },
      terminalId: terminal?.dataset.sessionTerminal,
      bounds: bounds
        ? { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom }
        : null,
      display: displayedOwnership(),
    })
  },
  { capture: true, passive: true },
)
const api = {
  displayedOwnership,
  beginMeasuredKeys() {
    if (measuredKeys) throw new Error('Measured key observation already armed')
    measuredKeys = []
    measuredInvalidations = []
    measuredTerminal = document.querySelector<HTMLElement>('[data-session-terminal]')
    if (!measuredTerminal) throw new Error('Measured terminal is absent')
    measuredDisplay = displayedOwnership()
    measuredKeysDropped = 0
  },
  endMeasuredKeys() {
    const events = measuredKeys
    const invalidations = measuredInvalidations
    measuredKeys = null
    measuredInvalidations = null
    measuredTerminal = null
    measuredDisplay = null
    return { events, invalidations, dropped: measuredKeysDropped }
  },
  beginPointerObservation() {
    if (pointerEvents) throw new Error('Pointer observation already armed')
    pointerEvents = []
  },
  endPointerObservation() {
    const events = pointerEvents
    pointerEvents = null
    return events
  },
  startDiagnostics() {
    diagnosticEvents.length = 0
    diagnosticSequence = 0
    diagnosticDropped = 0
    diagnosticsEnabled = true
    recordDiagnostic({ phase: 'start' })
  },
  diagnosticSnapshot,
  diagnostics() {
    return {
      timeOrigin: performance.timeOrigin,
      dropped: diagnosticDropped,
      events: [...diagnosticEvents],
      snapshot: diagnosticSnapshot(),
    }
  },
  async present(value: Presentation | null) {
    store.set(presentationAtom, null)
    if (!value) return
    if (
      !['AgentSurface', 'AgentsView'].includes(value.caller) ||
      !['light', 'dark'].includes(value.theme) ||
      !value.remote.startsWith('fixture/')
    )
      throw new Error('Invalid presentation')
    presentations.set(value.remote, value)
    document.documentElement.classList.toggle('dark', value.theme === 'dark')
    document.documentElement.dataset.theme = value.theme
    store.set(activeRemoteAtom, value.remote)
    store.set(
      vaultsAtom,
      [...presentations.values()].map((entry) => ({
        remote: entry.remote,
        name: entry.remote,
        path: entry.vault,
        lastOpenedAt: new Date().toISOString(),
      })),
    )
    const [sessions, terminals] = await Promise.all([
      agentCap.sessions(value.remote),
      agentCap.terminals(value.remote),
    ])
    if (
      !sessions.some((row) => row.id === value.sessionId && row.provider === 'claude') ||
      !terminals.some((row) => row.id === value.terminalId && row.launchedFor === value.sessionId)
    )
      throw new Error('Presentation has no live Claude owner')
    store.set(agentSessionsAtom, sessions)
    store.set(agentTerminalsAtom, terminals)
    store.set(viewTerminalsAtom, { [value.sessionId]: value.terminalId })
    store.set(presentationAtom, value)
  },
  async selectVault(remote: string): Promise<string> {
    const current = store.get(presentationAtom)
    const value = presentations.get(remote)
    if (!current || !value || value.caller !== current.caller || value.theme !== current.theme)
      throw new Error('No registered matching vault presentation')
    await api.present(value)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    const displayed = document.querySelector<HTMLOutputElement>('[data-displayed-remote]')
    if (displayed?.textContent !== remote || store.get(activeRemoteAtom) !== remote)
      throw new Error('Vault presentation did not commit')
    return displayed.textContent
  },
  async switchAccount(login: string) {
    if (!['synthetic-fixture-A', 'synthetic-fixture-B'].includes(login))
      throw new Error('Invalid synthetic account')
    store.set(sessionAtom, { login })
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    return store.get(sessionAtom)?.login
  },
  rememberHint(url: string) {
    const pane = document.querySelector<HTMLElement>('[data-pane="fixture"]')!
    rememberedHint = discoverHostHintTargets(pane).find((target) => target.label === url)
    if (!rememberedHint) throw new Error('No current link target')
    return {
      target: rememberedHint.label,
      terminalId:
        pane.querySelector<HTMLElement>('[data-session-terminal]')?.dataset.sessionTerminal,
      display: displayedOwnership(),
    }
  },
  activateRememberedHint() {
    return rememberedHint ? activateHostHint(rememberedHint) : false
  },
  async revisit(): Promise<void> {
    const value = store.get(presentationAtom)
    if (!value) throw new Error('No current presentation')
    store.set(visibleAtom, false)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    store.set(visibleAtom, true)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
  },
  ready: true,
}
;(window as unknown as { claudeProductionCallers: typeof api }).claudeProductionCallers = api

function Fixture() {
  useShortcutDispatcher()
  const value = useAtomValue(presentationAtom)
  const visible = useAtomValue(visibleAtom)
  const login = useAtomValue(sessionAtom)?.login
  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header
        className="flex h-12 shrink-0 items-center gap-4 border-b border-divider px-4"
        data-panel-terminal="global"
        data-pane="fixture-global"
      >
        <Button data-fixture-global variant="ghost" onClick={() => {}}>
          Fixture navigation
        </Button>
        <span data-displayed-caller={value?.caller}>
          {value
            ? `${value.caller} · ${value.theme} · native Claude`
            : 'Preparing contained native Claude'}
        </span>
      </header>
      <output data-displayed-login>{login}</output>
      <output data-displayed-remote className="px-4 text-sm text-muted-foreground">
        {value?.remote ?? ''}
      </output>
      <main
        data-pane="fixture"
        tabIndex={-1}
        data-panel-terminal="terminal"
        className={visible ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
      >
        {value?.caller === 'AgentSurface' ? (
          <AgentSurface key={value.terminalId} id={value.terminalId} visible={visible} />
        ) : value ? (
          <AgentsView
            key={value.sessionId}
            selection={{ owner: 'agent', id: `session:${value.sessionId}` }}
            visible={visible}
          />
        ) : null}
      </main>
      <HostHintLayer scopeKey={value?.terminalId ?? 'preparing'} />
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </Provider>,
)
