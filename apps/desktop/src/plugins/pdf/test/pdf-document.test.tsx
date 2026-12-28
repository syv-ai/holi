import { Provider, createStore } from 'jotai'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { emptyVaultSnapshot } from '@holi/shared'
import { act, createEvent, fireEvent, render, screen, waitFor } from '@/test/render'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, DRAWER_WIDTH, sessionAtom, snapshotAtom } from '@/plugin-api'
import { ShellShortcutHost } from '@/test/shell-shortcut-host'
import { PDF_FONTS, PDF_SIGNATURE_NOTE, shortcutOf } from '../renderer/pdf-viewer-config'

vi.mock('../renderer/pdf-viewer-adapter', async () => ({
  PdfViewerAdapter: (await import('@embedpdf/react-pdf-viewer')).PDFViewer,
}))

const REMOTE = 'syv-ai/vault'
const PATH = 'docs/case.pdf'
const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46])

const seam = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  seen: [] as string[],
  keyboardExecutions: [] as { owner: string; id: string }[],
  disabledCommands: {} as Record<string, string[]>,
  annotationCb: null as (() => void) | null,
  setTheme: vi.fn(),
  saveAsCopy: vi.fn(),
  zoomCb: null as
    ((e: { documentId: string; level: string | number; newZoom: number }) => void) | null,
  requestZoom: vi.fn(),
  sidebarCb: null as ((e: { sidebarId: string }) => void) | null,
  mergeSchema: vi.fn(),
  registerCommand: vi.fn(),
  updateAnnotation: vi.fn(),
  execute: vi.fn(),
  loadEntries: vi.fn(),
  entriesCb: null as ((entries: unknown[]) => void) | null,
  savedSignatures: vi.fn(),
  saveSignatures: vi.fn(),
  config: null as {
    zoom?: { defaultZoomLevel?: unknown }
    annotations?: { annotationAuthor?: string }
    signature?: { mode?: string }
    fonts?: unknown
    stamp?: { manifests?: unknown }
    icons?: Record<string, unknown>
  } | null,
  shadow: null as ShadowRoot | null,
  store: {} as unknown,
  send: vi.fn(),
}))

vi.mock('@/state/agent-service', async (original) => {
  const { atom } = await import('jotai')
  const service = {
    name: 'Claude',
    sessions: atom([]),
    targets: atom({ sessions: [], default: 'new' }),
    ask: (args: { text: string; target: string }) => seam.send(args),
    start: async () => ({ ok: true }),
  }
  return {
    ...(await original<typeof import('@/state/agent-service')>()),
    useAgentService: () => service,
  }
})

vi.mock('@/lib/trpc', () => ({
  trpc: {
    files: {
      read: { query: (input: unknown) => seam.read(input) },
      write: { mutate: (input: unknown) => seam.write(input) },
    },
    subscriptions: {
      fingerprintForDisplay: { query: async () => null },
      acknowledgeDisplay: { mutate: async () => undefined },
    },
    cap: {
      run: {
        mutate: ({ name, paramsJson }: { name: string; paramsJson?: string }) =>
          name === 'pdf.signatures'
            ? seam.savedSignatures()
            : name === 'pdf.saveSignatures'
              ? seam.saveSignatures(JSON.parse(paramsJson!))
              : Promise.reject(new Error(`unexpected ${name}`)),
      },
    },
  },
}))

vi.mock('@embedpdf/pdfium/pdfium.wasm?url', () => ({ default: '/assets/pdfium.wasm' }))

vi.mock('@embedpdf/react-pdf-viewer', () => {
  const plugins: Record<string, unknown> = {
    annotation: {
      updateAnnotation: (pageIndex: number, id: string, patch: unknown) =>
        seam.updateAnnotation(pageIndex, id, patch),
      onAnnotationEvent: (cb: () => void) => {
        seam.annotationCb = cb
        return () => {}
      },
      getTools: () => [],
      setToolDefaults: () => {},
      getColorPresets: () => [],
      addColorPreset: () => {},
    },
    export: { saveAsCopy: () => seam.saveAsCopy() },
    signature: {
      loadEntries: (entries: unknown[]) => seam.loadEntries(entries),
      onEntriesChange: (cb: NonNullable<typeof seam.entriesCb>) => {
        seam.entriesCb = cb
        return () => {}
      },
    },
    ui: {
      getSchema: () => ({
        toolbars: {
          'main-toolbar': {
            id: 'main-toolbar',
            items: [
              {
                type: 'group',
                id: 'right-group',
                items: [{ type: 'command-button', id: 'search-button' }],
              },
            ],
          },
          'annotation-toolbar': {
            id: 'annotation-toolbar',
            items: [
              {
                type: 'group',
                id: 'annotation-tools',
                items: [
                  { type: 'command-button', id: 'add-highlight' },
                  { type: 'command-button', id: 'add-comment' },
                ],
              },
            ],
          },
        },
      }),
      mergeSchema: (partial: unknown) => seam.mergeSchema(partial),
      onSidebarChanged: (cb: NonNullable<typeof seam.sidebarCb>) => {
        seam.sidebarCb = cb
        return () => {}
      },
    },
    zoom: {
      onZoomChange: (cb: NonNullable<typeof seam.zoomCb>) => {
        seam.zoomCb = cb
        return () => {}
      },
      forDocument: (id: string) => ({
        requestZoom: (level: unknown) => seam.requestZoom(id, level),
      }),
    },
    commands: {
      getCommandByShortcut: (s: string) =>
        s === 'h' || s === '1+meta' || s === 'f+meta' || s === 'meta+p' || s === 'meta+z'
          ? { id: s }
          : null,
      resolve: (id: string, owner?: string) => ({
        disabled: id === 'meta+p' || seam.disabledCommands[owner ?? '']?.includes(id) === true,
        visible: true,
      }),
      execute: (id: string, documentId?: string) =>
        documentId === undefined ? seam.execute(id) : seam.execute(id, documentId),
      registerCommand: (command: unknown) => seam.registerCommand(command),
    },
  }
  const registryFor = (owner: string) => ({
    getPlugin: (id: string) => {
      if (!(id in plugins)) return null
      const plugin =
        id === 'commands'
          ? {
              ...(plugins.commands as object),
              resolve: (commandId: string) =>
                (plugins.commands as { resolve: (id: string, owner?: string) => unknown }).resolve(
                  commandId,
                  owner,
                ),
              execute: (commandId: string, documentId?: string, source?: string) => {
                if (source === 'keyboard') seam.keyboardExecutions.push({ owner, id: commandId })
                if (documentId === undefined) seam.execute(commandId)
                else seam.execute(commandId, documentId)
              },
            }
          : plugins[id]
      return { provides: () => plugin }
    },
    getStore: () => ({ getState: () => seam.store }),
    getEngine: () => null,
  })
  const PDFViewer = forwardRef(function FakeViewer(
    {
      config,
      className,
      onInit,
      onReady,
    }: {
      config: {
        src: string
        zoom?: { defaultZoomLevel?: unknown }
        annotations?: { annotationAuthor?: string }
        signature?: { mode?: string }
        fonts?: unknown
        stamp?: { manifests?: unknown }
        icons?: Record<string, unknown>
      }
      className?: string
      onInit?: (c: HTMLElement) => void
      onReady?: (r: unknown) => void
    },
    ref,
  ) {
    const [container] = useState(() => {
      const el = document.createElement('embedpdf-container')
      seam.shadow = el.attachShadow({ mode: 'open' })
      return Object.assign(el, { setTheme: seam.setTheme })
    })
    useImperativeHandle(ref, () => ({ container, registry: null }))
    const divRef = useRef<HTMLDivElement>(null)
    const [mounted, setMounted] = useState(false)
    useEffect(() => {
      const registry = registryFor(config.src)
      const listener = (e: KeyboardEvent) => {
        const path = e.composedPath()
        const target = path[0]
        if (
          e.key !== 'Tab' &&
          (target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            (target instanceof HTMLElement && target.isContentEditable))
        )
          return
        const commands = registry.getPlugin('commands')?.provides() as {
          getCommandByShortcut: (shortcut: string) => { id: string } | null
          resolve: (id: string) => { disabled: boolean; visible: boolean }
          execute: (id: string, documentId?: string, source?: string) => void
        }
        const shortcut = shortcutOf(e)
        if (shortcut === null) return
        seam.seen.push(shortcut)
        const command = commands.getCommandByShortcut(shortcut)
        if (command === null) return
        const state = commands.resolve(command.id)
        if (state.disabled || !state.visible) return
        e.preventDefault()
        e.stopPropagation()
        commands.execute(command.id, undefined, 'keyboard')
      }
      document.addEventListener('keydown', listener)
      seam.config = config
      divRef.current?.append(container)
      onInit?.(container)
      onReady?.(registry)
      setMounted(true)
      return () => document.removeEventListener('keydown', listener)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
      <div
        ref={divRef}
        data-testid={mounted ? 'pdf' : undefined}
        data-pdf-src={config.src}
        className={className}
      />
    )
  })
  return {
    PDFViewer,
    ZoomMode: { FitWidth: 'fit-width' },
    SignatureMode: { SignatureOnly: 'signature-only' },
    serializeEntries: (entries: unknown[]) => entries.map((e) => ({ serialized: e })),
    deserializeEntries: (entries: unknown[]) => entries.map((e) => ({ deserialized: e })),
  }
})

import { PdfDocument } from '../renderer/pdf-document'

let store: ReturnType<typeof createStore>
let urlCounter = 0

function snapshotWith(updatedAt: string, contentVersion?: string) {
  return {
    ...emptyVaultSnapshot(),
    files: [{ path: PATH, updatedAt, ...(contentVersion === undefined ? {} : { contentVersion }) }],
  }
}

beforeEach(() => {
  seam.read.mockReset().mockResolvedValue(BYTES)
  seam.write.mockReset().mockResolvedValue({ updatedAt: 'T2' })
  seam.saveAsCopy.mockReset().mockReturnValue({
    toPromise: () => Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer),
  })
  seam.setTheme.mockReset()
  seam.seen.length = 0
  seam.keyboardExecutions.length = 0
  seam.disabledCommands = {}
  seam.annotationCb = null
  seam.zoomCb = null
  seam.sidebarCb = null
  seam.mergeSchema.mockReset()
  seam.registerCommand.mockReset()
  seam.updateAnnotation.mockReset()
  seam.execute.mockReset()
  seam.loadEntries.mockReset()
  seam.entriesCb = null
  seam.savedSignatures.mockReset().mockResolvedValue('[]')
  seam.saveSignatures.mockReset().mockResolvedValue({ ok: true })
  seam.requestZoom.mockReset()
  seam.store = {}
  seam.send.mockReset().mockResolvedValue({ ok: true })
  urlCounter = 0
  URL.createObjectURL = vi.fn(() => `blob:holi/${++urlCounter}`)
  URL.revokeObjectURL = vi.fn()
  store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(snapshotAtom, snapshotWith('T1'))
  store.set(sessionAtom, { login: 'ada-holm', name: 'Ada Holm' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function mount({
  revealAfterMs,
  visible = true,
  focused = visible,
  path = PATH,
  quietMs = 0,
}: {
  revealAfterMs?: number
  visible?: boolean
  focused?: boolean
  path?: string
  quietMs?: number
} = {}) {
  return render(
    <Provider store={store}>
      <PdfDocument
        path={path}
        visible={visible}
        focused={focused}
        quietMs={quietMs}
        revealAfterMs={revealAfterMs}
      />
    </Provider>,
  )
}

test('fetches the bytes over the seam and hands the viewer a blob URL', async () => {
  mount()
  const viewer = await screen.findByTestId('pdf')
  expect(viewer).toHaveAttribute('data-pdf-src', 'blob:holi/1')
  expect(seam.read).toHaveBeenCalledWith({ remote: REMOTE, path: PATH })
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  const blob = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Blob
  expect(blob.type).toBe('application/pdf')
  expect(blob.size).toBe(BYTES.byteLength)
})

test('a departed vault read cannot create a blob URL or revive its PDF', async () => {
  let finishOld!: (bytes: Uint8Array) => void
  const oldRead = new Promise<Uint8Array>((resolve) => (finishOld = resolve))
  seam.read.mockImplementation(({ remote }: { remote: string }) =>
    remote === REMOTE ? oldRead : Promise.resolve(BYTES),
  )
  mount()
  await waitFor(() => expect(seam.read).toHaveBeenCalledWith({ remote: REMOTE, path: PATH }))

  act(() => store.set(activeRemoteAtom, 'other/vault'))
  await waitFor(() => expect(seam.read).toHaveBeenCalledWith({ remote: 'other/vault', path: PATH }))
  await waitFor(() =>
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-pdf-src', 'blob:holi/1'),
  )
  finishOld(BYTES)
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(URL.createObjectURL).toHaveBeenCalledTimes(1)
  expect(seam.read).toHaveBeenCalledTimes(2)
})

test('themes the viewer through setTheme with Holi tokens', async () => {
  mount()
  await screen.findByTestId('pdf')
  await waitFor(() => expect(seam.setTheme).toHaveBeenCalled())
  const theme = seam.setTheme.mock.calls[0]![0] as { dark: { background: { app: string } } }
  expect(theme.dark.background.app).toBe('var(--background)')
})

test("covers the viewer's white page placeholder from inside its shadow root", async () => {
  mount()
  await screen.findByTestId('pdf')
  const css = [...seam.shadow!.querySelectorAll('style')].map((el) => el.textContent).join('\n')
  expect(css).toMatch(/background-color: rgb\(255, 255, 255\).*var\(--muted\)/)
})

test('stays invisible through its own loading states and arrives with the first page', async () => {
  mount()
  const viewer = await screen.findByTestId('pdf')
  expect(viewer).toHaveClass('opacity-0')
  expect(viewer).not.toHaveClass('motion-in-fade')

  act(() => {
    seam.shadow!.dispatchEvent(new Event('holi:pdf-page-presented'))
  })
  expect(viewer).toHaveClass('motion-in-fade')
  expect(viewer).not.toHaveClass('opacity-0')
})

test('a slow render can reveal the viewer without acknowledging presentation', async () => {
  mount({ revealAfterMs: 10 })
  const viewer = await screen.findByTestId('pdf')
  await waitFor(() => expect(viewer).toHaveClass('motion-in-fade'))
  expect(seam.read).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('opens at fit-width, held to 150% where that would overshoot, once', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.config?.zoom?.defaultZoomLevel).toBe('fit-width')

  act(() => seam.zoomCb!({ documentId: 'narrow', level: 'fit-width', newZoom: 0.75 }))
  expect(seam.requestZoom).not.toHaveBeenCalled()

  act(() => seam.zoomCb!({ documentId: 'wide', level: 'fit-width', newZoom: 2.37 }))
  expect(seam.requestZoom).toHaveBeenCalledWith('wide', 1.5)

  seam.requestZoom.mockClear()
  act(() => seam.zoomCb!({ documentId: 'wide', level: 'fit-width', newZoom: 2.37 }))
  act(() => seam.zoomCb!({ documentId: 'narrow', level: 'fit-width', newZoom: 2.37 }))
  expect(seam.requestZoom).not.toHaveBeenCalled()
})

test('signs marks and comments with the GitHub login, not "Guest"', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.config?.annotations?.annotationAuthor).toBe('ada-holm')
})

test("fetches no font: its UI is Holi's and the signature faces are bundled", async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.config?.fonts).toEqual(PDF_FONTS)
})

test('fetches no stamp library from the CDN', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.config?.stamp?.manifests).toEqual([])
})

test('loads the signature faces when the signature panel opens', async () => {
  const load = vi.fn(async () => [])
  Object.defineProperty(document, 'fonts', { value: { load }, configurable: true })
  mount()
  await screen.findByTestId('pdf')
  act(() => seam.sidebarCb!({ sidebarId: 'signature-panel' }))
  await waitFor(() => expect(load).toHaveBeenCalledTimes(4))
  expect(load).toHaveBeenCalledWith('16px "Dancing Script"')
  delete (document as { fonts?: unknown }).fonts
})

test('the signature panel says what placing a signature shares, while it is open', async () => {
  mount()
  await screen.findByTestId('pdf')
  const panel = document.createElement('div')
  panel.dataset.sidebarId = 'signature-panel'
  panel.innerHTML = '<div class="min-h-0"><div class="flex-col"><button>Create</button></div></div>'
  seam.shadow!.append(panel)

  act(() => seam.sidebarCb!({ sidebarId: 'signature-panel' }))
  await waitFor(() => expect(seam.shadow!.querySelector('[data-signature-note]')).not.toBeNull())
  const note = seam.shadow!.querySelector('.flex-col > [data-signature-note]')!
  expect(note.textContent).toBe(PDF_SIGNATURE_NOTE)
  expect(note.textContent!.length).toBeGreaterThan(40)

  panel.remove()
  act(() => seam.sidebarCb!({ sidebarId: '' }))
  await waitFor(() => expect(seam.shadow!.querySelector('[data-signature-note]')).toBeNull())
})

test('puts Signatures on the top bar', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.mergeSchema).toHaveBeenCalledTimes(1)
  const partial = seam.mergeSchema.mock.calls[0]![0] as {
    toolbars: Record<string, { items: { id: string; items?: { id: string }[] }[] }>
  }
  const right = partial.toolbars['main-toolbar']!.items.find((i) => i.id === 'right-group')!
  expect(right.items!.map((i) => i.id)).toEqual([
    'signature-button',
    'add-comment-button',
    'make-read-only-button',
    'make-editable-button',
    'search-button',
    'ask-agent-thread-button',
    'ask-agent-pdf-button',
  ])
  expect(seam.registerCommand.mock.invocationCallOrder[0]).toBeLessThan(
    seam.mergeSchema.mock.invocationCallOrder[0]!,
  )
  expect(seam.config?.icons).toHaveProperty('holi-lock')
  expect(seam.mergeSchema.mock.calls[0]![0]).toHaveProperty(
    'sidebars.comment-panel.width',
    `${DRAWER_WIDTH.default}px`,
  )
  const annotate = partial.toolbars['annotation-toolbar']!.items.find(
    (i) => i.id === 'annotation-tools',
  )!
  expect(annotate.items!.map((i) => i.id)).toEqual(['add-highlight'])
})

test("Add comment on the top bar is the viewer's comment tool, under its own name", async () => {
  mount()
  await screen.findByTestId('pdf')
  type Cmd = {
    id: string
    label: string
    icon: string
    action: (c: unknown) => void
    active: (c: unknown) => boolean
  }
  const add = (seam.registerCommand.mock.calls.map((c) => c[0]) as Cmd[]).find(
    (c) => c.id === 'holi:add-comment',
  )!
  expect(add.label).toBe('Add comment')
  expect(add.icon).toBe('message')
  add.action({ state: {}, documentId: 'doc' })
  expect(seam.execute).toHaveBeenCalledWith('annotation:add-comment', 'doc')
  const on = { plugins: { annotation: { documents: { doc: { activeToolId: 'textComment' } } } } }
  expect(add.active({ state: on, documentId: 'doc' })).toBe(true)
})

test('makes every mark read-only, then editable again, from the top bar', async () => {
  mount()
  await screen.findByTestId('pdf')
  type Cmd = {
    id: string
    visible: (c: unknown) => boolean
    disabled?: (c: unknown) => boolean
    action: (c: unknown) => void
  }
  const cmd = (id: string) =>
    (seam.registerCommand.mock.calls.map((c) => c[0]) as Cmd[]).find((c) => c.id === id)!
  const ctx = (objects: { id: string; pageIndex: number; type: number; flags: string[] }[]) => ({
    documentId: 'doc',
    state: {
      plugins: {
        annotation: {
          documents: {
            doc: { byUid: Object.fromEntries(objects.map((o) => [o.id, { object: o }])) },
          },
        },
      },
    },
  })
  const makeReadOnly = cmd('holi:make-marks-read-only')
  const makeEditable = cmd('holi:make-marks-editable')

  const open = ctx([
    { id: 'h', pageIndex: 0, type: 9, flags: ['print'] },
    { id: 's', pageIndex: 8, type: 13, flags: ['print'] },
    { id: 'l', pageIndex: 0, type: 2, flags: [] },
  ])
  expect(makeReadOnly.visible(open)).toBe(true)
  expect(makeReadOnly.disabled!(open)).toBe(false)
  expect(makeEditable.visible(open)).toBe(false)
  makeReadOnly.action(open)
  expect(seam.updateAnnotation.mock.calls).toEqual([
    [0, 'h', { flags: ['print', 'readOnly'] }],
    [8, 's', { flags: ['print', 'readOnly'] }],
  ])

  const locked = ctx([
    { id: 'h', pageIndex: 0, type: 9, flags: ['print', 'readOnly'] },
    { id: 'l', pageIndex: 0, type: 2, flags: [] },
  ])
  expect(makeReadOnly.visible(locked)).toBe(false)
  expect(makeEditable.visible(locked)).toBe(true)
  seam.updateAnnotation.mockClear()
  makeEditable.action(locked)
  expect(seam.updateAnnotation.mock.calls).toEqual([[0, 'h', { flags: ['print'] }]])

  expect(makeReadOnly.disabled!(ctx([{ id: 'l', pageIndex: 0, type: 2, flags: [] }]))).toBe(true)
})

test('asks for a signature alone, never initials as well', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.config?.signature?.mode).toBe('signature-only')
})

test('does not replace signatures from a viewer that could not load them', async () => {
  seam.savedSignatures.mockRejectedValue(new Error('unreadable'))
  mount()
  await screen.findByTestId('pdf')
  await waitFor(() => expect(seam.savedSignatures).toHaveBeenCalled())
  act(() => seam.entriesCb?.([{ id: 's2' }]))
  expect(seam.saveSignatures).not.toHaveBeenCalled()
})

test('loads the saved signatures, then saves every change to them', async () => {
  seam.savedSignatures.mockResolvedValue(JSON.stringify([{ id: 's1' }]))
  mount()
  await screen.findByTestId('pdf')
  await waitFor(() => expect(seam.loadEntries).toHaveBeenCalledTimes(1))
  expect(seam.loadEntries).toHaveBeenCalledWith([{ deserialized: { id: 's1' } }])
  expect(seam.saveSignatures).not.toHaveBeenCalled()

  await waitFor(() => expect(seam.entriesCb).not.toBeNull())
  act(() => seam.entriesCb!([{ id: 's1' }, { id: 's2' }]))
  expect(seam.saveSignatures).toHaveBeenCalledWith({
    entriesJson: JSON.stringify([{ serialized: { id: 's1' } }, { serialized: { id: 's2' } }]),
  })
})

test('writes the exported document back after a mark, and not before', async () => {
  mount()
  await screen.findByTestId('pdf')
  expect(seam.write).not.toHaveBeenCalled()
  expect(seam.annotationCb).not.toBeNull()

  act(() => seam.annotationCb!())
  await waitFor(() => expect(seam.write).toHaveBeenCalledTimes(1))
  const input = seam.write.mock.calls[0]![0] as { remote: string; path: string; bytes: Uint8Array }
  expect(input.remote).toBe(REMOTE)
  expect(input.path).toBe(PATH)
  expect(Array.from(input.bytes)).toEqual([1, 2, 3, 4])
})

test('a pending annotation save survives hiding the displayed PDF', async () => {
  const mounted = mount({ quietMs: 25 })
  await screen.findByTestId('pdf')
  act(() => seam.annotationCb!())

  mounted.rerender(
    <Provider store={store}>
      <PdfDocument path={PATH} visible={false} focused={false} quietMs={25} />
    </Provider>,
  )
  await waitFor(() => expect(seam.write).toHaveBeenCalledTimes(1), { timeout: 500 })
})

test('an in-flight save survives hiding and its own mtime suppresses a reload', async () => {
  let finishWrite!: (value: { updatedAt: string }) => void
  seam.write.mockReturnValue(new Promise((resolve) => (finishWrite = resolve)))
  const mounted = mount()
  await screen.findByTestId('pdf')
  act(() => seam.annotationCb!())
  await waitFor(() => expect(seam.write).toHaveBeenCalledTimes(1))

  mounted.rerender(
    <Provider store={store}>
      <PdfDocument path={PATH} visible={false} focused={false} quietMs={0} />
    </Provider>,
  )
  finishWrite({ updatedAt: 'T2' })
  await act(async () => Promise.resolve())
  act(() => store.set(snapshotAtom, snapshotWith('T2')))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(seam.read).toHaveBeenCalledTimes(1)

  act(() => store.set(snapshotAtom, snapshotWith('T3')))
  await waitFor(() => expect(seam.read).toHaveBeenCalledTimes(2))
})

test('an unmatched refresh during an annotation save reloads after the write resolves', async () => {
  let finishWrite!: (value: { updatedAt: string }) => void
  seam.write.mockReturnValue(new Promise((resolve) => (finishWrite = resolve)))
  mount()
  await screen.findByTestId('pdf')
  act(() => seam.annotationCb!())
  await waitFor(() => expect(seam.write).toHaveBeenCalledTimes(1))

  act(() => store.set(snapshotAtom, snapshotWith('T3')))
  finishWrite({ updatedAt: 'T2' })
  await waitFor(() => expect(seam.read).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-pdf-src', 'blob:holi/2'),
  )
})

test('an annotation-save failure is caught without closing the viewer', async () => {
  const error = new Error('disk unavailable')
  seam.write.mockRejectedValue(error)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const mounted = mount()
  await screen.findByTestId('pdf')

  act(() => seam.annotationCb!())
  await waitFor(() =>
    expect(log).toHaveBeenCalledWith(`[pdf] could not save marks into ${PATH}:`, error),
  )
  expect(screen.getByTestId('pdf')).toBeInTheDocument()
  const url = screen.getByTestId('pdf').getAttribute('data-pdf-src')!
  mounted.unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith(url)
})

test('its own write is not a reason to reload; a foreign change is', async () => {
  mount()
  await screen.findByTestId('pdf')
  act(() => seam.annotationCb!())
  await waitFor(() => expect(seam.write).toHaveBeenCalledTimes(1))

  act(() => store.set(snapshotAtom, snapshotWith('T2', 'own-save-digest')))
  await new Promise((r) => setTimeout(r, 0))
  expect(seam.read).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('pdf')).toHaveAttribute('data-pdf-src', 'blob:holi/1')

  act(() => store.set(snapshotAtom, snapshotWith('T3')))
  await waitFor(() => expect(seam.read).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-pdf-src', 'blob:holi/2'),
  )
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:holi/1')
})

test('a recognized keyboard shortcut is executed by the displayed PDF exactly once', async () => {
  mount()
  const viewer = await screen.findByTestId('pdf')

  const shortcut = createEvent.keyDown(viewer, { key: 'h' })
  fireEvent(viewer, shortcut)

  expect(shortcut.defaultPrevented).toBe(true)
  expect(seam.execute).toHaveBeenCalledTimes(1)
  expect(seam.execute).toHaveBeenCalledWith('h')
  expect(seam.keyboardExecutions).toEqual([{ owner: 'blob:holi/1', id: 'h' }])
  expect(seam.seen).not.toContain('h')

  fireEvent.keyDown(document.body, { key: 'h' })
  expect(seam.seen).not.toContain('h')

  fireEvent.keyDown(document.body, { key: 'j', metaKey: true })
  expect(seam.seen).toContain('j+meta')
})

test('an app shortcut the viewer also binds goes to the app, from inside the PDF or beside it', async () => {
  const previousPlatform = document.documentElement.dataset.platform
  document.documentElement.dataset.platform = 'mac'
  try {
    const selectTab = vi.fn()
    render(
      <Provider store={store}>
        <ShellShortcutHost
          tabIds={['first', 'pdf']}
          activeTabId="pdf"
          app="files"
          selectTab={selectTab}
        >
          <PdfDocument path={PATH} visible focused quietMs={0} />
        </ShellShortcutHost>
      </Provider>,
    )
    const viewer = await screen.findByTestId('pdf')

    fireEvent.keyDown(viewer, { key: '1', code: 'Digit1', metaKey: true })
    expect(selectTab).toHaveBeenCalledTimes(1)
    expect(selectTab).toHaveBeenCalledWith('first')

    fireEvent.keyDown(document.body, { key: '1', code: 'Digit1', metaKey: true })
    expect(selectTab).toHaveBeenCalledTimes(2)
    expect(seam.execute).not.toHaveBeenCalled()
  } finally {
    if (previousPlatform === undefined) delete document.documentElement.dataset.platform
    else document.documentElement.dataset.platform = previousPlatform
  }
})

test('a held app shortcut stays the app’s, even when the app declines the repeat', async () => {
  const previousPlatform = document.documentElement.dataset.platform
  document.documentElement.dataset.platform = 'mac'
  try {
    const selectTab = vi.fn()
    render(
      <Provider store={store}>
        <ShellShortcutHost
          tabIds={['pdf', 'last']}
          activeTabId="pdf"
          app="files"
          selectTab={selectTab}
        >
          <PdfDocument path={PATH} visible focused quietMs={0} />
        </ShellShortcutHost>
      </Provider>,
    )
    const viewer = await screen.findByTestId('pdf')

    fireEvent.keyDown(viewer, { key: '1', code: 'Digit1', metaKey: true, repeat: true })
    fireEvent.keyDown(viewer, { key: '1', code: 'Digit1', metaKey: true, isComposing: true })

    expect(selectTab).not.toHaveBeenCalled()
    expect(seam.execute).not.toHaveBeenCalled()
    expect(seam.keyboardExecutions).toEqual([])
  } finally {
    if (previousPlatform === undefined) delete document.documentElement.dataset.platform
    else document.documentElement.dataset.platform = previousPlatform
  }
})

test('opening a PDF focuses it, so ⌘F reaches its search, like a note focuses its editor', async () => {
  mount()
  const host = (await screen.findByTestId('pdf')).parentElement!
  expect(host).toHaveAttribute('tabindex', '-1')
  await waitFor(() => expect(document.activeElement).toBe(host))

  fireEvent.keyDown(document.activeElement!, { key: 'f', metaKey: true })
  expect(seam.keyboardExecutions).toEqual([{ owner: 'blob:holi/1', id: 'f+meta' }])
})

test('a retained PDF only takes focus while its pane is focused', async () => {
  const mounted = mount({ focused: false })
  const host = (await screen.findByTestId('pdf')).parentElement!
  expect(document.activeElement).not.toBe(host)

  mounted.rerender(
    <Provider store={store}>
      <PdfDocument path={PATH} visible focused quietMs={0} />
    </Provider>,
  )
  await waitFor(() => expect(document.activeElement).toBe(host))
})

test('a hidden viewer cannot handle keyboard shortcuts, while a displayed viewer can', async () => {
  const mounted = mount({ visible: false, focused: false })
  const viewer = await screen.findByTestId('pdf')
  fireEvent.keyDown(viewer, { key: 'h' })
  expect(seam.seen).not.toContain('h')

  mounted.rerender(
    <Provider store={store}>
      <PdfDocument path={PATH} visible focused quietMs={0} />
    </Provider>,
  )
  fireEvent.keyDown(viewer, { key: 'h' })
  expect(seam.keyboardExecutions).toEqual([{ owner: 'blob:holi/1', id: 'h' }])
  expect(seam.seen).not.toContain('h')
})

test('two displayed PDFs keep each other’s keyboard shortcuts; hiding one silences it', async () => {
  const mounted = render(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible focused quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible={true} focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  await waitFor(() => expect(screen.getAllByTestId('pdf')).toHaveLength(2))
  const viewers = screen.getAllByTestId('pdf')
  fireEvent.keyDown(viewers[0]!, { key: 'h' })
  expect(seam.keyboardExecutions).toEqual([
    { owner: viewers[0]!.getAttribute('data-pdf-src'), id: 'h' },
  ])
  expect(seam.seen).not.toContain('h')

  seam.seen.length = 0
  mounted.rerender(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible focused quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible={false} focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  fireEvent.keyDown(viewers[1]!, { key: 'h' })
  expect(seam.seen).not.toContain('h')
  seam.keyboardExecutions.length = 0
  fireEvent.keyDown(viewers[0]!, { key: 'h' })
  expect(seam.keyboardExecutions).toEqual([
    { owner: viewers[0]!.getAttribute('data-pdf-src'), id: 'h' },
  ])
  expect(seam.seen).not.toContain('h')
})

function commentRow() {
  const panel = document.createElement('div')
  panel.dataset.sidebarId = 'comment-panel'
  const row = document.createElement('div')
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = 'Add comment...'
  const send = document.createElement('button')
  send.disabled = true
  const sent: string[] = []
  let state = ''
  input.addEventListener('input', () => {
    state = input.value
    send.disabled = state.trim() === ''
  })
  send.addEventListener('click', () => {
    sent.push(state)
    state = ''
    input.value = ''
    send.disabled = true
  })
  row.append(input, send)
  panel.append(row)
  return { panel, row, input, send, sent }
}

test('a comment is written in a field that wraps, and sent through the viewer', async () => {
  mount()
  await screen.findByTestId('pdf')
  const { panel, row, input, sent } = commentRow()
  seam.shadow!.append(panel)
  const field = await waitFor(() => {
    const el = row.querySelector('textarea')
    expect(el).not.toBeNull()
    return el!
  })
  expect(field.placeholder).toBe('Add comment...')

  fireEvent.change(field, { target: { value: 'one\ntwo' } })
  expect(input.value).toBe('one two')
  expect(field.value).toBe('one two')

  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true })
  expect(sent).toEqual([])
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(sent).toEqual(['one two'])
  await waitFor(() => expect(field.value).toBe(''))

  fireEvent.keyDown(field, { key: 'Enter' })
  expect(sent).toEqual(['one two'])
})

test("focus the viewer gives its comment field goes to Holi's", async () => {
  mount()
  await screen.findByTestId('pdf')
  const { panel, row, input } = commentRow()
  seam.shadow!.append(panel)
  await waitFor(() => expect(row.querySelector('textarea')).not.toBeNull())
  act(() => input.focus())
  expect(seam.shadow!.activeElement).toBe(row.querySelector('textarea'))
})

function dockedPanel(id: string, text: string) {
  const panel = document.createElement('div')
  panel.dataset.sidebarId = id
  panel.className = 'border-l bg-bg-surface flex flex-col'
  panel.innerHTML = `<p>${text}</p>`
  return panel
}

test('a closing sidebar slides out: a stand-in plays the leave, then goes', async () => {
  let finish!: () => void
  const finished = new Promise<void>((resolve) => (finish = resolve))
  Element.prototype.getAnimations = () => [{ finished }] as unknown as Animation[]
  try {
    mount()
    await screen.findByTestId('pdf')
    const panel = dockedPanel('comment-panel', 'Page 9')
    seam.shadow!.append(panel)
    panel.remove()
    const stand = await waitFor(() => {
      const el = seam.shadow!.querySelector('.holi-sidebar-leaving')
      expect(el).not.toBeNull()
      return el!
    })
    expect(stand.textContent).toBe('Page 9')
    expect(stand.getAttribute('data-sidebar-id')).toBe('comment-panel')
    expect(stand.hasAttribute('inert')).toBe(true)

    finish()
    await waitFor(() => expect(seam.shadow!.querySelector('.holi-sidebar-leaving')).toBeNull())
  } finally {
    delete (Element.prototype as { getAnimations?: unknown }).getAnimations
  }
})

test('a sidebar opening where one is still leaving takes its place at once', async () => {
  Element.prototype.getAnimations = () =>
    [{ finished: new Promise(() => {}) }] as unknown as Animation[]
  try {
    mount()
    await screen.findByTestId('pdf')
    const panel = dockedPanel('comment-panel', 'Page 9')
    seam.shadow!.append(panel)
    panel.remove()
    await waitFor(() => expect(seam.shadow!.querySelector('.holi-sidebar-leaving')).not.toBeNull())
    seam.shadow!.append(dockedPanel('search-panel', 'Search'))
    await waitFor(() => expect(seam.shadow!.querySelector('.holi-sidebar-leaving')).toBeNull())
  } finally {
    delete (Element.prototype as { getAnimations?: unknown }).getAnimations
  }
})

test('⌘F puts the caret in the search field, and closing it gives focus back', async () => {
  mount()
  const host = (await screen.findByTestId('pdf')).parentElement!
  const panel = document.createElement('div')
  panel.dataset.sidebarId = 'search-panel'
  const field = document.createElement('input')
  field.type = 'text'
  panel.append(field)
  seam.shadow!.append(panel)

  act(() => seam.sidebarCb!({ sidebarId: 'search-panel' }))
  await waitFor(() => expect(seam.shadow!.activeElement).toBe(field))

  panel.remove()
  act(() => seam.sidebarCb!({ sidebarId: '' }))
  await waitFor(() => expect(document.activeElement).toBe(host))
})

test('Escape in the search field closes the search, like a find bar', async () => {
  mount()
  await screen.findByTestId('pdf')
  const panel = document.createElement('div')
  panel.dataset.sidebarId = 'search-panel'
  const field = document.createElement('input')
  field.type = 'text'
  panel.append(field)
  seam.shadow!.append(panel)
  const holi = vi.fn()
  document.addEventListener('keydown', holi)

  fireEvent.keyDown(field, { key: 'Escape' })
  expect(seam.execute).toHaveBeenCalledWith('panel:toggle-search')
  expect(holi).not.toHaveBeenCalled()

  fireEvent.keyDown(seam.shadow!.host, { key: 'Escape' })
  expect(seam.execute).toHaveBeenCalledTimes(1)
  document.removeEventListener('keydown', holi)
})

test('a reload after a foreign change does not take focus back', async () => {
  mount()
  const host = (await screen.findByTestId('pdf')).parentElement!
  await waitFor(() => expect(document.activeElement).toBe(host))
  const elsewhere = document.createElement('button')
  document.body.append(elsewhere)
  elsewhere.focus()

  act(() => store.set(snapshotAtom, snapshotWith('T3')))
  await waitFor(() =>
    expect(screen.getByTestId('pdf')).toHaveAttribute('data-pdf-src', 'blob:holi/2'),
  )
  expect(document.activeElement).toBe(elsewhere)
  elsewhere.remove()
})

test('a hidden earlier instance cannot steal a later displayed PDF shortcut', async () => {
  render(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible={false} focused={false} quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  await waitFor(() => expect(screen.getAllByTestId('pdf')).toHaveLength(2))
  const viewers = screen.getAllByTestId('pdf')

  fireEvent.keyDown(viewers[1]!, { key: 'h' })

  expect(seam.keyboardExecutions).toEqual([
    { owner: viewers[1]!.getAttribute('data-pdf-src'), id: 'h' },
  ])
  expect(seam.seen).not.toContain('h')
})

test('a PDF opened after another viewer registered its listener owns its shortcuts', async () => {
  const mounted = render(
    <Provider store={store}>
      <PdfDocument path={PATH} visible focused quietMs={0} />
    </Provider>,
  )
  await screen.findByTestId('pdf')
  mounted.rerender(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible focused quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  await waitFor(() => expect(screen.getAllByTestId('pdf')).toHaveLength(2))
  const viewers = screen.getAllByTestId('pdf')
  fireEvent.keyDown(viewers[1]!, { key: 'h' })
  expect(seam.keyboardExecutions).toEqual([
    { owner: viewers[1]!.getAttribute('data-pdf-src'), id: 'h' },
  ])
})

test('editable fields and unrecognized or disabled shortcuts pass through', async () => {
  mount()
  const viewer = await screen.findByTestId('pdf')
  const input = document.createElement('input')
  viewer.append(input)

  fireEvent.keyDown(input, { key: 'h' })
  fireEvent.keyDown(input, { key: 'Tab' })
  expect(seam.execute).not.toHaveBeenCalled()
  expect(seam.seen).not.toContain('h')
  expect(seam.seen).toContain('tab')

  fireEvent.keyDown(viewer, { key: 'j', metaKey: true })
  fireEvent.keyDown(viewer, { key: 'p', metaKey: true })
  expect(seam.seen).toContain('j+meta')
  expect(seam.seen).toContain('meta+p')
  expect(seam.execute).not.toHaveBeenCalled()
})

test('a disabled displayed PDF shortcut cannot fall through to another viewer listener', async () => {
  const mounted = render(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible={false} focused={false} quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  await waitFor(() => expect(screen.getAllByTestId('pdf')).toHaveLength(2))
  const viewers = screen.getAllByTestId('pdf')
  seam.disabledCommands[viewers[1]!.getAttribute('data-pdf-src')!] = ['meta+z']

  fireEvent.keyDown(viewers[1]!, { key: 'z', metaKey: true })
  expect(seam.keyboardExecutions).toEqual([])
  expect(seam.seen).not.toContain('meta+z')

  mounted.rerender(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible focused quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  const splitViewers = await screen.findAllByTestId('pdf')
  delete seam.disabledCommands[splitViewers[1]!.getAttribute('data-pdf-src')!]
  seam.disabledCommands[splitViewers[0]!.getAttribute('data-pdf-src')!] = ['meta+z']
  seam.seen.length = 0
  fireEvent.keyDown(splitViewers[0]!, { key: 'z', metaKey: true })
  expect(seam.keyboardExecutions).toEqual([])
  expect(seam.seen).not.toContain('meta+z')
})

test('a displayed split member executes its shortcut once, regardless of focus', async () => {
  render(
    <Provider store={store}>
      <>
        <PdfDocument path={PATH} visible focused quietMs={0} />
        <PdfDocument path="docs/other.pdf" visible focused={false} quietMs={0} />
      </>
    </Provider>,
  )
  await waitFor(() => expect(screen.getAllByTestId('pdf')).toHaveLength(2))
  const viewers = screen.getAllByTestId('pdf')

  fireEvent.keyDown(viewers[1]!, { key: 'h' })

  expect(seam.execute).toHaveBeenCalledTimes(1)
  expect(seam.keyboardExecutions).toEqual([
    { owner: viewers[1]!.getAttribute('data-pdf-src'), id: 'h' },
  ])
})

test('a disabled viewer command is not claimed, so ⌘P still reaches Holi', async () => {
  mount()
  await screen.findByTestId('pdf')
  const palette = vi.fn()
  window.addEventListener('keydown', palette)
  fireEvent.keyDown(document.body, { key: 'p', metaKey: true })
  window.removeEventListener('keydown', palette)
  expect(palette).toHaveBeenCalledTimes(1)
})

test('unmounting revokes the object URL', async () => {
  const { unmount } = mount()
  await screen.findByTestId('pdf')
  unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:holi/1')
})

test('asks the agent about the selected comment, or about the PDF, pasting and never submitting', async () => {
  mount()
  await screen.findByTestId('pdf')
  type Cmd = {
    id: string
    label: string
    visible: (c: unknown) => boolean
    disabled?: (c: unknown) => boolean
    action: (c: unknown) => void
  }
  const cmd = (id: string) =>
    (seam.registerCommand.mock.calls.map((c) => c[0]) as Cmd[]).find((c) => c.id === id)!
  const at = (iso: string) => new Date(iso)
  const rect = (y: number) => ({ origin: { x: 10, y }, size: { width: 50, height: 10 } })
  const objects = [
    {
      id: 'h',
      type: 9,
      pageIndex: 3,
      rect: rect(100),
      author: 'Ada Holm',
      created: at('2026-09-22T14:10:00'),
      contents: 'Should be 30 days.',
      custom: { text: 'payment within 60 days' },
    },
    {
      id: 'r',
      type: 1,
      pageIndex: 3,
      rect: rect(100),
      author: 'Bo Lind',
      created: at('2026-09-22T15:02:00'),
      contents: 'Agreed.',
      inReplyToId: 'h',
    },
    {
      id: 'n',
      type: 1,
      pageIndex: 6,
      rect: rect(50),
      author: 'Bo Lind',
      created: at('2026-09-23T09:41:00'),
      contents: 'Is this standard?',
    },
    { id: 'l', type: 2, pageIndex: 0, rect: rect(0) },
  ]
  const stateWith = (selected: string | null, objs: { id: string }[] = objects) => ({
    plugins: {
      annotation: {
        documents: {
          doc: {
            byUid: Object.fromEntries(objs.map((o) => [`uid-${o.id}`, { object: o }])),
            selectedUids: selected === null ? [] : [`uid-${selected}`],
          },
        },
      },
    },
  })
  const ctx = (state: unknown) => ({ documentId: 'doc', state })
  const thread = cmd('holi:ask-agent-thread')
  const pdf = cmd('holi:ask-agent-pdf')
  expect(thread.label).toBe('Ask agent about this comment')
  expect(pdf.label).toBe('Ask agent about this PDF')

  expect(thread.visible(ctx(stateWith(null)))).toBe(false)
  expect(pdf.visible(ctx(stateWith(null)))).toBe(true)
  expect(pdf.disabled).toBeUndefined()
  expect(thread.visible(ctx(stateWith('h')))).toBe(true)
  expect(thread.visible(ctx(stateWith('r')))).toBe(true)
  expect(pdf.visible(ctx(stateWith('h')))).toBe(false)
  expect(thread.visible(ctx(stateWith('l')))).toBe(false)
  const replacement = [
    { id: 'c', type: 14, pageIndex: 0, rect: rect(10), contents: '30 days' },
    { id: 's', type: 12, pageIndex: 0, rect: rect(10), inReplyToId: 'c', replyType: 2 },
  ]
  expect(thread.visible(ctx(stateWith('s', replacement)))).toBe(true)

  seam.store = stateWith(null)
  act(() => pdf.action(ctx(seam.store)))
  const field = await screen.findByLabelText(/Instructions for the agent/)
  fireEvent.change(field, { target: { value: 'Summarise this.' } })
  fireEvent.keyDown(field, { key: 'Enter', metaKey: true })
  await waitFor(() => expect(seam.send).toHaveBeenCalledTimes(1))
  expect(seam.send.mock.calls[0]![0]).toEqual({
    text: 'Summarise this.\n\n[From docs/case.pdf, 2 comments: holi pdf comments docs/case.pdf]',
    target: 'new',
  })
  await waitFor(() =>
    expect(screen.queryByLabelText(/Instructions for the agent/)).not.toBeInTheDocument(),
  )

  seam.store = stateWith(null, [objects[3]!])
  act(() => pdf.action(ctx(seam.store)))
  fireEvent.keyDown(await screen.findByLabelText(/Instructions for the agent/), {
    key: 'Enter',
    metaKey: true,
  })
  await waitFor(() => expect(seam.send).toHaveBeenCalledTimes(2))
  expect((seam.send.mock.calls[1]![0] as { text: string }).text).toBe('[From docs/case.pdf]')
  await waitFor(() =>
    expect(screen.queryByLabelText(/Instructions for the agent/)).not.toBeInTheDocument(),
  )

  seam.store = stateWith('r')
  act(() => thread.action(ctx(seam.store)))
  const again = await screen.findByLabelText(/Instructions for the agent/)
  fireEvent.change(again, { target: { value: 'Resolve this.' } })
  fireEvent.keyDown(again, { key: 'Enter', metaKey: true })
  await waitFor(() => expect(seam.send).toHaveBeenCalledTimes(3))
  expect((seam.send.mock.calls[2]![0] as { text: string }).text).toBe(
    [
      'Resolve this.',
      '',
      '[From docs/case.pdf, 1 comment]',
      '',
      'Page 4, highlight on "payment within 60 days"',
      '  Ada Holm, 2026-09-22 14:10',
      '  > Should be 30 days.',
      '  Reply, Bo Lind, 2026-09-22 15:02',
      '  > Agreed.',
    ].join('\n'),
  )
})

test('keeps the text and says why when an ask is refused', async () => {
  mount()
  await screen.findByTestId('pdf')
  const pdf = (
    seam.registerCommand.mock.calls.map((c) => c[0]) as {
      id: string
      action: (c: unknown) => void
    }[]
  ).find((c) => c.id === 'holi:ask-agent-pdf')!
  seam.store = {
    plugins: {
      annotation: {
        documents: {
          doc: {
            byUid: {
              u: {
                object: {
                  id: 'n',
                  type: 1,
                  pageIndex: 0,
                  rect: { origin: { x: 0, y: 0 }, size: { width: 1, height: 1 } },
                  contents: 'Hi.',
                },
              },
            },
          },
        },
      },
    },
  }
  seam.send.mockResolvedValue({ ok: false, message: 'That session has ended.' })
  act(() => pdf.action({ documentId: 'doc', state: seam.store }))
  const field = await screen.findByLabelText(/Instructions for the agent/)
  fireEvent.change(field, { target: { value: 'Look at this' } })
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  expect(await screen.findByRole('alert')).toHaveTextContent('That session has ended.')
  expect(field).toHaveValue('Look at this')
})

test('a retained hidden PDF leaves another view’s key handler intact', async () => {
  mount({ visible: false })
  await screen.findByTestId('pdf')
  const editor = document.createElement('div')
  const onKey = vi.fn()
  editor.addEventListener('keydown', onKey)
  document.body.append(editor)
  try {
    fireEvent.keyDown(editor, { key: 'h' })
    expect(onKey).toHaveBeenCalledTimes(1)
    expect(seam.seen).not.toContain('h')
    expect(seam.keyboardExecutions).toEqual([])
  } finally {
    editor.remove()
  }
})
