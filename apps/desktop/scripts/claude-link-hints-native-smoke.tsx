import { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider, createStore } from 'jotai'
import { Terminal, type ILinkProvider } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { HostHintLayer } from '../src/renderer/src/features/shell/host-hint-layer'
import { useShortcutDispatcher } from '../src/renderer/src/hooks/use-shortcuts'
import { vimCodeEditingAtom } from '../src/renderer/src/state/preferences'
import { createTerminalHintAdapter } from '../src/renderer/src/lib/terminal-hints'
import {
  activateHostHint,
  discoverHostHintTargets,
  HOST_HINT_REQUEST,
  registerHostHintAdapter,
  type HostHintTarget,
} from '../src/renderer/src/lib/host-hints'
import {
  activateTerminalLink,
  isTerminalLinkActivation,
} from '../src/plugins/agent/renderer/lib/terminal-link-activation'
import '@xterm/xterm/css/xterm.css'
import '../src/renderer/src/index.css'

type Capture = { stage: string; sessionId: string; provider: string; text: string; sha256: string }
type Bridge = { captures(): Promise<Capture[]>; openExternal(url: string): Promise<void> }
const bridge = (window as unknown as { claudeReplayBridge: Bridge }).claudeReplayBridge
const store = createStore()
store.set(vimCodeEditingAtom, true)

function Replay() {
  useShortcutDispatcher()
  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>('[data-pane]')!
    const mount = document.getElementById('terminal')!
    const heading = document.getElementById('stage')!
    let captures: Capture[] = []
    let term: Terminal | undefined
    let hints: ReturnType<typeof createTerminalHintAdapter> | undefined
    let unregister: (() => void) | undefined
    let presentation = 0
    let visible = true
    let current = false
    let ready = false
    let owner = ''
    let provider = ''
    let parsed = false
    let remembered: HostHintTarget | undefined
    const opened: string[] = []
    const callbacks: { url: string; modified: boolean; accepted: boolean }[] = []
    const pending = new Set<Promise<void>>()
    const forbidden: string[] = []
    const activate = (event: MouseEvent, text: string) => {
      const accepted = current && visible && parsed && isTerminalLinkActivation(event)
      callbacks.push({ url: text, modified: event.metaKey || event.ctrlKey, accepted })
      if (!accepted) return
      event.preventDefault()
      activateTerminalLink(text, {
        paths: new Set(),
        root: null,
        openDocument: (path) => forbidden.push(path),
        revealLocalFile: (path) => forbidden.push(path),
        openExternal: (url) => {
          const request = bridge.openExternal(url).then(() => {
            opened.push(url)
          })
          pending.add(request)
          void request.finally(() => pending.delete(request))
        },
      })
    }
    const retire = () => {
      current = false
      parsed = false
      hints?.invalidate()
      unregister?.()
      unregister = undefined
      hints?.dispose()
      term?.dispose()
      term = undefined
    }
    const load = async (index: number) => {
      const capture = captures[index]
      if (!capture) throw new Error('Unknown admitted capture')
      retire()
      const identity = ++presentation
      owner = capture.sessionId
      provider = capture.provider
      visible = true
      current = true
      mount.hidden = false
      mount.replaceChildren()
      heading.textContent = `${capture.stage} · replay ${identity} · historical ${owner}`
      term = new Terminal({
        cols: 120,
        rows: 40,
        fontSize: 14,
        scrollback: 1000,
        disableStdin: true,
      })
      const providers: ILinkProvider[] = []
      const register = term.registerLinkProvider.bind(term)
      term.registerLinkProvider = (source) => {
        providers.push(source)
        return register(source)
      }
      term.loadAddon(new WebLinksAddon(activate))
      term.registerLinkProvider = register
      term.open(mount)
      hints = createTerminalHintAdapter({
        term,
        mount,
        providers,
        isVisible: () => visible,
        isCurrent: () =>
          current &&
          parsed &&
          identity === presentation &&
          owner === capture.sessionId &&
          provider === capture.provider,
        activationModifier: navigator.platform.toLowerCase().includes('mac') ? 'meta' : 'control',
      })
      unregister = registerHostHintAdapter(mount, hints.adapter)
      await hints.write(capture.text)
      parsed = true
      term.focus()
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
      return state()
    }
    const state = () => ({
      ready,
      presentation,
      owner,
      provider,
      visible,
      current,
      parsed,
      screen: term
        ? Array.from(
            { length: term.rows },
            (_, row) =>
              term!.buffer.active
                .getLine(term!.buffer.active.viewportY + row)
                ?.translateToString(true) ?? '',
          ).join('\n')
        : '',
      targets: discoverHostHintTargets(pane).map(({ label }) => label),
      pointerTargets: discoverHostHintTargets(pane).map(({ label, x, y }) => ({ label, x, y })),
      opened: [...opened],
      callbacks: [...callbacks],
      forbidden: [...forbidden],
    })
    const action = async (name: string, index = 0) => {
      if (name === 'load') return load(index)
      if (name === 'hints') {
        term?.focus()
        window.dispatchEvent(new CustomEvent(HOST_HINT_REQUEST, { detail: { source: mount } }))
      } else if (name === 'remember') {
        remembered = discoverHostHintTargets(pane).find(
          (target) => target.label === 'https://example.invalid/holi-1169-recovery',
        )
        if (!remembered) throw new Error('No visible recovery target to remember')
      } else if (name === 'activate-remembered') {
        return remembered ? activateHostHint(remembered) : false
      } else if (name === 'queued-write') {
        const write = hints!.write('')
        const blocked = remembered ? !(await activateHostHint(remembered)) : false
        const targets = discoverHostHintTargets(pane).length
        await write
        return { blocked, targets }
      } else if (name === 'hide') {
        hints?.invalidate()
        visible = false
        mount.hidden = true
      } else if (name === 'close') {
        current = false
        hints?.invalidate()
      } else if (name === 'provider' || name === 'session') {
        current = false
        hints?.invalidate()
        presentation++
        if (name === 'provider') provider = 'replaced-provider'
        else owner = 'replaced-session'
      } else if (name === 'dispose') {
        presentation++
        retire()
      } else if (name === 'drain') {
        await Promise.all(pending)
      } else throw new Error(`Unknown replay action ${name}`)
      return state()
    }
    ;(window as unknown as { claudeReplay: unknown }).claudeReplay = { action, state }
    void bridge.captures().then((value) => {
      captures = value
      ready = true
    })
    return retire
  }, [])
  return (
    <main
      className="h-screen bg-background text-foreground"
      data-pane="replay"
      data-pane-focused="true"
    >
      <div id="stage" className="p-4 type-body">
        Historical native capture replay; no live native authority
      </div>
      <div id="terminal" className="mx-4" />
      <HostHintLayer scopeKey="claude-capture-replay" />
    </main>
  )
}
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <Replay />
  </Provider>,
)
