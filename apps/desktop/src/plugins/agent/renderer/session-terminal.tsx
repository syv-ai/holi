import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ILinkProvider } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Link } from 'lucide-react'
import { agentCap } from './agent-cap'
import { agentSessionsAtom, agentTerminalsAtom } from './state/sessions'
import { terminalKeyAction } from './lib/terminal-keys'
import { createPiMouseSelectionFilter } from './lib/pi-mouse-selection'
import { createPiWheelRouter } from './lib/pi-wheel-routing'
import { vaultLinks, windowsIndex } from './lib/terminal-links'
import {
  activateTerminalLink,
  fileUrlLinks,
  isTerminalLinkActivation,
  resolveTerminalLink,
  wrappedTerminalLine,
} from './lib/terminal-link-activation'
import {
  openExternal,
  createTerminalHintAdapter,
  registerHostHintAdapter,
  terminalTheme,
  watchTerminalTheme,
  suppressTerminalColorQueries,
  requestAdaptedHostHints,
  vimCodeEditingAtom,
  type HostHintAdapter,
} from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  registerSessionTerminal,
  resizeTerminal,
  typeIntoTerminal,
  updateTerminalAppearance,
} from './lib/session-terminals'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  sessionAtom,
  activeSurfaceIdAtom,
  cn,
  openDocumentAtom,
  snapshotAtom,
  vaultsAtom,
} from '@/plugin-api'

const HIDE_CURSOR = '\x1b[?25l'
const DISABLE_FOCUS_REPORTING = '\x1b[?1004l'

const MIN_FITTABLE_PX = 10

export function SessionTerminal({
  terminalId,
  sessionId,
  visible,
  onGeometry,
  provider,
  focusId = terminalId,
}: {
  terminalId: string
  sessionId?: string
  focusId?: string
  visible: boolean
  provider?: 'pi' | 'claude' | 'codex'
  onGeometry?: (cols: number, rows: number) => void
}): React.JSX.Element {
  const store = useStore()
  const viewer = useAtomValue(sessionAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const supportsHints =
    Boolean(sessionId) && (provider === 'pi' || provider === 'codex' || provider === 'claude')
  const showHints = vimEnabled && visible && supportsHints
  const invalidateHints = useRef<(() => void) | null>(null)
  const hintAdapterRef = useRef<HostHintAdapter | null>(null)
  const writeTerminal = useRef<((data: string) => Promise<void>) | null>(null)
  const binding = useRef({ sessionId, provider, focusId })
  binding.current = { sessionId, provider, focusId }
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mountRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const disposeRef = useRef<(() => void) | null>(null)
  const selectionRef = useRef('')
  const lastSizeRef = useRef({ cols: 0, rows: 0 })
  const geometryRef = useRef(onGeometry)
  geometryRef.current = onGeometry
  const remote = useAtomValue(activeRemoteAtom)
  const focused = useAtomValue(activeSurfaceIdAtom('agent')) === focusId
  const focusedRef = useRef(focused)
  focusedRef.current = focused
  const lifetimeRef = useRef<{ remote: string; live: boolean } | null>(null)
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const presentationVisitRef = useRef(0)
  const remoteRef = useRef(remote)
  remoteRef.current = remote
  const snapshot = useAtomValue(snapshotAtom)
  const root = useAtomValue(vaultsAtom).find((v) => v.remote === remote)?.path ?? null
  const paths = useMemo(
    () => new Set([...snapshot.docs.map((d) => d.path), ...snapshot.files.map((f) => f.path)]),
    [snapshot],
  )
  const linkRef = useRef({ paths, root })
  linkRef.current = { paths, root }
  const openDocument = useSetAtom(openDocumentAtom)
  const openRef = useRef(openDocument)
  openRef.current = openDocument
  const syncSize = useCallback(
    (lifetime = lifetimeRef.current) => {
      if (
        !lifetime?.live ||
        lifetimeRef.current !== lifetime ||
        remoteRef.current !== lifetime.remote ||
        !visibleRef.current
      )
        return
      const term = termRef.current
      const fit = fitRef.current
      const mount = mountRef.current
      if (!term || !fit || !mount?.isConnected) return
      if (mount.clientWidth < MIN_FITTABLE_PX || mount.clientHeight < MIN_FITTABLE_PX) return
      try {
        fit.fit()
      } catch {
        return
      }
      const { cols, rows } = term
      if (cols === lastSizeRef.current.cols && rows === lastSizeRef.current.rows) return
      lastSizeRef.current = { cols, rows }
      geometryRef.current?.(cols, rows)
      resizeTerminal(lifetime.remote, terminalId, cols, rows)
    },
    [terminalId],
  )

  const build = useCallback(() => {
    const mount = mountRef.current
    if (!mount || termRef.current || remote === null) return
    const lifetime = { remote, live: true }
    lifetimeRef.current = lifetime
    const isLive = () =>
      lifetime.live && lifetimeRef.current === lifetime && remoteRef.current === remote
    const sendData = (data: string) => {
      if (isLive()) typeIntoTerminal(remote, terminalId, data)
    }
    const type = (data: string) => {
      if (visibleRef.current) sendData(data)
    }
    selectionRef.current = ''
    lastSizeRef.current = { cols: 0, rows: 0 }
    const activateLink = (text: string) => {
      if (!isLive() || !visibleRef.current) return
      activateTerminalLink(text, {
        ...linkRef.current,
        openDocument: (path) => openRef.current(path),
        openExternal,
        revealLocalFile: (path) => void window.holi?.openPath(path),
      })
    }
    const term = new Terminal({
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace',
      scrollback: 10_000,
      cursorBlink: false,
      minimumContrastRatio: 4.5,
      allowTransparency: true,
      theme: terminalTheme(mount),
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (event, text) => {
          if (!isTerminalLinkActivation(event)) return
          event.preventDefault()
          activateLink(text)
        },
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    const hintProviders: ILinkProvider[] = []
    const originalRegisterLinkProvider = term.registerLinkProvider.bind(term)
    term.registerLinkProvider = (provider) => {
      hintProviders.push(provider)
      return originalRegisterLinkProvider(provider)
    }
    term.loadAddon(
      new WebLinksAddon((event, text) => {
        if (!isTerminalLinkActivation(event)) return
        event.preventDefault()
        activateLink(text)
      }),
    )
    term.registerLinkProvider = originalRegisterLinkProvider
    term.open(mount)
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch {}
    termRef.current = term
    fitRef.current = fit
    const filterPiOutput = provider === 'pi' ? createPiMouseSelectionFilter() : undefined
    const wheelRouter = provider === 'pi' ? createPiWheelRouter(sendData) : undefined
    let replayed = false
    const pendingOutput: string[] = []
    const hintsCurrent = () =>
      isLive() &&
      replayed &&
      supportsHints &&
      viewer != null &&
      store.get(sessionAtom) === viewer &&
      store.get(activeRemoteRevisionValueAtom) === vaultRevision &&
      binding.current.sessionId === sessionId &&
      binding.current.provider === provider &&
      binding.current.focusId === focusId &&
      store
        .get(agentSessionsAtom)
        .some((row) => row.id === sessionId && row.provider === provider && !row.closed) &&
      store
        .get(agentTerminalsAtom)
        .some((row) => row.id === terminalId && row.launchedFor === sessionId)
    const hintSession = supportsHints
      ? createTerminalHintAdapter({
          term,
          mount,
          providers: hintProviders,
          isVisible: () => visibleRef.current,
          isCurrent: hintsCurrent,
          activationModifier: navigator.platform.toLowerCase().includes('mac') ? 'meta' : 'control',
          isKnownDocumentLink: (text) => {
            const { paths, root } = linkRef.current
            return /^file:/i.test(text)
              ? resolveTerminalLink(text, paths, root)?.kind === 'document'
              : paths.has(text)
          },
        })
      : undefined
    invalidateHints.current = hintSession?.invalidate ?? null
    hintAdapterRef.current = hintSession?.adapter ?? null
    const write = (data: string): Promise<void> => {
      if (!isLive()) return Promise.resolve()
      if (hintSession) return hintSession.write(data)
      term.write(data)
      return Promise.resolve()
    }
    writeTerminal.current = write
    const writeOutput = (data: string): Promise<void> => {
      if (!isLive()) return Promise.resolve()
      wheelRouter?.observeOutput(data)
      const filtered = filterPiOutput ? filterPiOutput(data) : data
      return filtered ? write(filtered) : Promise.resolve()
    }
    const unregisterHints = hintSession
      ? registerHostHintAdapter(hostRef.current ?? mount, hintSession.adapter)
      : () => {}
    const hintSubscriptions = hintSession
      ? [
          term.onScroll(hintSession.invalidate),
          term.onResize(hintSession.invalidate),
          term.buffer.onBufferChange(hintSession.invalidate),
        ]
      : []
    const stopHintContext = hintSession
      ? [
          store.sub(sessionAtom, hintSession.invalidate),
          store.sub(activeRemoteRevisionValueAtom, hintSession.invalidate),
          store.sub(agentSessionsAtom, hintSession.invalidate),
          store.sub(agentTerminalsAtom, hintSession.invalidate),
          store.sub(snapshotAtom, hintSession.invalidate),
          store.sub(vaultsAtom, hintSession.invalidate),
        ]
      : []
    const unregister = registerSessionTerminal(terminalId, {
      focus: () => {
        if (isLive() && visibleRef.current) term.focus()
      },
      write: (data: string) => {
        if (!isLive()) return
        hintSession?.invalidate()
        if (replayed) void writeOutput(data)
        else pendingOutput.push(data)
      },
    })

    const selection = term.onSelectionChange(() => {
      if (!isLive()) return
      const selected = term.getSelection()
      if (selected) selectionRef.current = selected
    })

    term.attachCustomKeyEventHandler((e) => {
      if (!isLive() || !visibleRef.current) return false
      const selected = term.getSelection() || selectionRef.current
      const action = terminalKeyAction(e, Boolean(selected), provider)
      if (!action) return true
      e.preventDefault()
      switch (action.kind) {
        case 'write':
          type(action.seq)
          break
        case 'scroll':
          if (action.to === 'top') term.scrollToTop()
          else term.scrollToBottom()
          break
        case 'copy':
          void navigator.clipboard.writeText(selected)
          break
        case 'paste': {
          const presentationVisit = presentationVisitRef.current
          void navigator.clipboard.readText().then((text) => {
            if (text && presentationVisitRef.current === presentationVisit) type(text)
          })
          break
        }
      }
      return false
    })

    const routeWheel = (event: WheelEvent) => {
      if (!isLive() || !visibleRef.current || !wheelRouter || !mount.isConnected) return
      if (term.buffer.active.type !== 'alternate') return
      const screen = mount.querySelector<HTMLElement>('.xterm-screen')
      if (!screen) return
      wheelRouter.onWheel(event, screen.getBoundingClientRect(), term.cols, term.rows)
    }
    mount.addEventListener('wheel', routeWheel, { capture: true, passive: false })

    const stopColorQueries = suppressTerminalColorQueries(term)
    const typed = term.onData(sendData)

    const pathProvider: ILinkProvider = {
      provideLinks(y, callback) {
        const buffer = term.buffer.active
        const logical = wrappedTerminalLine(y - 1, term.cols, (row) => buffer.getLine(row))
        const { paths: known, root: clone } = linkRef.current
        const vault = vaultLinks(
          logical.text,
          (path) => known.has(path),
          clone,
          windowsIndex(known, clone),
        ).map((link) => ({
          text: link.path,
          start: link.start,
          end: link.end,
          activate: (event: MouseEvent) => {
            if (
              isLive() &&
              visibleRef.current &&
              linkRef.current.paths.has(link.path) &&
              isTerminalLinkActivation(event)
            )
              openRef.current(link.path)
          },
        }))
        const fileUrls = fileUrlLinks(logical.text)
          .filter(
            (link) =>
              !vault.some((candidate) => link.start < candidate.end && link.end > candidate.start),
          )
          .map((link) => ({
            ...link,
            activate: (event: MouseEvent) => {
              if (isTerminalLinkActivation(event)) activateLink(link.text)
            },
          }))
        const found = [...vault, ...fileUrls].sort((a, b) => a.start - b.start)
        callback(
          found.length === 0
            ? undefined
            : found.flatMap((link) => {
                const start = logical.cellAt(link.start)
                const end = logical.cellAt(link.end - 1)
                if (!start || !end || start.y > y || end.y < y) return []
                return [
                  {
                    range: { start, end },
                    text: link.text,
                    activate: link.activate,
                  },
                ]
              }),
        )
      },
    }
    const links = term.registerLinkProvider(pathProvider)
    hintProviders.push(pathProvider)

    void (async () => {
      const state = await agentCap.attach(remote, { id: terminalId })
      if (!isLive()) return
      if (state) await writeOutput(state)
      while (isLive() && pendingOutput.length) await writeOutput(pendingOutput.shift()!)
      if (!isLive()) return
      replayed = true
      await write(HIDE_CURSOR)
    })()

    const reHide = setTimeout(() => {
      if (isLive()) void write(HIDE_CURSOR)
    }, 500)

    const observer = new ResizeObserver(() => {
      hintSession?.invalidate()
      syncSize(lifetime)
    })
    observer.observe(mount)
    const syncAppearance = (theme: ReturnType<typeof terminalTheme>): void => {
      if (!isLive()) return
      hintSession?.invalidate()
      term.options.theme = theme
      const { foreground, background, ...palette } = theme
      updateTerminalAppearance(remote, terminalId, {
        foreground,
        background,
        ...palette,
      })
    }
    syncAppearance(terminalTheme(mount))
    const stopWatchingTheme = watchTerminalTheme(mount, syncAppearance)

    disposeRef.current = () => {
      lifetime.live = false
      clearTimeout(reHide)
      unregister()
      unregisterHints()
      hintSession?.dispose()
      hintSubscriptions.forEach((subscription) => subscription.dispose())
      stopHintContext.forEach((stop) => stop())
      invalidateHints.current = null
      hintAdapterRef.current = null
      writeTerminal.current = null
      mount.removeEventListener('wheel', routeWheel, true)
      typed.dispose()
      stopColorQueries()
      links.dispose()
      selection.dispose()
      observer.disconnect()
      stopWatchingTheme()
      term.dispose()
      termRef.current = null
      fitRef.current = null
      disposeRef.current = null
    }
  }, [
    terminalId,
    sessionId,
    provider,
    focusId,
    syncSize,
    remote,
    vaultRevision,
    viewer,
    store,
    supportsHints,
  ])

  useEffect(() => () => disposeRef.current?.(), [build])

  useLayoutEffect(() => {
    presentationVisitRef.current += 1
    invalidateHints.current?.()
  }, [visible, remote, vaultRevision, viewer, sessionId, provider, focusId])

  useEffect(() => {
    if (!visible) {
      if (termRef.current?.textarea) termRef.current.textarea.disabled = true
      return
    }
    const initiatingControl = document.activeElement
    build()
    if (termRef.current?.textarea) termRef.current.textarea.disabled = false
    const term = termRef.current
    void writeTerminal.current?.(DISABLE_FOCUS_REPORTING)
    const lifetime = lifetimeRef.current
    let live = true
    const refit = () => {
      if (live) syncSize(lifetime)
    }
    let innerFrame = 0
    const id = requestAnimationFrame(() => {
      if (!live) return
      innerFrame = requestAnimationFrame(() => {
        refit()
        const active = document.activeElement
        const selectedTab = active?.closest('[role="tab"][aria-selected="true"]')
        const tabHandoff = Boolean(selectedTab?.closest('[data-slot="site-header"]'))
        if (
          live &&
          lifetime?.live &&
          remoteRef.current === lifetime.remote &&
          visibleRef.current &&
          focusedRef.current &&
          (active === initiatingControl ||
            tabHandoff ||
            active === document.body ||
            hostRef.current?.contains(active))
        )
          term?.focus()
      })
    })
    void document.fonts?.ready.then(refit)
    const firstOutput = term?.onWriteParsed(() => {
      firstOutput?.dispose()
      refit()
    })
    const late = window.setTimeout(refit, 500)
    return () => {
      live = false
      cancelAnimationFrame(id)
      cancelAnimationFrame(innerFrame)
      window.clearTimeout(late)
      firstOutput?.dispose()
    }
  }, [visible, build, syncSize])

  return (
    <div
      ref={hostRef}
      data-session-terminal={terminalId}
      className={cn('relative min-h-0 flex-1', !visible && 'hidden')}
    >
      {showHints && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="quiet"
              size="icon-xs"
              aria-label="Show agent hints"
              className="absolute top-2 right-0 z-10"
              onClick={(event) => {
                const button = event.currentTarget
                button.focus({ preventScroll: true })
                const root = hostRef.current
                const adapter = hintAdapterRef.current
                if (!root || !adapter) return
                adapter.capture?.()
                window.setTimeout(() => {
                  if (
                    document.activeElement === button &&
                    hintAdapterRef.current === adapter &&
                    adapter.unchanged([]) &&
                    adapter.discover().length
                  )
                    requestAdaptedHostHints(root, { ...adapter, exclusive: true })
                }, 0)
              }}
            >
              <Link />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Show agent hints</TooltipContent>
        </Tooltip>
      )}
      <div
        ref={mountRef}
        className={cn(
          'text-foreground absolute inset-y-3',
          showHints ? 'right-6 left-2' : 'inset-x-4',
        )}
      />
    </div>
  )
}
