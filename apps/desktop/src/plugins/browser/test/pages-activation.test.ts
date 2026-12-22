import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { createPluginHost, type OpenVault } from '../../../main/plugin-host/host'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import type { PluginEvent } from '../../../main/plugin-host/events'
import { browserMain } from '../main/index'
import { presentation } from './hint-presentation'
import type { FrameAddress } from '../main/frame-addressing'
import type { PageHintEvent } from '../shared/page'
import { testCredentials } from '../../../../test/helpers/credentials'

const childWorldFixture = vi.hoisted(() => {
  let live = true
  const address = Object.freeze({}) as FrameAddress
  return {
    enabled: false,
    world: {
      key: address,
      address,
      current: () => live,
      visibleClip: async (): Promise<{
        left: number
        top: number
        right: number
        bottom: number
      } | null> => null,
      evaluate: async <T>(expression: string): Promise<T> =>
        (expression.includes('__holiPage.hints.poll(') ? [] : false) as T,
      projectDirectPoints: async (points: ReadonlyArray<{ x: number; y: number }>) =>
        points.map(() => null),
      clickDirect: async () => false,
      dispose: () => {
        live = false
      },
    },
    reset: () => {
      live = true
      childWorldFixture.enabled = false
    },
  }
})
vi.mock('../main/child-frame-vim', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../main/child-frame-vim')>()
  return {
    ...actual,
    createChildFrameVim: (...args: Parameters<typeof actual.createChildFrameVim>) => {
      const real = actual.createChildFrameVim(...args)
      return {
        ...real,
        hintWorlds: () =>
          Promise.resolve(childWorldFixture.enabled ? [childWorldFixture.world] : []),
      }
    },
  }
})

const native = vi.hoisted(() => ({
  views: [] as any[],
  menus: [] as any[],
  pageZoom: 1,
  shellZoom: 1,
  blockingInstalled: false,
  externalDebugger: false,
  commandGate: null as Promise<void> | null,
}))
vi.mock('electron', () => {
  class WebContentsView {
    webContents = Object.assign(new EventTarget(), {
      debugger: Object.assign(new EventEmitter(), {
        attached: native.externalDebugger,
        isAttached() {
          return this.attached
        },
        attach() {
          this.attached = true
        },
        detach() {
          this.attached = false
          EventEmitter.prototype.emit.call(this, 'detach')
        },
        async sendCommand(method: string) {
          await native.commandGate
          if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '1' }
          return {}
        },
      }),
      isDestroyed: () => false,
      isFocused: vi.fn(() => true),
      getZoomFactor: () => native.pageZoom,
      mainFrame: { frames: [] },
      focusedFrame: null,
      getURL: () => 'https://example.com/',
      getTitle: () => 'Example',
      isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      setWindowOpenHandler: vi.fn(),
      sendInputEvent: vi.fn(),
      close: vi.fn(),
      cut: vi.fn(),
      copy: vi.fn(),
      paste: vi.fn(),
      reload: vi.fn(),
      stop: vi.fn(),
      loadURL: vi.fn(async () => {}),
      setZoomFactor: vi.fn(),
      executeJavaScriptInIsolatedWorld: vi.fn(
        async (_world: number, scripts: { code: string }[]) => {
          const code = scripts.at(-1)?.code ?? ''
          if (code.includes('__holiPage.read('))
            return {
              title: 'Popup',
              url: 'https://example.com/new',
              text: 'loaded popup',
              truncated: false,
            }
          if (code.includes('__holiPage.vim.rearm()')) return 'document-nonce'
          if (code.includes('__holiPage.vim.mode()')) return { revision: 1, mode: 'insert' }
          if (code.includes('__holiPage.hints.discover('))
            return [{ id: 'control', label: 'Continue', x: 5, y: 6 }]
          if (code.includes('__holiPage.hints.present(')) return true
          if (code.includes('__holiPage.hints.activate(')) return { x: 5, y: 6, field: false }
          if (code.includes('__holiPage.hints.validatePoint(')) return true
          if (code.includes('__holiPage.hints.enterInsert(')) return true
          if (code.includes('__holiPage.vim.configure(') || code.includes('__holiPage.vim.reset('))
            return true
          return undefined
        },
      ),
      on: vi.fn(function (this: any, event: string, callback: (...args: any[]) => void) {
        this.listeners ??= new Map()
        this.listeners.set(event, callback)
      }),
      off: vi.fn(function (this: any, event: string) {
        this.listeners?.delete(event)
      }),
      emit: function (this: any, event: string, ...args: any[]) {
        const nativeEvent = {
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true
          },
        }
        this.listeners?.get(event)?.(nativeEvent, ...args)
        return nativeEvent
      },
    })
    setBackgroundColor = vi.fn()
    bounds = { x: 0, y: 0, width: 0, height: 0 }
    setBounds = vi.fn((bounds: typeof this.bounds) => {
      this.bounds = { ...bounds }
    })
    getBounds = vi.fn(() => ({ ...this.bounds }))
    constructor() {
      native.views.push(this)
      Object.assign(this, { blockingWasInstalled: native.blockingInstalled })
    }
  }
  return {
    WebContentsView,
    app: { getName: () => 'Holi' },
    session: {
      fromPartition: () => ({
        setUserAgent: vi.fn(),
        getUserAgent: () => 'test',
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: {
          onBeforeRequest: vi.fn(() => {
            native.blockingInstalled = true
          }),
        },
      }),
    },
    Menu: {
      buildFromTemplate: (items: any[]) => {
        const menu = { items, popup: vi.fn(), closePopup: vi.fn(), once: vi.fn() }
        native.menus.push(menu)
        return menu
      },
    },
    clipboard: { writeText: vi.fn() },
    shell: { openExternal: vi.fn() },
  }
})

const win = () => {
  const children: any[] = []
  return {
    children,
    isDestroyed: () => false,
    isVisible: () => true,
    contentView: {
      addChildView: (view: any) => children.push(view),
      removeChildView: (view: any) => {
        const at = children.indexOf(view)
        if (at >= 0) children.splice(at, 1)
      },
    },
    webContents: Object.assign(new EventEmitter(), {
      focus: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomFactor: () => native.shellZoom,
    }),
  } as any
}

describe('browser page activation', () => {
  beforeEach(() => {
    childWorldFixture.reset()
    native.views.length = 0
    native.menus.length = 0
    native.pageZoom = 1
    native.shellZoom = 1
    native.externalDebugger = false
    native.blockingInstalled = false
  })

  it('installs request filtering before creating the first guest', async () => {
    const { createPages } = await import('../main/pages')
    const pages = createPages({
      window: () => win(),
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: () => {},
      hints: () => {},
    })
    await pages.open({ id: 'first', reveal: false })
    expect(native.views[0].blockingWasInstalled).toBe(true)
    pages.dispose()
  })

  it('keeps ordinary navigation working without taking over an external debugger', async () => {
    const { createPages } = await import('../main/pages')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    native.externalDebugger = true
    const pages = createPages({
      window: () => null,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: () => {},
      hints: () => {},
    })
    try {
      await pages.open({ url: 'https://example.com/', reveal: false })
      expect(native.views[0].webContents.loadURL).toHaveBeenCalledWith('https://example.com/')
      expect(native.views[0].webContents.debugger.isAttached()).toBe(true)
    } finally {
      pages.dispose()
      warning.mockRestore()
    }
  })

  it('requires an exact live native capture before handing focus to a split pane', async () => {
    const { createPages } = await import('../main/pages')
    const events: PageHintEvent[] = []
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, mode) => modes.push(mode),
      hints: (event) => events.push(event),
    })
    const window = win()
    try {
      await pages.open({ id: 'hints', reveal: false })
      const wc = native.views[0].webContents
      wc.emit('did-finish-load')
      await new Promise<void>((resolve) => setImmediate(resolve))
      const original = wc.executeJavaScriptInIsolatedWorld.getMockImplementation()!
      let queued = [{ type: 'request', capture: 1 }]
      let current: () => Promise<boolean> = async () => true
      wc.executeJavaScriptInIsolatedWorld.mockImplementation(
        (world: number, scripts: { code: string }[]) => {
          const code = scripts.at(-1)?.code ?? ''
          if (code.includes('__holiPage.hints.poll(')) return Promise.resolve(queued.splice(0))
          if (code.includes('__holiPage.hints.currentCapture(')) return current()
          return original(world, scripts)
        },
      )
      pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
      await vi.waitFor(() => expect(events.some((event) => event.type === 'request')).toBe(true))
      const request = events.find((event) => event.type === 'request')!
      const { tab, nonce, attachment, request: number, origin } = request
      const scope = { tab, nonce, attachment, request: number }
      expect(await pages.hintRequestCurrent(scope, origin)).toBe(true)
      expect(await pages.hintRequestCurrent(scope, 'old-origin')).toBe(false)
      expect(await pages.hintRequestCurrent({ ...scope, attachment: 'old' }, origin)).toBe(false)
      wc.isFocused.mockReturnValue(false)
      expect(await pages.hintRequestCurrent(scope, origin)).toBe(false)
      wc.isFocused.mockReturnValue(true)
      current = async () => false
      expect(await pages.hintRequestCurrent(scope, origin)).toBe(false)
      let resolve!: (value: boolean) => void
      current = () =>
        new Promise<boolean>((done) => {
          resolve = done
        })
      const delayed = pages.hintRequestCurrent(scope, origin)
      wc.isFocused.mockReturnValue(false)
      resolve(true)
      expect(await delayed).toBe(false)
      wc.isFocused.mockReturnValue(true)
      current = async () => true
      await pages.clearHints(scope)
      expect(await pages.hintRequestCurrent(scope, origin)).toBe(false)
    } finally {
      pages.dispose()
    }
  })

  it('projects page-CSS targets through page and shell zoom into renderer coordinates', async () => {
    const { createPages } = await import('../main/pages')
    native.pageZoom = 2
    native.shellZoom = 1.5
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, snapshot) => modes.push(snapshot),
    })
    await pages.open({ id: 'hints', reveal: false })
    const view = native.views[0]
    view.webContents.emit('did-finish-load')
    await new Promise<void>((resolve) => setImmediate(resolve))
    pages.place('hints', { x: 10, y: 20, width: 100, height: 100 })
    await new Promise<void>((resolve) => setImmediate(resolve))

    const result = await pages.discoverHints({
      tab: 'hints',
      nonce: modes.at(-1)!.nonce,
      attachment: modes.at(-1)!.attachment,
      request: 1,
    })

    expect(result?.targets[0]).toMatchObject({ x: 50 / 3, y: 28 })
    expect(
      await pages.presentHints(
        result!.owner,
        1,
        [{ id: result!.targets[0]!.id, key: 'a' }],
        'light',
        presentation,
      ),
    ).toBe(true)
    expect(await pages.activateHint(result!.owner, result!.targets[0]!.id)).toBe(true)
    expect(view.webContents.sendInputEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mouseMove', x: 10, y: 12 }),
    )
    pages.dispose()
  })

  it('rejects a field target moved during insert-mode handoff and accepts a fresh discovery', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, mode) => modes.push(mode),
    })
    await pages.open({ id: 'hints', reveal: false })
    const view = native.views[0]
    view.webContents.emit('did-finish-load')
    await new Promise<void>((resolve) => setImmediate(resolve))
    pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const mode = modes.at(-1)!
    let x = 5
    let movedDuringHandoff = false
    let handoff!: () => void
    const waiting = new Promise<void>((resolve) => (handoff = resolve))
    view.webContents.executeJavaScriptInIsolatedWorld.mockImplementation(
      async (_world: number, scripts: { code: string }[]) => {
        const code = scripts.at(-1)?.code ?? ''
        if (code.includes('__holiPage.hints.discover('))
          return [{ id: 'field', label: 'Field', x: 5, y: 6 }]
        if (code.includes('__holiPage.hints.activate(')) return { x, y: 6, field: true }
        if (code.includes('__holiPage.hints.enterInsert(')) {
          if (!movedDuringHandoff) {
            await waiting
            x = 8
            movedDuringHandoff = true
          }
          return true
        }
        if (code.includes('__holiPage.hints.validatePoint(')) return true
        if (code.includes('__holiPage.hints.present(')) return true
        return true
      },
    )
    try {
      await pages.configureVim('hints', true, 1, mode.nonce, mode.attachment)
      const scope = {
        tab: 'hints',
        nonce: mode.nonce,
        attachment: mode.attachment,
        request: 1,
      }
      const first = await pages.discoverHints(scope)
      const activation = pages.activateHint(first!.owner, 'field')
      await new Promise<void>((resolve) => setImmediate(resolve))
      handoff()
      expect(await activation).toBe(false)
      expect(view.webContents.sendInputEvent).not.toHaveBeenCalled()

      x = 5
      const fresh = await pages.discoverHints({ ...scope, request: 2 })
      expect(await pages.activateHint(fresh!.owner, 'field')).toBe(true)
      expect(view.webContents.sendInputEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'mouseDown', x: 5, y: 6 }),
      )
    } finally {
      pages.dispose()
    }
  })

  it('does not send input when the rounded native click point is occluded', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, mode) => modes.push(mode),
    })
    try {
      await pages.open({ id: 'hints', reveal: false })
      const view = native.views[0]
      view.webContents.emit('did-finish-load')
      await new Promise<void>((resolve) => setImmediate(resolve))
      pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
      await new Promise<void>((resolve) => setImmediate(resolve))
      const mode = modes.at(-1)!
      view.webContents.executeJavaScriptInIsolatedWorld.mockImplementation(
        async (_world: number, scripts: { code: string }[]) => {
          const code = scripts.at(-1)?.code ?? ''
          if (code.includes('__holiPage.hints.discover('))
            return [{ id: 'target', label: 'Target', x: 5.2, y: 6.2 }]
          if (code.includes('__holiPage.hints.activate(')) return { x: 5.2, y: 6.2, field: false }
          if (code.includes('__holiPage.hints.validatePoint(')) return false
          if (code.includes('__holiPage.hints.present(')) return true
          return true
        },
      )
      await pages.configureVim('hints', true, 1, mode.nonce, mode.attachment)
      const result = await pages.discoverHints({
        tab: 'hints',
        nonce: mode.nonce,
        attachment: mode.attachment,
        request: 1,
      })
      expect(await pages.activateHint(result!.owner, 'target')).toBe(false)
      expect(view.webContents.sendInputEvent).not.toHaveBeenCalled()
    } finally {
      pages.dispose()
    }
  })

  it('keeps root hints available when a child frame has no visible clip', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, snapshot) => modes.push(snapshot),
    })
    try {
      await pages.open({ id: 'hints', reveal: false })
      const view = native.views[0]
      view.webContents.emit('did-finish-load')
      await new Promise<void>((resolve) => setImmediate(resolve))
      pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
      await new Promise<void>((resolve) => setImmediate(resolve))
      const mode = modes.at(-1)!
      await pages.configureVim('hints', true, 1, mode.nonce, mode.attachment)
      childWorldFixture.enabled = true

      const result = await pages.discoverHints({
        tab: 'hints',
        nonce: mode.nonce,
        attachment: mode.attachment,
        request: 1,
      })

      expect(result?.targets).toHaveLength(1)
      const target = result!.targets[0]!
      expect(
        await pages.presentHints(
          result!.owner,
          1,
          [{ id: target.id, key: 'a' }],
          'light',
          presentation,
        ),
      ).toBe(true)
      expect(await pages.activateHint(result!.owner, target.id)).toBe(true)
      expect(view.webContents.sendInputEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'mouseMove', x: 5, y: 6 }),
      )
      expect(childWorldFixture.world.current()).toBe(false)
    } finally {
      pages.dispose()
    }
  })

  it('releases child key capture when discovery is cleared before its result arrives', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, mode) => modes.push(mode),
    })
    let captured = false
    let release!: (targets: { id: string; label: string; x: number; y: number }[]) => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const clip = vi
      .spyOn(childWorldFixture.world, 'visibleClip')
      .mockResolvedValue({ left: 0, top: 0, right: 100, bottom: 100 })
    const evaluate = vi
      .spyOn(childWorldFixture.world, 'evaluate')
      .mockImplementation(async <T>(expression: string): Promise<T> => {
        if (expression.includes('__holiPage.hints.discover(')) {
          captured = true
          entered()
          return (await new Promise((resolve) => {
            release = resolve as typeof release
          })) as T
        }
        if (expression.includes('__holiPage.hints.clear(')) captured = false
        return true as T
      })
    try {
      await pages.open({ id: 'hints', reveal: false })
      native.views[0].webContents.emit('did-finish-load')
      await new Promise<void>((resolve) => setImmediate(resolve))
      pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
      await new Promise<void>((resolve) => setImmediate(resolve))
      const mode = modes.at(-1)!
      await pages.configureVim('hints', true, 1, mode.nonce, mode.attachment)
      childWorldFixture.enabled = true
      const scope = { tab: 'hints', nonce: mode.nonce, attachment: mode.attachment, request: 1 }
      const pending = pages.discoverHints(scope)
      await started
      await pages.clearHints(scope)
      release([{ id: 'child', label: 'Child', x: 5, y: 6 }])
      expect(await pending).toBeNull()
      expect(captured).toBe(false)
    } finally {
      pages.dispose()
      clip.mockRestore()
      evaluate.mockRestore()
    }
  })

  it('does not resurrect a discovery after its native request was cleared', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const modes: { nonce: string; attachment: string }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, snapshot) => modes.push(snapshot),
    })
    await pages.open({ id: 'hints', reveal: false })
    const view = native.views[0]
    view.webContents.emit('did-finish-load')
    await new Promise<void>((resolve) => setImmediate(resolve))
    pages.place('hints', { x: 0, y: 0, width: 100, height: 100 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const mode = modes.at(-1)!
    let resolveDiscovery!: (value: { id: string; label: string; x: number; y: number }[]) => void
    view.webContents.executeJavaScriptInIsolatedWorld.mockImplementation(
      async (_world: number, scripts: { code: string }[]) => {
        const code = scripts.at(-1)?.code ?? ''
        if (code.includes('__holiPage.hints.discover('))
          return await new Promise((resolve) => {
            resolveDiscovery = resolve
          })
        return undefined
      },
    )
    const scope = { tab: 'hints', nonce: mode.nonce, attachment: mode.attachment, request: 1 }
    const pending = pages.discoverHints(scope)
    await pages.clearHints(scope)
    resolveDiscovery([{ id: '0', label: 'Continue', x: 5, y: 6 }])
    expect(await pending).toBeNull()
    expect(await pages.discoverHints(scope)).toBeNull()
    pages.dispose()
  })

  it('fences browser Vim configuration across A-B-A attachment changes', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const snapshots: {
      nonce: string
      attachment: string
      revision: number
      mode: 'insert' | 'normal'
    }[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: (_id, snapshot) => snapshots.push(snapshot),
    })
    await pages.open({ id: 'vim', reveal: false })
    const view = native.views[0]
    view.webContents.emit('did-finish-load')
    await new Promise<void>((resolve) => setImmediate(resolve))
    pages.place('vim', { x: 0, y: 0, width: 100, height: 100 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const first = snapshots.at(-1)!
    await pages.configureVim('vim', true, 2, first.nonce, first.attachment)
    await pages.configureVim('vim', false, 3, first.nonce, first.attachment)
    const afterDisable = view.webContents.executeJavaScriptInIsolatedWorld.mock.calls.filter(
      ([, scripts]: [number, { code: string }[]]) =>
        scripts.at(-1)?.code.includes('__holiPage.vim.configure('),
    ).length
    await pages.configureVim('vim', true, 2, first.nonce, first.attachment)
    await pages.configureVim('vim', true, 3, first.nonce, first.attachment)
    expect(
      view.webContents.executeJavaScriptInIsolatedWorld.mock.calls.filter(
        ([, scripts]: [number, { code: string }[]]) =>
          scripts.at(-1)?.code.includes('__holiPage.vim.configure('),
      ),
    ).toHaveLength(afterDisable)
    pages.place('vim', null)
    pages.place('vim', { x: 0, y: 0, width: 100, height: 100 })
    await new Promise<void>((resolve) => setImmediate(resolve))
    const second = snapshots.at(-1)!
    expect(second.attachment).not.toBe(first.attachment)
    const configCalls = () =>
      view.webContents.executeJavaScriptInIsolatedWorld.mock.calls.filter(
        ([, scripts]: [number, { code: string }[]]) =>
          scripts.at(-1)?.code.includes('__holiPage.vim.configure('),
      ).length
    const beforeStale = configCalls()
    await pages.configureVim('vim', true, 2, first.nonce, first.attachment)
    expect(configCalls()).toBe(beforeStale)
    await pages.configureVim('vim', true, 1, second.nonce, second.attachment)
    expect(configCalls()).toBe(beforeStale + 1)
    pages.dispose()
  })

  it.each(['configuration', 'focus', 'document', 'native-view'] as const)(
    'retires queued Vim mode delivery after %s ownership changes',
    async (change) => {
      const { createPages } = await import('../main/pages')
      const window = win()
      const emitted: { nonce: string; attachment: string; guard: () => boolean }[] = []
      const pages = createPages({
        window: () => window,
        presentationLease: () => () => true,
        changed: () => {},
        address: () => {},
        key: () => {},
        reveal: () => {},
        vimMode: (_id, snapshot, guard) => emitted.push({ ...snapshot, guard: guard! }),
      })
      let restoreNativeView: (() => void) | undefined
      try {
        await pages.open({ id: 'queued', reveal: false })
        const wc = native.views[0].webContents
        wc.emit('did-finish-load')
        await new Promise<void>((resolve) => setImmediate(resolve))
        pages.place('queued', { x: 0, y: 0, width: 100, height: 100 })
        await new Promise<void>((resolve) => setImmediate(resolve))
        const queued = emitted.at(-1)!
        expect(queued.guard()).toBe(true)
        if (change === 'configuration') {
          await pages.configureVim('queued', true, 1, queued.nonce, queued.attachment)
        } else if (change === 'focus') {
          wc.focusedFrame = { detached: false }
        } else if (change === 'document') {
          wc.listeners.get('did-start-navigation')({ isMainFrame: true, isSameDocument: false })
        } else {
          native.views[0].webContents = undefined
          restoreNativeView = () => {
            native.views[0].webContents = wc
          }
        }
        expect(queued.guard()).toBe(false)
      } finally {
        restoreNativeView?.()
        pages.dispose()
      }
    },
  )

  it('rearms ownership in one page call only for top-document navigation', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const snapshots = vi.fn()
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
      vimMode: snapshots,
    })
    try {
      await pages.open({ id: 'vim', reveal: false })
      pages.place('vim', { x: 0, y: 0, width: 100, height: 100 })
      const wc = native.views[0].webContents
      wc.emit('did-navigate-in-page', 'https://example.com/#child', false)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(wc.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
      wc.emit('did-navigate-in-page', 'https://example.com/#parent', true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      const calls = wc.executeJavaScriptInIsolatedWorld.mock.calls
      expect(calls[0][1][0].code).toMatch(/__holiPage\.vim\.rearm\(\)$/)
      expect(calls).toHaveLength(2)
      expect(calls[1][1][0].code).toMatch(/__holiPage\.vim\.mode\(\)$/)
      expect(snapshots).toHaveBeenCalledWith(
        'vim',
        expect.objectContaining({ nonce: 'document-nonce', mode: 'insert' }),
        expect.any(Function),
      )
    } finally {
      pages.dispose()
    }
  })

  it('requires fresh placement after hide and binds delayed actions to the exact attachment', async () => {
    const { createPages } = await import('../main/pages')
    let presentation = true
    const window = win()
    const reveal = vi.fn()
    const admitted: (() => boolean)[] = []
    const keys = vi.fn((_id: string, _key: unknown, guard?: () => boolean) => {
      if (guard) admitted.push(guard)
    })
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => presentation,
      changed: () => {},
      reveal,
      address: () => {},
      key: keys,
    })
    await pages.open({ id: 'same', reveal: false })
    pages.place('same', { x: 0, y: 0, width: 100, height: 100 })
    const first = native.views[0]
    const oldPlacement = pages.placementGuard('same', () => presentation)
    first.webContents.emit('before-input-event', {
      type: 'keyDown',
      key: 'q',
      code: 'KeyQ',
      control: true,
      meta: true,
      shift: false,
      alt: false,
    })
    expect(admitted).toHaveLength(1)
    expect(window.children).toEqual([first])
    pages.place('same', null)
    expect(oldPlacement()).toBe(true)
    expect(admitted[0]!()).toBe(false)
    expect(window.children).toEqual([])
    pages.place('same', { x: 0, y: 0, width: 100, height: 100 })
    expect(window.children).toEqual([first])
    pages.close('same')
    expect(oldPlacement()).toBe(false)
    await pages.open({ id: 'same', reveal: false })
    expect(native.views).toHaveLength(2)
    pages.place('same', { x: 0, y: 0, width: 100, height: 100 })
    expect(window.children).toEqual([native.views[1]])
    pages.dispose()
  })

  it('does not revive queued popup reveal when the source tab is reattached', async () => {
    const { createPages } = await import('../main/pages')
    const window = win()
    const guards: (() => boolean)[] = []
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => true,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: (_id, guard) => {
        if (guard) guards.push(guard)
      },
    })
    await pages.open({ id: 'source', reveal: false })
    pages.place('source', { x: 0, y: 0, width: 100, height: 100 })
    native.views[0].webContents.setWindowOpenHandler.mock.calls[0][0]({
      url: 'https://example.com/new',
    })
    expect(guards).toHaveLength(1)
    expect(guards[0]!()).toBe(true)
    pages.place('source', null)
    pages.place('source', { x: 0, y: 0, width: 100, height: 100 })
    expect(guards[0]!()).toBe(false)
    pages.dispose()
  })

  it('starts loading a new tab without waiting for cookie banner registration', async () => {
    const { createPages } = await import('../main/pages')
    const pages = createPages({
      window: () => null,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
    })
    native.commandGate = new Promise<void>(() => {})
    try {
      void pages.open({ id: 'fresh', url: 'https://example.com/fresh', reveal: false })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(native.views[0].webContents.loadURL).toHaveBeenCalledWith('https://example.com/fresh')
    } finally {
      native.commandGate = null
      pages.dispose()
    }
  })

  it('reads a native popup only after its initial navigation finishes', async () => {
    const { createPages } = await import('../main/pages')
    const pages = createPages({
      window: () => null,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal: () => {},
    })
    await pages.open({ id: 'source', reveal: false })
    let release!: () => void
    native.commandGate = new Promise<void>((resolve) => (release = resolve))
    try {
      const popup = native.views[0].webContents.setWindowOpenHandler.mock.calls[0][0]
      popup({ url: 'https://example.com/new' })
      const id = pages.list()[1]!.id
      const read = pages.read(id)
      await new Promise<void>((resolve) => setImmediate(resolve))
      release()
      await expect(read).resolves.toMatchObject({
        url: 'https://example.com/new',
        text: 'loaded popup',
      })
      expect(native.views[1].webContents.loadURL).toHaveBeenCalledWith('https://example.com/new')
    } finally {
      native.commandGate = null
      pages.dispose()
    }
  })

  it('keeps hidden page popups vault-bound without granting presentation authority', async () => {
    const { createPages } = await import('../main/pages')
    const reveal = vi.fn()
    const pages = createPages({
      window: () => null,
      changed: () => {},
      address: () => {},
      key: () => {},
      reveal,
    })
    await pages.open({ id: 'hidden', reveal: false })
    const popup = native.views[0].webContents.setWindowOpenHandler.mock.calls[0][0]
    expect(popup({ url: 'https://example.com/new' })).toEqual({ action: 'deny' })
    expect(pages.list()).toHaveLength(2)
    expect(reveal).not.toHaveBeenCalled()
    pages.dispose()
    popup({ url: 'https://example.com/stale' })
    expect(pages.list()).toEqual([])
  })

  it('invalidates presentation callbacks on departure and disposes only its own child view', async () => {
    const { createPages } = await import('../main/pages')
    let display: ((remote: string | null) => void) | undefined
    let presentation = true
    const window = win()
    const pages = createPages({
      window: () => window,
      presentationLease: () => () => presentation,
      onDisplayChange: (cb) => {
        display = cb
        return () => {
          display = undefined
        }
      },
      changed: () => {},
      reveal: () => {},
      address: () => {},
      key: () => {},
    })
    await pages.open({ id: 'tab', reveal: false })
    pages.place('tab', { x: 0, y: 0, width: 100, height: 100 })
    const ours = native.views[0]
    const other = {}
    window.children.push(other)
    presentation = false
    display?.('B')
    expect(window.children).toEqual([other])
    presentation = true
    pages.place('tab', { x: 0, y: 0, width: 100, height: 100 })
    expect(window.children).toEqual([other, ours])
    pages.dispose()
    expect(window.children).toEqual([other])
    expect(display).toBeUndefined()
  })
})

const disposers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose()
})

async function hostRig(before?: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'holi-browser-host-'))
  await before?.(root)
  const roots = { A: join(root, 'a'), B: join(root, 'b') }
  for (const dir of Object.values(roots)) {
    await mkdir(join(dir, '.holi/settings'), { recursive: true })
    await writeFile(join(dir, '.holi/settings/plugins.yaml'), 'plugins:\n  browser: true\n')
  }
  const window = win()
  const registry = createCapabilityRegistry()
  const listeners = new Set<(message: unknown) => void>()
  const sent: PluginEvent[] = []
  let gate: { wait: Promise<void>; entered(): void } | undefined
  const host = createPluginHost({
    plugins: [browserMain],
    registry,
    userData: root,
    credentials: testCredentials,
    coreSeeds: [],
    active: () => null,
    rootFor: async (remote) => {
      const pending = gate
      if (pending) {
        pending.entered()
        await pending.wait
      }
      return roots[remote as keyof typeof roots] ?? null
    },
    events: {
      send: (_channel, event) => {
        sent.push(event)
      },
      listen: (_channel, handler) => {
        listeners.add(handler)
        return () => {
          listeners.delete(handler)
        }
      },
      liveRemote: () => host.displayed(),
    },
    openAppDoor: () => {
      throw new Error('unused app door')
    },
    route: () => () => {},
    binDir: () => root,
    githubToken: () => null,
    frameOrigin: () => () => {},
    notify: () => false,
    focused: () => false,
    window: () => window,
  })
  disposers.push(async () => {
    await host.stopAll()
    await rm(root, { recursive: true, force: true })
  })
  for (const remote of ['A', 'B'] as const) {
    const vault: OpenVault = {
      remote,
      root: roots[remote],
      pause: () => {},
      resume: () => {},
      drainSync: async () => {},
      commitNow: async () => null,
      repo: { head: async () => null },
    }
    await host.reconcile(vault, 'open')
    expect(host.failures(remote)).toEqual({})
  }
  host.setDisplayed('A')
  const call = async (remote: 'A' | 'B', name: string, params: unknown) =>
    registry.run(
      `browser.${name}`,
      'cli',
      {
        remote,
        root: roots[remote],
        bundle: null,
        core: noCoreServices(),
        claims: async () => [],
        snapshot: async () => {
          throw new Error('unused snapshot')
        },
      },
      params,
    )
  const place = (remote: string, rect: unknown) => {
    for (const listener of listeners)
      listener({ remote, name: 'place', payload: { id: 'same', rect } })
  }
  const block = () => {
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => {
      entered = resolve
    })
    gate = {
      wait: new Promise<void>((resolve) => {
        release = resolve
      }),
      entered,
    }
    return {
      waiting,
      release: () => {
        gate = undefined
        release()
      },
    }
  }
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  return { host, window, sent, call, place, block, tick, listeners, root }
}

const box = { x: 0, y: 0, width: 100, height: 100 }
const command = {
  type: 'keyDown',
  key: 'w',
  code: 'KeyW',
  meta: true,
  control: true,
  alt: false,
  shift: false,
}

describe('production browser activation and host event queues', () => {
  beforeEach(() => {
    native.views.length = 0
    native.menus.length = 0
  })
  it('preserves ordered queued placement updates and overlay hide/restore', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    const gate = h.block()
    h.place('A', box)
    h.place('A', { ...box, width: 200 })
    await gate.waiting
    gate.release()
    await h.tick()
    expect(h.window.children).toEqual([native.views[0]])
    expect(native.views[0].setBounds).toHaveBeenLastCalledWith({ ...box, width: 200 })
    const overlay = h.block()
    h.place('A', null)
    h.place('A', { ...box, width: 300 })
    await overlay.waiting
    overlay.release()
    await h.tick()
    expect(h.window.children).toEqual([native.views[0]])
    expect(native.views[0].setBounds).toHaveBeenLastCalledWith({ ...box, width: 300 })
  })

  it.each([box, null])(
    'rejects a queued placement for a closed same-id incarnation: %j',
    async (rect) => {
      const h = await hostRig()
      await h.call('A', 'open', { reopen: 'same', shown: true })
      await h.tick()
      const gate = h.block()
      h.place('A', rect)
      await gate.waiting
      await h.call('A', 'close', { tab: 'same' })
      await h.call('A', 'open', { reopen: 'same', shown: true })
      gate.release()
      await h.tick()
      expect(h.window.children).toEqual([])
      expect(native.views[1].setBounds).toHaveBeenCalledTimes(1)
      h.place('A', box)
      await h.tick()
      expect(h.window.children).toEqual([native.views[1]])
    },
  )

  it('admits exact split focus from the authenticated live shell report and revokes queued revisions and departures', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const view = native.views[0]
    const input = {
      ...command,
      key: 'ArrowRight',
      code: 'ArrowRight',
      meta: false,
      control: false,
      alt: true,
      isComposing: false,
      isAutoRepeat: true,
    }
    const report = (revision: string, keys: ('⌥→' | '⌥L')[] = ['⌥→']) =>
      h.host.report('A', {
        focusedPath: null,
        selection: null,
        openPaths: [],
        shownPaths: [],
        recents: [],
        splitFocus: { revision, keys, members: ['holi:surface:browser:same', 'two.md'] },
      })
    expect(view.webContents.emit('before-input-event', input).defaultPrevented).toBe(false)
    report('one')
    expect(
      view.webContents.emit('before-input-event', { ...input, shift: true }).defaultPrevented,
    ).toBe(false)
    expect(
      view.webContents.emit('before-input-event', { ...input, isComposing: true }).defaultPrevented,
    ).toBe(false)
    expect(view.webContents.emit('before-input-event', input).defaultPrevented).toBe(true)
    await h.tick()
    expect(h.sent.filter((event) => event.name === 'key')).toMatchObject([
      {
        payload: {
          splitFocus: {
            source: 'holi:surface:browser:same',
            revision: 'one',
            input: { repeat: true, isComposing: false },
          },
        },
      },
    ])
    h.sent.length = 0
    const gate = h.block()
    view.webContents.emit('before-input-event', input)
    await gate.waiting
    report('two', ['⌥L'])
    gate.release()
    await h.tick()
    expect(h.sent.filter((event) => event.name === 'key')).toEqual([])
    expect(view.webContents.emit('before-input-event', input).defaultPrevented).toBe(false)
    expect(
      view.webContents.emit('before-input-event', { ...input, key: '¬', code: 'KeyL' })
        .defaultPrevented,
    ).toBe(true)
    h.window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await h.tick()
    expect(h.sent.filter((event) => event.name === 'key')).toEqual([])
    expect(
      view.webContents.emit('before-input-event', { ...input, key: '¬', code: 'KeyL' })
        .defaultPrevented,
    ).toBe(false)
    report('three', ['⌥L'])
    expect(
      view.webContents.emit('before-input-event', { ...input, key: '¬', code: 'KeyL' })
        .defaultPrevented,
    ).toBe(true)
    h.host.setDisplayed('B')
    h.host.setDisplayed('A')
    h.place('A', box)
    await h.tick()
    expect(view.webContents.emit('before-input-event', input).defaultPrevented).toBe(false)
    expect(
      view.webContents.emit('before-input-event', { ...input, key: '¬', code: 'KeyL' })
        .defaultPrevented,
    ).toBe(false)
    expect(h.sent.filter((event) => event.name === 'key')).toEqual([])
  })

  it('zooms every browser page from a page, remembered for later tabs, and not Holi', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.call('B', 'open', { reopen: 'other' })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const [page, otherVault] = native.views

    const zoomIn = page.webContents.emit('before-input-event', {
      ...command,
      key: '=',
      code: 'Equal',
    })
    await h.tick()
    expect(zoomIn.defaultPrevented).toBe(true)
    expect(h.sent.filter((event) => event.name === 'key')).toEqual([])
    expect(h.window.webContents.focus).not.toHaveBeenCalled()
    expect(h.window.webContents.setZoomFactor).not.toHaveBeenCalled()
    expect(page.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)
    expect(otherVault.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)

    await h.call('A', 'open', { reopen: 'later' })
    const later = native.views[2]
    later.webContents.emit('did-navigate')
    expect(later.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)

    await vi.waitFor(async () =>
      expect(JSON.parse(await readFile(join(h.root, 'browser-zoom.json'), 'utf8'))).toEqual({
        factor: 1.1,
      }),
    )
  })

  it('reads zoom keys by their place on the keyboard, as Chromium does', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const page = native.views[0].webContents
    let factor = 1
    page.getZoomFactor = () => factor
    page.setZoomFactor = vi.fn((next: number) => {
      factor = next
    })
    const press = (key: string, code: string) =>
      page.emit('before-input-event', { ...command, key, code }).defaultPrevented
    expect(press('+', 'Minus')).toBe(true)
    expect(page.setZoomFactor).toHaveBeenLastCalledWith(1.1)
    expect(press(')', 'Minus')).toBe(true)
    expect(page.setZoomFactor).toHaveBeenLastCalledWith(1)
    expect(press('-', 'Digit6')).toBe(true)
    expect(page.setZoomFactor).toHaveBeenLastCalledWith(0.9)
    expect(press('à', 'Digit0')).toBe(true)
    expect(page.setZoomFactor).toHaveBeenLastCalledWith(1)
    expect(press('+', 'NumpadAdd')).toBe(true)
    expect(page.setZoomFactor).toHaveBeenLastCalledWith(1.1)
    await vi.waitFor(async () =>
      expect(JSON.parse(await readFile(join(h.root, 'browser-zoom.json'), 'utf8'))).toEqual({
        factor: 1.1,
      }),
    )
  })

  it('opens the first page at the zoom saved on this machine', async () => {
    const h = await hostRig((root) =>
      writeFile(join(root, 'browser-zoom.json'), JSON.stringify({ factor: 1.5 })),
    )
    await h.call('A', 'open', { reopen: 'same' })
    native.views[0].webContents.emit('did-navigate')
    expect(native.views[0].webContents.setZoomFactor).toHaveBeenCalledWith(1.5)
  })

  it('leaves plain command-W to the native menu and routes modified command-W', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const view = native.views[0]

    const plain = view.webContents.emit('before-input-event', command)
    await h.tick()
    expect(plain.defaultPrevented).toBe(false)
    expect(h.window.webContents.focus).not.toHaveBeenCalled()
    expect(h.sent.filter((event) => event.name === 'key')).toEqual([])

    const closeAll = view.webContents.emit('before-input-event', {
      ...command,
      alt: true,
    })
    await h.tick()
    expect(closeAll.defaultPrevented).toBe(true)
    expect(h.window.webContents.focus).toHaveBeenCalledTimes(1)
    expect(h.sent.filter((event) => event.name === 'key')).toHaveLength(1)
  })

  it('does not steal focus for a bare command modifier and preserves shortcut routing', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const view = native.views[0]
    const focus = h.window.webContents.focus
    const editing = ['a', 'c', 'v', 'x', 'z', 'y']
    for (const key of ['Meta', 'Control', 'Shift', 'Alt', ...editing])
      view.webContents.emit('before-input-event', {
        ...command,
        key,
        meta: true,
        control: true,
      })
    await h.tick()
    expect(focus).not.toHaveBeenCalled()
    expect(h.sent.filter((event) => ['key', 'address'].includes(event.name))).toEqual([])

    view.webContents.emit('before-input-event', { ...command, key: 'k' })
    await h.tick()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(h.sent.filter((event) => event.name === 'key')).toHaveLength(1)

    view.webContents.emit('before-input-event', { ...command, key: 'l' })
    await h.tick()
    expect(h.sent.filter((event) => event.name === 'address')).toHaveLength(1)
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('drops queued key and address actions on hide, preserves bound hidden data, and requires fresh placement', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const view = native.views[0]
    const gate = h.block()
    view.webContents.emit('before-input-event', { ...command, key: 'k' })
    view.webContents.emit('before-input-event', { ...command, key: 'l' })
    await gate.waiting
    h.place('A', null)
    h.host.setDisplayed('B')
    h.host.setDisplayed('A')
    gate.release()
    await h.tick()
    expect(h.sent.filter((e) => ['key', 'address'].includes(e.name))).toEqual([])
    expect(h.window.children).toEqual([])
    view.webContents.emit('before-input-event', { ...command, key: 'k' })
    expect(h.window.webContents.focus).toHaveBeenCalledTimes(2)
    h.host.setDisplayed('B')
    await h.call('A', 'open', { reopen: 'hidden', shown: true })
    await h.tick()
    expect(h.sent.some((e) => e.remote === 'A' && e.name === 'tabs')).toBe(true)
    await h.call('B', 'open', { reopen: 'same', shown: true })
    h.place('B', box)
    await h.tick()
    const b = h.window.children[0]
    await h.host.stop('A')
    expect(h.window.children).toEqual([b])
    expect((await h.call('B', 'tabs', {})).value).toHaveLength(1)
  })

  it('invalidates saved menu actions and popup reveal leases when an attachment ends', async () => {
    const h = await hostRig()
    await h.call('A', 'open', { reopen: 'same', shown: true })
    await h.tick()
    h.place('A', box)
    await h.tick()
    const view = native.views[0]
    view.webContents.emit('context-menu', {
      linkURL: 'https://example.com/new',
      isEditable: true,
      selectionText: '',
    })
    const menu = native.menus[0]
    h.place('A', null)
    await h.tick()
    expect(menu.closePopup).toHaveBeenCalled()
    h.place('A', box)
    await h.tick()
    for (const item of menu.items) item.click?.()
    expect(view.webContents.cut).not.toHaveBeenCalled()
    expect(view.webContents.copy).not.toHaveBeenCalled()
    expect(view.webContents.paste).not.toHaveBeenCalled()
    const gate = h.block()
    const popup = view.webContents.setWindowOpenHandler.mock.calls[0][0]
    popup({ url: 'https://example.com/new' })
    await gate.waiting
    h.host.setDisplayed('B')
    h.host.setDisplayed('A')
    gate.release()
    await h.tick()
    expect(h.sent.filter((e) => e.name === 'reveal')).toEqual([])
  })
})
