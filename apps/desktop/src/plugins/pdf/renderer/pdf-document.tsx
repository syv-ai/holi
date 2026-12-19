import { atom, useAtomValue, useStore } from 'jotai'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  SignatureMode,
  ZoomMode,
  deserializeEntries,
  serializeEntries,
  type PDFViewerRef,
  type PluginRegistry,
  type SerializedSignatureEntry,
  type SignatureEntry,
} from '@embedpdf/react-pdf-viewer'
import pdfiumWasmUrl from '@embedpdf/pdfium/pdfium.wasm?url'
import { PdfViewerAdapter as PDFViewer } from './pdf-viewer-adapter'
import '@fontsource/caveat/400.css'
import '@fontsource/dancing-script/400.css'
import '@fontsource/great-vibes/400.css'
import '@fontsource/pacifico/400.css'
import { formatCommentThreads, pdfAskHeader } from '../shared/pdf-comments'
import { AskAgentPopover } from '@/composites/ask-agent-popover'
import { FileWarning } from 'lucide-react'
import { EmptyState } from '@/composites/empty-state'
import {
  ASK_AGENT_PDF,
  ASK_AGENT_THREAD,
  selectedAnnotationId,
  threadOf,
  threadsForAsk,
  threadsInViewer,
  type GlyphEngine,
} from './pdf-comments'
import { PdfCommentField } from './pdf-comment-field'
import { playSidebarLeaves } from './pdf-sidebar-leave'
import {
  ADD_COMMENT,
  PDF_DISABLED_CATEGORIES,
  PDF_FONTS,
  PDF_ICONS,
  PDF_SHADOW_CSS,
  PDF_SIDEBAR_LEAVING,
  PDF_SIDEBAR_WIDTHS,
  PDF_SIGNATURE_FONT_FAMILIES,
  PDF_SIGNATURE_NOTE,
  hexOfRgb,
  openingZoomCap,
  withHoliButtons,
  type PdfToolbarItem,
  pdfViewerTheme,
  shortcutOf,
  commentToolActive,
  themedToolDefaults,
  withoutMovedTools,
  type PdfTool,
} from './pdf-viewer-config'
import {
  MAKE_EDITABLE,
  MAKE_READ_ONLY,
  isLockable,
  marksIn,
  readOnlyState,
  withReadOnly,
  withoutReadOnly,
} from './pdf-read-only'
import {
  activeModeAtom,
  activeRemoteAtom,
  askPrompt,
  cn,
  dispatchShortcutKeyAtom,
  sessionAtom,
  snapshotAtom,
  useAgentService,
  type AskTargets,
} from '@/plugin-api'
import { useBinaryFileDisplay } from '@/plugin-api'
import { fileRefreshToken } from '@holi/shared'
import { pdfCap, writePdf } from './pdf-cap'

const NO_TARGETS = atom<AskTargets>({ sessions: [], default: 'new' })

const SAVE_QUIET_MS = 1000

const REVEAL_AFTER_MS = 1500

const SEARCH_FIELD = `[data-sidebar-id="search-panel"]:not(.${PDF_SIDEBAR_LEAVING}) input[type="text"]`

const SIGNATURE_PANEL_COLUMN = `[data-sidebar-id="signature-panel"]:not(.${PDF_SIDEBAR_LEAVING}) > .min-h-0 > .flex-col`

const COMMENT_PANEL = `[data-sidebar-id="comment-panel"]:not(.${PDF_SIDEBAR_LEAVING})`
const displayedPdfHosts = new Set<HTMLElement>()

interface CommentRow {
  row: Element
  input: HTMLInputElement
  send: HTMLButtonElement
}

function commentRowsIn(root: ShadowRoot): CommentRow[] {
  const panel = root.querySelector(COMMENT_PANEL)
  if (panel === null) return []
  return [...panel.querySelectorAll<HTMLInputElement>('input[type="text"]')].flatMap((input) => {
    const send = input.nextElementSibling
    const row = input.parentElement
    return send instanceof HTMLButtonElement && row !== null ? [{ row, input, send }] : []
  })
}

const rowKeys = new WeakMap<Element, string>()
let nextRowKey = 0
function rowKey(row: Element): string {
  let key = rowKeys.get(row)
  if (key === undefined) {
    key = `comment-row-${nextRowKey++}`
    rowKeys.set(row, key)
  }
  return key
}

interface Task<T> {
  toPromise(): Promise<T>
}
interface ViewerPlugins {
  annotation: {
    onAnnotationEvent(cb: () => void): () => void
    updateAnnotation(pageIndex: number, id: string, patch: { flags: string[] }): void
    getTools(): PdfTool[]
    setToolDefaults(toolId: string, patch: Record<string, string>): void
    getColorPresets(): string[]
    addColorPreset(color: string): void
  }
  export: { saveAsCopy(): Task<ArrayBuffer> }
  zoom: {
    onZoomChange(
      cb: (event: { documentId: string; level: string | number; newZoom: number }) => void,
    ): () => void
    forDocument(documentId: string): { requestZoom(level: number): void }
  }
  ui: {
    onSidebarChanged(cb: (event: { sidebarId: string }) => void): () => void
    getSchema(): { toolbars: Record<string, { items: PdfToolbarItem[] } | undefined> }
    mergeSchema(partial: {
      toolbars?: Record<string, { items: PdfToolbarItem[] }>
      sidebars?: Record<string, { width: string }>
    }): void
  }
  signature: {
    loadEntries(entries: SignatureEntry[]): void
    onEntriesChange(cb: (entries: SignatureEntry[]) => void): () => void
  }
  commands: {
    getCommandByShortcut(shortcut: string): { id: string } | null
    resolve(id: string, documentId?: string): { disabled: boolean; visible: boolean }
    execute(id: string, documentId?: string, source?: string): void
    registerCommand(command: ViewerCommand): void
  }
}
interface CommandContext {
  state: unknown
  documentId: string
}
interface ViewerCommand {
  id: string
  label: string
  icon: string
  action(context: CommandContext): void
  visible?(context: CommandContext): boolean
  disabled?(context: CommandContext): boolean
  active?(context: CommandContext): boolean
}

function themeHex(token: string): string | null {
  const probe = document.createElement('span')
  probe.style.color = `var(--${token})`
  document.body.append(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  const direct = hexOfRgb(computed)
  if (direct !== null || computed === '' || computed.includes('var(')) return direct
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (context === null) return null
  context.fillStyle = computed
  context.fillRect(0, 0, 1, 1)
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return hexOfRgb(`rgb(${r}, ${g}, ${b})`)
}

function provided<K extends keyof ViewerPlugins>(
  registry: PluginRegistry,
  id: K,
): ViewerPlugins[K] | null {
  const plugin = registry.getPlugin(id) as { provides(): ViewerPlugins[K] } | null
  return plugin === null ? null : plugin.provides()
}

export function PdfDocument({
  path,
  visible = true,
  focused = visible,
  quietMs = SAVE_QUIET_MS,
  revealAfterMs = REVEAL_AFTER_MS,
}: {
  path: string
  visible?: boolean
  focused?: boolean
  quietMs?: number
  revealAfterMs?: number
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const mode = useAtomValue(activeModeAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const author = useAtomValue(sessionAtom)?.login
  const file = snapshot.files.find((f) => f.path === path)
  const refreshToken = fileRefreshToken(file) ?? null
  const refreshTokenRef = useRef(refreshToken)
  const ownSaveTokensRef = useRef(new Set<string>())
  const savePendingRef = useRef(false)
  const [hookVersion, setHookVersion] = useState(refreshToken)
  refreshTokenRef.current = refreshToken
  useEffect(() => {
    const updatedAt =
      refreshToken === null
        ? null
        : refreshToken.startsWith('[')
          ? (JSON.parse(refreshToken) as [string, string])[0]
          : refreshToken
    if (updatedAt !== null && ownSaveTokensRef.current.delete(updatedAt)) return
    if (!savePendingRef.current) setHookVersion(refreshToken)
  }, [refreshToken])
  const display = useBinaryFileDisplay({
    remote,
    path,
    visible,
    focused,
    version: hookVersion,
  })
  const [src, setSrc] = useState<string | null>(null)
  const [revealedSrc, setRevealedSrc] = useState<string | null>(null)
  const [presentationError, setPresentationError] = useState<string | null>(null)
  const revealedRef = useRef(revealedSrc)
  revealedRef.current = revealedSrc
  const [signatureColumn, setSignatureColumn] = useState<Element | null>(null)
  const [commentRows, setCommentRows] = useState<CommentRow[]>([])
  const [ask, setAsk] = useState<{
    anchor: DOMRect
    documentId: string
    threadId: string | null
    label: string
  } | null>(null)
  const agent = useAgentService()
  const agentRef = useRef(agent)
  agentRef.current = agent
  const askTargets = useAtomValue(agent?.targets ?? NO_TARGETS)
  const store = useStore()

  const hostRef = useRef<HTMLDivElement>(null)
  const activityRef = useRef({ visible, focused })
  activityRef.current = { visible, focused }
  const displayRef = useRef(display)
  displayRef.current = display
  const srcRef = useRef(src)
  srcRef.current = src
  const viewerRef = useRef<PDFViewerRef>(null)
  const registryRef = useRef<PluginRegistry | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tookFocusRef = useRef(false)

  useLayoutEffect(() => {
    const host = hostRef.current
    if (host === null) return
    if (visible) displayedPdfHosts.add(host)
    else displayedPdfHosts.delete(host)
    return () => {
      displayedPdfHosts.delete(host)
    }
  }, [visible])

  useLayoutEffect(() => {
    if (!visible) setAsk(null)
  }, [visible])

  useEffect(() => {
    const source = display.source
    if (source === null) {
      setSrc(null)
      return
    }
    const part = source.bytes as Uint8Array<ArrayBuffer>
    const url = URL.createObjectURL(new Blob([part], { type: 'application/pdf' }))
    setSrc(url)
    setRevealedSrc(null)
    setPresentationError(null)
    return () => URL.revokeObjectURL(url)
  }, [display.source])

  useEffect(() => {
    if (display.error !== null) setPresentationError(display.error)
  }, [display.error])

  const save = useCallback(async () => {
    const registry = registryRef.current
    const exporter = registry === null ? null : provided(registry, 'export')
    if (exporter === null || remote === null) {
      savePendingRef.current = false
      return
    }
    try {
      const buffer = await exporter.saveAsCopy().toPromise()
      const { updatedAt } = await writePdf(remote, path, new Uint8Array(buffer))
      ownSaveTokensRef.current.add(updatedAt)
      if (refreshTokenRef.current !== updatedAt) setHookVersion(refreshTokenRef.current)
    } catch (err) {
      console.error(`[pdf] could not save marks into ${path}:`, err)
    } finally {
      savePendingRef.current = false
    }
  }, [remote, path])

  const scheduleSave = useCallback(() => {
    savePendingRef.current = true
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null
      void save()
    }, quietMs)
  }, [save, quietMs])

  useEffect(() => {
    return () => {
      if (saveTimerRef.current === null) return
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
      void save()
    }
  }, [save])

  const onInit = useCallback((container: HTMLElement) => {
    const generation = displayRef.current.source?.generation
    const sourceUrl = srcRef.current
    const root = container.shadowRoot
    if (root === null) return
    const style = document.createElement('style')
    style.textContent = PDF_SHADOW_CSS
    root.append(style)
    root.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Escape') return
      if (!(event.target instanceof Element) || !event.target.matches(SEARCH_FIELD)) return
      const registry = registryRef.current
      const commands = registry === null ? null : provided(registry, 'commands')
      if (commands === null) return
      event.stopPropagation()
      commands.execute('panel:toggle-search')
    })
    let pendingFrame = false
    new MutationObserver((records) => {
      playSidebarLeaves(records)
      if (pendingFrame) return
      pendingFrame = true
      requestAnimationFrame(() => {
        pendingFrame = false
        const rows = commentRowsIn(root)
        setCommentRows((prev) =>
          prev.length === rows.length && prev.every((p, i) => p.input === rows[i]!.input)
            ? prev
            : rows,
        )
      })
    }).observe(root, { childList: true, subtree: true })
    root.addEventListener('holi:pdf-page-presented', () => {
      const currentDisplay = displayRef.current
      const currentSrc = srcRef.current
      if (
        !activityRef.current.visible ||
        !activityRef.current.focused ||
        currentSrc === null ||
        currentDisplay.source === null ||
        currentDisplay.source.generation !== generation ||
        currentSrc !== sourceUrl
      )
        return
      if (revealedRef.current !== currentSrc) {
        setRevealedSrc(currentSrc)
        return
      }
      currentDisplay.presented(currentDisplay.source.generation)
    })
    root.addEventListener('holi:pdf-display-error', (event) => {
      const current = displayRef.current
      if (current.source?.generation === generation && srcRef.current === sourceUrl)
        current.failed(generation!, String((event as CustomEvent).detail))
    })
  }, [])

  const onReady = useCallback(
    (registry: PluginRegistry) => {
      registryRef.current = registry
      provided(registry, 'annotation')?.onAnnotationEvent(scheduleSave)
      const annotation = provided(registry, 'annotation')
      const primary = themeHex('primary')
      if (annotation !== null && primary !== null) {
        for (const { toolId, patch } of themedToolDefaults(annotation.getTools(), primary)) {
          annotation.setToolDefaults(toolId, patch)
        }
        if (!annotation.getColorPresets().includes(primary)) annotation.addColorPreset(primary)
      }
      const commands = provided(registry, 'commands')
      if (annotation !== null && commands !== null) {
        const counts = ({ state, documentId }: CommandContext) =>
          readOnlyState(marksIn(state, documentId))
        commands.registerCommand({
          id: MAKE_READ_ONLY,
          label: 'Make marks read-only',
          icon: 'holi-lock-open',
          visible: (c) => {
            const { editable, readOnly } = counts(c)
            return editable > 0 || readOnly === 0
          },
          disabled: (c) => counts(c).editable === 0,
          action: ({ state, documentId }) => {
            for (const mark of marksIn(state, documentId)) {
              if (!isLockable(mark.type) || mark.flags?.includes('readOnly')) continue
              annotation.updateAnnotation(mark.pageIndex, mark.id, {
                flags: withReadOnly(mark.flags),
              })
            }
          },
        })
        commands.registerCommand({
          id: MAKE_EDITABLE,
          label: 'Make marks editable',
          icon: 'holi-lock',
          visible: (c) => {
            const { editable, readOnly } = counts(c)
            return editable === 0 && readOnly > 0
          },
          active: () => true,
          action: ({ state, documentId }) => {
            for (const mark of marksIn(state, documentId)) {
              if (!isLockable(mark.type) || !mark.flags?.includes('readOnly')) continue
              annotation.updateAnnotation(mark.pageIndex, mark.id, {
                flags: withoutReadOnly(mark.flags),
              })
            }
          },
        })
      }

      if (commands !== null) {
        commands.registerCommand({
          id: ADD_COMMENT,
          label: 'Add comment',
          icon: 'message',
          action: ({ documentId }) => commands.execute('annotation:add-comment', documentId),
          active: ({ state, documentId }) => commentToolActive(state, documentId),
          disabled: ({ documentId }) =>
            commands.resolve('annotation:add-comment', documentId).disabled,
        })
      }

      if (commands !== null) {
        const selected = ({ state, documentId }: CommandContext) =>
          threadOf(threadsInViewer(state, documentId), selectedAnnotationId(state, documentId))
        const openAsk = (
          documentId: string,
          buttonId: string,
          threadId: string | null,
          label: string,
        ) => {
          const item = viewerRef.current?.container?.shadowRoot?.querySelector(
            `[data-epdf-i="${buttonId}"]`,
          )
          const box = (
            item?.querySelector('button') ??
            item ??
            hostRef.current
          )?.getBoundingClientRect()
          if (box !== undefined) setAsk({ anchor: box, documentId, threadId, label })
        }
        commands.registerCommand({
          id: ASK_AGENT_THREAD,
          label: 'Ask agent about this comment',
          icon: 'holi-sparkles',
          visible: (c) => agentRef.current !== null && selected(c) !== null,
          action: (c) =>
            openAsk(
              c.documentId,
              'ask-agent-thread-button',
              selected(c)?.id ?? null,
              'Ask agent about this comment',
            ),
        })
        commands.registerCommand({
          id: ASK_AGENT_PDF,
          label: 'Ask agent about this PDF',
          icon: 'holi-sparkles',
          visible: (c) => agentRef.current !== null && selected(c) === null,
          action: (c) =>
            openAsk(c.documentId, 'ask-agent-pdf-button', null, 'Ask agent about this PDF'),
        })
      }

      const ui = provided(registry, 'ui')
      if (ui != null) {
        const { toolbars } = ui.getSchema()
        const mainToolbar = toolbars['main-toolbar']
        const annotationToolbar = toolbars['annotation-toolbar']
        ui.mergeSchema({
          toolbars: {
            ...(mainToolbar !== undefined && {
              'main-toolbar': { items: withHoliButtons(mainToolbar.items) },
            }),
            ...(annotationToolbar !== undefined && {
              'annotation-toolbar': { items: withoutMovedTools(annotationToolbar.items) },
            }),
          },
          sidebars: PDF_SIDEBAR_WIDTHS,
        })
      }
      ui?.onSidebarChanged((event) => {
        if (event.sidebarId === 'signature-panel' && 'fonts' in document) {
          for (const family of PDF_SIGNATURE_FONT_FAMILIES) {
            document.fonts.load(`16px "${family}"`).catch(() => {})
          }
        }
        requestAnimationFrame(() => {
          const root = viewerRef.current?.container?.shadowRoot
          setSignatureColumn(root?.querySelector(SIGNATURE_PANEL_COLUMN) ?? null)
          const field =
            event.sidebarId === 'search-panel'
              ? root?.querySelector<HTMLInputElement>(SEARCH_FIELD)
              : null
          if (!activityRef.current.visible || !activityRef.current.focused) return
          if (field != null) field.focus()
          else if (document.activeElement === document.body) hostRef.current?.focus()
        })
      })
      const signatures = provided(registry, 'signature')
      if (signatures !== null && remote !== null) {
        void pdfCap
          .signatures(remote)
          .then((json) => {
            signatures.loadEntries(
              deserializeEntries(JSON.parse(json) as SerializedSignatureEntry[]),
            )
          })
          .catch((err: unknown) => console.error('[pdf] could not load signatures:', err))
          .finally(() => {
            signatures.onEntriesChange((entries) => {
              const entriesJson = JSON.stringify(serializeEntries(entries))
              void pdfCap
                .saveSignatures(remote, { entriesJson })
                .catch((err: unknown) => console.error('[pdf] could not save signatures:', err))
            })
          })
      }
      const zoom = provided(registry, 'zoom')
      const opened = new Set<string>()
      zoom?.onZoomChange((event) => {
        if (opened.has(event.documentId)) return
        opened.add(event.documentId)
        const cap = openingZoomCap(event.level, event.newZoom)
        if (cap !== null) zoom.forDocument(event.documentId).requestZoom(cap)
      })
    },
    [scheduleSave, remote],
  )

  useLayoutEffect(() => {
    const guard = (event: KeyboardEvent) => {
      const host = hostRef.current
      if (host === null) return
      const path = event.composedPath()
      const owner = [...displayedPdfHosts].find((shown) => path.includes(shown))
      if (owner !== undefined && owner !== host && event.eventPhase === Event.CAPTURING_PHASE)
        return
      if (owner === undefined && event.eventPhase === Event.CAPTURING_PHASE) return

      const target = path[0]
      if (
        event.key !== 'Tab' &&
        (target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLElement && target.isContentEditable))
      )
        return

      const registry = registryRef.current
      const commands = registry === null ? null : provided(registry, 'commands')
      const shortcut = shortcutOf(event)
      if (commands === null || shortcut === null) return
      const command = commands.getCommandByShortcut(shortcut)
      if (command === null) return
      const state = commands.resolve(command.id)
      if (state.disabled || !state.visible) return

      event.stopImmediatePropagation()
      if (store.set(dispatchShortcutKeyAtom, event)) return
      if (owner === host) {
        event.preventDefault()
        commands.execute(command.id, undefined, 'keyboard')
      }
    }
    document.addEventListener('keydown', guard, true)
    document.addEventListener('keydown', guard)
    return () => {
      document.removeEventListener('keydown', guard, true)
      document.removeEventListener('keydown', guard)
    }
  }, [store])

  useEffect(() => {
    viewerRef.current?.container?.setTheme(pdfViewerTheme(mode))
  }, [mode, src])

  useEffect(() => {
    if (!visible || !focused) return
    viewerRef.current?.container?.shadowRoot?.dispatchEvent(
      new Event('holi:pdf-check-presentation'),
    )
  }, [visible, focused, src, display.presented, revealedSrc])

  useEffect(() => {
    if (src === null || tookFocusRef.current || !visible || !focused) return
    tookFocusRef.current = true
    hostRef.current?.focus({ preventScroll: true })
  }, [src, visible, focused])

  useEffect(() => {
    if (src === null || revealedSrc === src) return
    const timer = setTimeout(() => {
      if (display.source !== null && visible && focused) setRevealedSrc(src)
    }, revealAfterMs)
    return () => clearTimeout(timer)
  }, [src, revealedSrc, revealAfterMs, display.source, visible, focused])

  return (
    <div
      ref={hostRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col bg-background outline-none"
    >
      {presentationError !== null ? (
        <EmptyState
          icon={FileWarning}
          role="alert"
          title="This PDF didn’t open"
          description={presentationError}
          action={{
            label: 'Try again',
            onClick: () => {
              setPresentationError(null)
              setSrc(null)
              setRevealedSrc(null)
              display.retry()
            },
          }}
        />
      ) : src === null || display.source === null ? (
        <div
          role="status"
          aria-label="Loading PDF"
          className="flex min-h-0 flex-1 justify-center p-6"
        >
          <span className="block aspect-3/4 w-full max-w-xl rounded-md motion-shimmer" />
        </div>
      ) : (
        <PDFViewer
          key={src}
          ref={viewerRef}
          getInteractionHost={() => hostRef.current}
          className={cn(
            'h-full min-h-0 flex-1',
            revealedSrc === src ? 'motion-in-fade' : 'opacity-0',
          )}
          onInit={onInit}
          onReady={onReady}
          config={{
            src,
            wasmUrl: new URL(pdfiumWasmUrl, window.location.href).href,
            worker: true,
            fontFallback: null,
            fonts: PDF_FONTS,
            icons: PDF_ICONS,
            stamp: { manifests: [] },
            tabBar: 'never',
            zoom: { defaultZoomLevel: ZoomMode.FitWidth },
            annotations: { annotationAuthor: author },
            signature: { mode: SignatureMode.SignatureOnly },
            disabledCategories: [...PDF_DISABLED_CATEGORIES],
            theme: pdfViewerTheme(mode),
          }}
        />
      )}
      {commentRows.map(({ row, input, send }) =>
        createPortal(<PdfCommentField input={input} send={send} />, row, rowKey(row)),
      )}
      {visible && agent !== null && (
        <AskAgentPopover
          anchor={ask?.anchor ?? null}
          label={ask?.label ?? ''}
          targets={{ sessions: [...askTargets.sessions], initial: askTargets.default }}
          onClose={() => setAsk(null)}
          onSend={async (instruction, target) => {
            const registry = registryRef.current
            if (ask === null || registry === null)
              return { ok: false, message: 'The PDF is closed.' }
            const state = registry.getStore().getState()
            if (ask.threadId === null) {
              const count = threadsInViewer(state, ask.documentId).length
              return agent.ask({ text: askPrompt(instruction, pdfAskHeader(path, count)), target })
            }
            const threads = (
              await threadsForAsk(
                state,
                ask.documentId,
                registry.getEngine() as unknown as GlyphEngine,
              )
            ).filter((t) => t.id === ask.threadId)
            if (threads.length === 0) {
              return { ok: false, message: 'That comment is not in the PDF any more.' }
            }
            const text = askPrompt(instruction, formatCommentThreads(path, threads))
            return agent.ask({ text, target })
          }}
        />
      )}
      {signatureColumn !== null &&
        createPortal(<p data-signature-note="">{PDF_SIGNATURE_NOTE}</p>, signatureColumn)}
    </div>
  )
}
