import type { HintPresentation, SplitFocusContext, NativeSplitFocus } from '@holi/shared'
import { randomUUID } from 'node:crypto'
import {
  app,
  clipboard,
  Menu,
  session,
  shell,
  WebContentsView,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron'
import { CapabilityError, createSplitFocusInput } from '../../../main/plugin-api'
import {
  isPageUrl,
  type PageError,
  type PageHintEvent,
  type PageHintLabel,
  type PageHintOwner,
  type PageHintScope,
  type PageHintSnapshot,
  type PageHintTarget,
  type PageInfo,
} from '../shared/page'
import type { Pages, Rect } from './capabilities'
import PAGE_SCRIPT from './page-script.js?raw'
import { COOKIE_BANNER_SCRIPT } from './cookie-banner-source'
import { createChildFrameVim } from './child-frame-vim'
import { installBrowserAdBlocking } from './ad-blocking'
import { createCookieBanners } from './cookie-banners'
import type { BrowserZoom } from './zoom'
import type { ZoomStep } from '../shared/zoom'

const PARTITION = 'persist:holi-browser'
const WORLD = 1017
const LOAD_MS = 15_000
const SETTLE_MS = 300
const READ_MAX = 12_000
const UNSEEN = { width: 1280, height: 800 }
const ERR_ABORTED = -3

interface PageKey {
  splitFocus?: NativeSplitFocus
  isComposing?: boolean
  repeat?: boolean
  key: string
  code: string
  meta: boolean
  ctrl: boolean
  shift: boolean
  alt: boolean
}

export interface PagesDeps {
  window(): BrowserWindow | null
  presentationLease?(): () => boolean
  onDisplayChange?(cb: (remote: string | null) => void): () => void
  changed(list: PageInfo[]): void
  reveal(id: string, attachment?: () => boolean): void
  address(id: string, attachment?: () => boolean): void
  key(id: string, key: PageKey, attachment?: () => boolean): void
  vimMode?(
    id: string,
    snapshot: { nonce: string; attachment: string; revision: number; mode: 'insert' | 'normal' },
    attachment?: () => boolean,
  ): void
  hints?(event: PageHintEvent, attachment?: () => boolean): void
  zoom?: BrowserZoom
}

const toSystem = (url: string): void => void shell.openExternal(url)

type ChildHintWorld = Awaited<
  ReturnType<ReturnType<typeof createChildFrameVim>['hintWorlds']>
>[number]
type HintInput = { world: ChildHintWorld | null; local: number; global: number }
type RawHintEvent = {
  type: 'request' | 'key' | 'revoke'
  owner?: PageHintOwner
  key?: string
  code?: string
  repeat?: boolean
  capture?: number
  isComposing?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}
type ChildHintTarget = {
  world: ChildHintWorld
  localId: string
  point: { x: number; y: number }
  projected: { x: number; y: number }
}
type ChildHintBatch = {
  owner: PageHintOwner
  worlds: ChildHintWorld[]
  targets: Map<string, ChildHintTarget>
}

interface Tab {
  id: string
  view: WebContentsView
  error: PageError | null
  favicon: string | null
  shownIn: BrowserWindow | null
  shownLease: (() => boolean) | null
  attachment: symbol | null
  attachmentId: string | null
  menu: Menu | null
  vimNonce: string | null
  vimGeneration: number
  vimRevision: number
  vimRequestOwner: string | null
  vimRequestRevision: number
  vimModeSequence: number
  vimPoll: ReturnType<typeof setInterval> | null
  vimLastSnapshot: string | null
  vimNavigationPending: boolean
  childVim: ReturnType<typeof createChildFrameVim> | null
  cookieBanners: ReturnType<typeof createCookieBanners>
  preflight: Promise<void>
  preflightDone: boolean
  vimEnabled: boolean
  vimFocusedFrame: object | null
  hintRequest: number
  hintOwner: PageHintOwner | null
  hintPendingOwner: PageHintOwner | null
  hintRequestOrigin: string | null
  hintRequestCapture: number | null
  hintCaptureOwner: { capture: number; owner: PageHintOwner } | null
  hintRetiredCapture: { capture: number | null; owner: PageHintOwner } | null
  hintPendingKeys: Map<
    number,
    {
      key?: string
      code?: string
      repeat?: boolean
      isComposing?: boolean
      metaKey?: boolean
      ctrlKey?: boolean
      altKey?: boolean
      shiftKey?: boolean
    }[]
  >
  hintRevision: number
  hintSnapshot: number
  hintGeometry: number
  hintDraining: boolean
  hintClosed: boolean
  hintZoom: number
  hintPageZoom: number
  childHints: ChildHintBatch | null
  hintInput: HintInput | null
  hintRetiredInput: HintInput | null
  hintCaptureSequence: number
}

let shared: Session | null = null

function browserSession(): Session {
  if (shared !== null) return shared
  const ses = session.fromPartition(PARTITION)
  const own = new RegExp(` (?:Electron|${app.getName().replace(/\W/g, '\\$&')})/\\S+`, 'gi')
  ses.setUserAgent(ses.getUserAgent().replace(own, ''))
  const allowed = (permission: string): boolean => permission === 'clipboard-sanitized-write'
  ses.setPermissionRequestHandler((_wc, permission, answer) => answer(allowed(permission)))
  ses.setPermissionCheckHandler((_wc, permission) => allowed(permission))
  shared = ses
  return ses
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function stopped(wc: WebContents, ms: number): Promise<void> {
  if (!wc.isLoading()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      wc.off('did-stop-loading', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    wc.on('did-stop-loading', done)
  })
}

function keyCode(key: string): string {
  const named: Record<string, string> = {
    arrowdown: 'Down',
    arrowup: 'Up',
    arrowleft: 'Left',
    arrowright: 'Right',
    down: 'Down',
    up: 'Up',
    left: 'Left',
    right: 'Right',
    enter: 'Enter',
    return: 'Enter',
    esc: 'Escape',
    escape: 'Escape',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    space: 'Space',
    ' ': 'Space',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
  }
  return named[key.toLowerCase()] ?? key
}

type Modifier = 'shift' | 'control' | 'alt' | 'meta'

function parseKey(spec: string): { code: string; modifiers: Modifier[] } {
  const parts = spec.split('+').filter((p) => p !== '')
  const last = spec.endsWith('+') ? '+' : (parts.pop() ?? '')
  const modifiers = parts.map((p): Modifier => {
    const m = p.toLowerCase()
    if (m === 'shift') return 'shift'
    if (m === 'ctrl' || m === 'control') return 'control'
    if (m === 'alt' || m === 'option') return 'alt'
    if (m === 'cmd' || m === 'command' || m === 'meta') return 'meta'
    throw new CapabilityError(
      'BAD_REQUEST',
      `unknown modifier ${p}`,
      'use Shift, Control, Alt or Meta',
    )
  })
  if (last === '') throw new CapabilityError('BAD_REQUEST', 'key is required')
  return { code: keyCode(last), modifiers }
}

const gone = (ref: number): CapabilityError =>
  new CapabilityError(
    'NOT_FOUND',
    `control ${ref} is not on the page any more`,
    'run holi browser read again and use its numbers',
  )

const PAGE_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'y'])

const ZOOM_CHARACTERS: Readonly<Record<string, ZoomStep>> = { '+': 'in', '-': 'out' }

const ZOOM_CODES: Readonly<Record<string, ZoomStep>> = {
  Equal: 'in',
  NumpadAdd: 'in',
  Minus: 'out',
  NumpadSubtract: 'out',
  Digit0: 'reset',
  Numpad0: 'reset',
}

const zoomStepFor = (input: { key: string; code: string }): ZoomStep | undefined =>
  ZOOM_CHARACTERS[input.key] ?? ZOOM_CODES[input.code]

export function createPages(deps: PagesDeps): Pages & {
  setSplitFocus(context: SplitFocusContext | null): void
  place(id: string, rect: Rect | null): void
  placementGuard(id: unknown, presentation: () => boolean): () => boolean
  dispose(): void
} & {
  configureVim(
    id: string,
    enabled: boolean,
    revision: number,
    nonce: string,
    attachment: string,
  ): Promise<void>
  hintRequestCurrent(scope: PageHintScope, origin: string): Promise<boolean>
  discoverHints(scope: PageHintScope): Promise<PageHintSnapshot | null>
  presentHints(
    owner: PageHintOwner,
    revision: number,
    labels: PageHintLabel[],
    theme: 'light' | 'dark',
    presentation: HintPresentation,
  ): Promise<boolean>
  clearHints(scope: PageHintScope): Promise<void>
  activateHint(owner: PageHintOwner, id: string): Promise<boolean>
} {
  const tabs = new Map<string, Tab>()
  const shellZoomListeners: {
    contents: WebContents
    listener: () => void
    navigation: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void
    retired: () => void
  }[] = []
  let current: string | null = null
  let telling = false
  let disposed = false

  const tabOf = (id: string): Tab => {
    const tab = tabs.get(id)
    if (tab === undefined) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
    return tab
  }

  const isLive = (tab: Tab): boolean =>
    !disposed && tabs.get(tab.id) === tab && tab.view.webContents?.isDestroyed() === false

  const isPresented = (tab: Tab): boolean =>
    isLive(tab) &&
    tab.shownIn !== null &&
    !tab.shownIn.isDestroyed() &&
    tab.shownLease !== null &&
    tab.shownLease()

  function placementGuard(id: unknown, presentation: () => boolean): () => boolean {
    const tab = typeof id === 'string' ? tabs.get(id) : undefined
    return () => tab !== undefined && isLive(tab) && presentation()
  }

  const info = (tab: Tab): PageInfo => {
    const wc = tab.view.webContents
    const url = wc.getURL()
    const title = wc.getTitle()
    return {
      id: tab.id,
      url: url === 'about:blank' ? '' : url,
      title: title === url || title === 'about:blank' ? '' : title,
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      favicon: tab.favicon,
      error: tab.error,
    }
  }

  const list = (): PageInfo[] => [...tabs.values()].map(info)

  const changed = (): void => {
    if (disposed || telling) return
    telling = true
    queueMicrotask(() => {
      telling = false
      if (!disposed) deps.changed(list())
    })
  }

  async function inPage<T>(tab: Tab, call: string): Promise<T> {
    if (!tab.preflightDone) await tab.preflight
    if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${tab.id}`)
    try {
      return (await tab.view.webContents.executeJavaScriptInIsolatedWorld(WORLD, [
        { code: `${PAGE_SCRIPT}\n${call}` },
      ])) as T
    } catch (err) {
      throw new CapabilityError(
        'UNAVAILABLE',
        `the page could not be read: ${(err as Error).message}`,
        'wait for it to load, or reload it, then try again',
      )
    }
  }

  function reportVim(tab: Tab): void {
    if (tab.vimNonce === null || !isPresented(tab)) return
    drainHintEvents(tab)
    const nonce = tab.vimNonce
    const attachment = tab.attachmentId
    if (attachment === null) return
    const generation = tab.vimGeneration
    const configuration = tab.vimRevision
    const requestOwner = tab.vimRequestOwner
    const requestRevision = tab.vimRequestRevision
    const sequence = ++tab.vimModeSequence
    const focused = tab.view.webContents.focusedFrame
    if (tab.vimFocusedFrame !== (focused ?? null)) {
      tab.vimFocusedFrame = focused ?? null
      tab.vimLastSnapshot = null
    }
    const owns = () =>
      isPresented(tab) &&
      tab.attachmentId === attachment &&
      tab.vimNonce === nonce &&
      tab.vimGeneration === generation &&
      tab.vimRevision === configuration &&
      tab.vimRequestOwner === requestOwner &&
      tab.vimRequestRevision === requestRevision &&
      tab.view.webContents.focusedFrame === focused
    const child = focused && focused !== tab.view.webContents.mainFrame
    const sampled = child
      ? tab.childVim!.mode().then((state) =>
          state
            ? { revision: configuration, mode: state.mode, current: state.current }
            : !tab.vimEnabled
              ? {
                  revision: configuration,
                  mode: 'insert' as const,
                  current: () => !tab.vimEnabled,
                }
              : null,
        )
      : inPage<{ revision: number; mode: 'insert' | 'normal' }>(tab, '__holiPage.vim.mode()').then(
          (state) => ({ ...state, current: () => true }),
        )
    void sampled
      .then((mode) => {
        if (!mode || !owns() || !mode.current() || sequence !== tab.vimModeSequence) return
        const snapshot = { nonce, attachment, revision: mode.revision, mode: mode.mode }
        const key = JSON.stringify(snapshot)
        if (tab.vimLastSnapshot === key) return
        tab.vimLastSnapshot = key
        deps.vimMode?.(tab.id, snapshot, () => owns() && mode.current())
      })
      .catch(() => {})
  }

  async function pollHintWorlds(tab: Tab) {
    const events: { world: ChildHintWorld | null; value: RawHintEvent }[] = []
    const root = await inPage<RawHintEvent[]>(tab, '__holiPage.hints.poll()').catch(() => [])
    for (const value of root) events.push({ world: null, value })
    const focused = await tab.childVim!.hintWorlds(true).catch(() => [])
    const worlds = new Map((tab.childHints?.worlds ?? []).map((world) => [world.key, world]))
    for (const world of focused) if (!worlds.has(world.key)) worlds.set(world.key, world)
    for (const input of [tab.hintInput, tab.hintRetiredInput])
      if (input?.world) worlds.set(input.world.key, input.world)
    for (const world of worlds.values()) {
      if (!world.current()) {
        revokeHints(tab)
        continue
      }
      const values = await world.evaluate<RawHintEvent[]>('__holiPage.hints.poll()').catch(() => [])
      if (!world.current()) {
        revokeHints(tab)
        continue
      }
      for (const value of values) events.push({ world, value })
    }
    return events
  }

  function drainHintEvents(tab: Tab): void {
    const emitHint = deps.hints
    if (!emitHint || tab.hintDraining || tab.vimNonce === null || tab.attachmentId === null) return
    tab.hintDraining = true
    const nonce = tab.vimNonce
    const attachment = tab.attachmentId
    const generation = tab.vimGeneration
    void pollHintWorlds(tab)
      .then((events) => {
        if (
          !Array.isArray(events) ||
          !isPresented(tab) ||
          tab.vimNonce !== nonce ||
          tab.attachmentId !== attachment ||
          tab.vimGeneration !== generation
        )
          return
        for (const { world, value: raw } of events) {
          let value = raw
          if (value.type === 'request') {
            if (!Number.isSafeInteger(value.capture)) continue
            const input: HintInput = {
              world,
              local: value.capture!,
              global: ++tab.hintCaptureSequence,
            }
            tab.hintInput = input
            tab.hintRetiredInput = null
            value = { ...value, capture: input.global }
          } else if (value.capture !== undefined) {
            const input = [tab.hintInput, tab.hintRetiredInput].find(
              (input) =>
                input &&
                input.local === value.capture &&
                (input.world?.key ?? null) === (world?.key ?? null),
            )
            if (!input) continue
            value = { ...value, capture: input.global }
          } else if (
            world &&
            !tab.childHints?.worlds.some((child) => child.key === world.key) &&
            tab.hintInput?.world?.key !== world.key &&
            tab.hintRetiredInput?.world?.key !== world.key
          ) {
            continue
          }
          if (
            value.owner &&
            tab.hintPendingOwner &&
            sameHintOwner(value.owner, tab.hintPendingOwner)
          ) {
            if (value.type === 'revoke') {
              revokeHints(tab)
              continue
            }
            if (value.type === 'key') {
              const capture = tab.hintRequestCapture ?? 0
              let pending = tab.hintPendingKeys.get(capture)
              if (!pending) tab.hintPendingKeys.set(capture, (pending = []))
              if (pending.length < 32) pending.push(value)
              continue
            }
          }
          if (value.type === 'request') {
            const request = ++tab.hintRequest
            const origin = randomUUID()
            tab.hintRequestOrigin = origin
            tab.hintPendingKeys.clear()
            tab.hintRequestCapture = Number.isSafeInteger(value.capture) ? value.capture! : null
            tab.hintCaptureOwner = null
            tab.hintRetiredCapture = null
            if (tab.hintRequestCapture !== null) tab.hintPendingKeys.set(tab.hintRequestCapture, [])
            tab.hintOwner = null
            tab.hintClosed = false
            tab.hintRevision = 0
            tab.hintSnapshot++
            emitHint(
              { tab: tab.id, nonce, attachment, request, origin, type: 'request' },
              () =>
                isPresented(tab) &&
                tab.vimNonce === nonce &&
                tab.attachmentId === attachment &&
                tab.vimGeneration === generation,
            )
          } else if (
            value.type === 'revoke' &&
            value.capture !== undefined &&
            value.capture === tab.hintRequestCapture
          ) {
            tab.hintPendingKeys.delete(value.capture)
            tab.hintCaptureOwner = null
            tab.hintRetiredCapture = null
            const origin = tab.hintRequestOrigin
            if (origin !== null) {
              emitHint(
                {
                  tab: tab.id,
                  nonce,
                  attachment,
                  request: tab.hintRequest,
                  origin,
                  type: 'cancel',
                },
                () =>
                  isPresented(tab) &&
                  tab.vimNonce === nonce &&
                  tab.attachmentId === attachment &&
                  tab.vimGeneration === generation,
              )
            }
            tab.hintRequestCapture = null
            tab.hintRequestOrigin = null
            tab.hintPendingOwner = null
            tab.hintClosed = true
            tab.hintSnapshot++
          } else if (
            value.type === 'revoke' &&
            tab.hintRetiredCapture !== null &&
            ((value.capture !== undefined && value.capture === tab.hintRetiredCapture.capture) ||
              (value.owner !== undefined &&
                value.owner.tab === tab.hintRetiredCapture.owner.tab &&
                value.owner.nonce === tab.hintRetiredCapture.owner.nonce &&
                value.owner.attachment === tab.hintRetiredCapture.owner.attachment &&
                value.owner.request === tab.hintRetiredCapture.owner.request &&
                value.owner.origin === tab.hintRetiredCapture.owner.origin &&
                value.owner.snapshot === tab.hintRetiredCapture.owner.snapshot &&
                value.owner.geometry === tab.hintRetiredCapture.owner.geometry))
          ) {
            const retired = tab.hintRetiredCapture
            tab.hintRetiredCapture = null
            tab.hintCaptureOwner = null
            emitHint(
              { ...retired.owner, type: 'cancel' },
              () =>
                isPresented(tab) &&
                tab.vimNonce === nonce &&
                tab.attachmentId === attachment &&
                tab.vimGeneration === generation &&
                tab.hintRequest === retired.owner.request &&
                tab.hintRequestOrigin === retired.owner.origin,
            )
          } else if (value.type === 'revoke' && value.owner && hintOwns(tab, value.owner)) {
            revokeHints(tab)
          } else if (value.type === 'key' && value.capture !== undefined) {
            const captureOwner = tab.hintCaptureOwner
            if (captureOwner?.capture === value.capture && hintOwns(tab, captureOwner.owner)) {
              const { capture: _capture, type: _type, owner: _owner, ...rawKey } = value
              emitHint({ ...captureOwner.owner, type: 'key', ...rawKey }, () =>
                hintOwns(tab, captureOwner.owner),
              )
            } else if (!value.owner && value.capture === tab.hintRequestCapture) {
              const pending = tab.hintPendingKeys.get(value.capture)
              if (pending && pending.length < 32) pending.push(value)
            }
          } else if (value.type === 'key' && value.owner && hintOwns(tab, value.owner)) {
            const owner = value.owner
            const { type: _type, owner: _eventOwner, ...key } = value
            emitHint({ ...owner, type: 'key', ...key }, () => hintOwns(tab, owner))
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        tab.hintDraining = false
      })
  }

  function retireChildHints(tab: Tab, owner?: PageHintOwner): void {
    const batch = tab.childHints
    if (!batch || (owner && !sameHintOwner(batch.owner, owner))) return
    tab.childHints = null
    for (const world of batch.worlds) {
      void world.evaluate(`__holiPage.hints.clear(${JSON.stringify(batch.owner)})`).catch(() => {})
      world.dispose()
    }
  }

  function sameHintOwner(a: PageHintOwner, b: PageHintOwner): boolean {
    return (
      a.tab === b.tab &&
      a.nonce === b.nonce &&
      a.attachment === b.attachment &&
      a.request === b.request &&
      a.origin === b.origin &&
      a.snapshot === b.snapshot &&
      a.geometry === b.geometry
    )
  }

  function revokeHints(tab: Tab): void {
    const input = tab.hintInput
    if (input) {
      const call = `__holiPage.hints.cancelCapture(${JSON.stringify(input.local)})`
      if (input.world) void input.world.evaluate(call).catch(() => false)
      else if (tab.vimNonce) void inPage<boolean>(tab, call).catch(() => false)
    }
    retireChildHints(tab)
    tab.hintInput = null
    tab.hintRetiredInput = null
    const owner = tab.hintOwner ?? tab.hintPendingOwner
    tab.hintOwner = null
    tab.hintPendingOwner = null
    tab.hintRequestOrigin = null
    tab.hintRequestCapture = null
    tab.hintCaptureOwner = null
    tab.hintRetiredCapture = null
    tab.hintPendingKeys.clear()
    tab.hintClosed = true
    tab.hintGeometry++
    tab.hintSnapshot++
    if (owner)
      deps.hints?.(
        { ...owner, type: 'revoke' },
        () => isPresented(tab) && tab.attachmentId === owner.attachment,
      )
    if (tab.vimNonce && !tab.view.webContents.isDestroyed())
      if (owner)
        void inPage(tab, `__holiPage.hints.clear(${JSON.stringify(owner)})`).catch(() => {})
  }

  function resetVimOwnership(tab: Tab): void {
    tab.vimGeneration++
    tab.vimEnabled = false
    tab.childVim?.revoke()
    revokeHints(tab)
    tab.vimNonce = null
    tab.vimModeSequence++
    tab.vimLastSnapshot = null
  }

  async function initializeVim(tab: Tab): Promise<void> {
    const generation = ++tab.vimGeneration
    tab.vimNonce = null
    try {
      const nonce = await inPage<string>(tab, '__holiPage.vim.rearm()')
      if (!isLive(tab) || generation !== tab.vimGeneration) return
      tab.vimNonce = nonce
      tab.hintRequest = 0
      tab.hintSnapshot = 0
      tab.hintRevision = 0
      tab.hintClosed = false
      tab.hintRequestOrigin = null
      tab.hintRetiredCapture = null
      tab.vimRevision++
      reportVim(tab)
    } catch {}
  }

  async function configureVim(
    id: string,
    enabled: boolean,
    requestRevision: number,
    nonce: string,
    attachment: string,
  ): Promise<void> {
    const tab = tabs.get(id)
    if (
      tab === undefined ||
      !isPresented(tab) ||
      nonce !== tab.vimNonce ||
      attachment !== tab.attachmentId ||
      !Number.isSafeInteger(requestRevision) ||
      requestRevision < 1
    )
      return
    const owner = `${nonce}:${attachment}`
    if (tab.vimRequestOwner !== owner) {
      tab.vimRequestOwner = owner
      tab.vimRequestRevision = 0
    }
    if (requestRevision <= tab.vimRequestRevision) return
    tab.vimRequestRevision = requestRevision
    if (!enabled) {
      revokeHints(tab)
      tab.vimEnabled = false
      void tab.childVim?.configure(false)
    }
    const generation = tab.vimGeneration
    const attachmentId = tab.attachmentId
    const ownerRevision = tab.vimRequestRevision
    const revision = ++tab.vimRevision
    const owns = () =>
      isPresented(tab) &&
      generation === tab.vimGeneration &&
      nonce === tab.vimNonce &&
      attachmentId === tab.attachmentId &&
      owner === tab.vimRequestOwner &&
      ownerRevision === tab.vimRequestRevision
    try {
      const applied = await inPage<boolean>(
        tab,
        `__holiPage.vim.configure(${enabled}, ${revision}, ${JSON.stringify(nonce)})`,
      )
      if (!applied || !owns()) return
      await tab.childVim?.configure(enabled)
      if (!owns()) return
      tab.vimEnabled = enabled
      reportVim(tab)
    } catch {}
  }

  const hintOwns = (tab: Tab, owner: PageHintOwner): boolean => {
    const current = tab.hintOwner
    return (
      isPresented(tab) &&
      tab.vimNonce === owner.nonce &&
      tab.attachmentId === owner.attachment &&
      current !== null &&
      !tab.hintClosed &&
      owner.request === tab.hintRequest &&
      owner.geometry === tab.hintGeometry &&
      current.origin === owner.origin &&
      current.request === owner.request &&
      current.snapshot === owner.snapshot &&
      current.geometry === owner.geometry
    )
  }

  async function hintRequestCurrent(scope: PageHintScope, origin: string): Promise<boolean> {
    const tab = tabs.get(scope.tab)
    if (!tab) return false
    const input = tab.hintInput
    const owns = () =>
      isPresented(tab) &&
      scopeMatches(tab, scope) &&
      tab.hintRequest === scope.request &&
      tab.hintRequestOrigin === origin &&
      !tab.hintClosed &&
      input !== null &&
      tab.hintInput === input &&
      input.global === tab.hintRequestCapture &&
      tab.view.webContents.isFocused()
    if (!input || !owns()) return false
    const call = `__holiPage.hints.currentCapture(${JSON.stringify(input.local)})`
    const current = await (
      input.world ? input.world.evaluate<boolean>(call) : inPage<boolean>(tab, call)
    ).catch(() => false)
    return current && owns()
  }

  async function discoverHints(scope: PageHintScope): Promise<PageHintSnapshot | null> {
    const tab = tabs.get(scope.tab)
    if (
      !tab ||
      !isPresented(tab) ||
      !scopeMatches(tab, scope) ||
      scope.request < tab.hintRequest ||
      (scope.request === tab.hintRequest && (tab.hintClosed || tab.hintOwner !== null))
    )
      return null
    retireChildHints(tab)
    const generation = tab.vimGeneration
    const attachment = tab.attachmentId!
    const lease = tab.shownLease
    tab.hintOwner = null
    tab.hintClosed = false
    const origin = tab.hintRequest === scope.request ? tab.hintRequestOrigin : null
    const ownerBase = { ...scope, origin: origin ?? randomUUID() }
    tab.hintRequest = scope.request
    tab.hintRequestOrigin = ownerBase.origin
    const snapshot = ++tab.hintSnapshot
    const geometry = tab.hintGeometry
    const pendingOwner: PageHintOwner = { ...ownerBase, snapshot, geometry }
    tab.hintPendingOwner = pendingOwner
    const bounds = tab.view.getBounds()
    const shellZoom = deps.window()?.webContents.getZoomFactor() ?? 1
    const pageZoom = tab.view.webContents.getZoomFactor()
    const targets = await inPage<PageHintTarget[] | null>(
      tab,
      `__holiPage.hints.discover(${JSON.stringify({ ...ownerBase, snapshot, geometry, capture: tab.hintInput?.world ? null : (tab.hintInput?.local ?? null) })})`,
    ).catch(() => null)
    if (
      !targets ||
      !isPresented(tab) ||
      generation !== tab.vimGeneration ||
      tab.attachmentId !== attachment ||
      tab.vimNonce !== scope.nonce ||
      tab.hintRequest !== scope.request ||
      tab.hintSnapshot !== snapshot ||
      tab.hintGeometry !== geometry ||
      tab.shownLease !== lease ||
      shellZoom !== (deps.window()?.webContents.getZoomFactor() ?? 1) ||
      pageZoom !== tab.view.webContents.getZoomFactor() ||
      JSON.stringify(bounds) !== JSON.stringify(tab.view.getBounds()) ||
      !scopeMatches(tab, scope)
    )
      return null
    const batch: ChildHintBatch = { owner: pendingOwner, worlds: [], targets: new Map() }
    tab.childHints = batch
    const ownsDiscovery = () =>
      isPresented(tab) &&
      scopeMatches(tab, scope) &&
      generation === tab.vimGeneration &&
      tab.attachmentId === attachment &&
      tab.shownLease === lease &&
      tab.hintRequest === scope.request &&
      tab.hintSnapshot === snapshot &&
      tab.hintGeometry === geometry &&
      !tab.hintClosed &&
      tab.childHints === batch &&
      shellZoom === (deps.window()?.webContents.getZoomFactor() ?? 1) &&
      pageZoom === tab.view.webContents.getZoomFactor() &&
      JSON.stringify(bounds) === JSON.stringify(tab.view.getBounds())
    const combined = [...targets].slice(0, 200)
    const worlds = await tab.childVim!.hintWorlds().catch(() => [])
    if (!ownsDiscovery()) {
      for (const world of worlds) world.dispose()
      retireChildHints(tab, pendingOwner)
      return null
    }
    const dispatched: ChildHintWorld[] = []
    try {
      for (const [worldIndex, world] of worlds.entries()) {
        if (combined.length >= 200) {
          for (const unused of worlds.slice(worldIndex)) unused.dispose()
          break
        }
        if (!world.current()) {
          world.dispose()
          continue
        }
        try {
          const clip = await world.visibleClip()
          if (!ownsDiscovery() || !world.current()) {
            world.dispose()
            retireChildHints(tab, pendingOwner)
            return null
          }
          if (!clip) {
            world.dispose()
            continue
          }
          const localClip = {
            x: clip.left,
            y: clip.top,
            width: clip.right - clip.left,
            height: clip.bottom - clip.top,
          }
          dispatched.push(world)
          const childTargets = await world.evaluate<PageHintTarget[] | null>(
            `__holiPage.hints.discover(${JSON.stringify({ ...pendingOwner, capture: tab.hintInput?.world?.key === world.key ? tab.hintInput.local : null })}, ${JSON.stringify(localClip)})`,
          )
          if (!ownsDiscovery()) {
            retireChildHints(tab, pendingOwner)
            return null
          }
          if (!childTargets || !world.current()) throw new Error('child snapshot departed')
          const projected = await world.projectDirectPoints(childTargets)
          if (!ownsDiscovery()) {
            retireChildHints(tab, pendingOwner)
            return null
          }
          if (!world.current()) throw new Error('child snapshot departed')
          batch.worlds.push(world)
          for (const [index, target] of childTargets.entries()) {
            if (combined.length >= 200) break
            const point = projected[index]
            if (!point) continue
            const id = randomUUID()
            batch.targets.set(id, {
              world,
              localId: target.id,
              point: { x: target.x, y: target.y },
              projected: point,
            })
            combined.push({ ...target, id, x: point.x, y: point.y })
          }
        } catch {
          world.dispose()
          retireChildHints(tab, pendingOwner)
          return null
        }
      }
    } finally {
      const retained = new Set(batch.worlds)
      const cancelled = !ownsDiscovery() || batch.worlds.some((world) => !world.current())
      if (cancelled) {
        await Promise.all(
          dispatched.map((world) =>
            world
              .evaluate(`__holiPage.hints.clear(${JSON.stringify(pendingOwner)})`)
              .catch(() => false),
          ),
        )
      } else {
        await Promise.all(
          dispatched
            .filter((world) => !retained.has(world))
            .map((world) =>
              world
                .evaluate(`__holiPage.hints.clear(${JSON.stringify(pendingOwner)})`)
                .catch(() => false),
            ),
        )
      }
      for (const world of worlds) if (!retained.has(world)) world.dispose()
    }
    if (!ownsDiscovery() || batch.worlds.some((world) => !world.current())) {
      retireChildHints(tab, pendingOwner)
      return null
    }
    const owner = pendingOwner
    tab.hintPendingOwner = null
    tab.hintRequest = scope.request
    tab.hintRequestOrigin = owner.origin
    tab.hintClosed = false
    tab.hintRevision = 0
    tab.hintZoom = shellZoom
    tab.hintPageZoom = pageZoom
    tab.hintOwner = owner
    const capture = tab.hintRequestCapture
    const pendingKeys = tab.hintPendingKeys.get(capture ?? 0) ?? []
    tab.hintPendingKeys.delete(capture ?? 0)
    if (capture !== null) tab.hintCaptureOwner = { capture, owner }
    for (const key of pendingKeys) {
      const { capture: _capture, type: _type, owner: _owner, ...rawKey } = key as RawHintEvent
      deps.hints?.({ ...owner, type: 'key', ...rawKey }, () => hintOwns(tab, owner))
    }
    return {
      owner,
      targets: combined.map((target) => ({
        ...target,
        x: (bounds.x + target.x * pageZoom) / shellZoom,
        y: (bounds.y + target.y * pageZoom) / shellZoom,
      })),
    }
  }

  function scopeMatches(tab: Tab, scope: PageHintScope): boolean {
    return (
      scope.tab === tab.id &&
      scope.nonce === tab.vimNonce &&
      scope.attachment === tab.attachmentId &&
      Number.isSafeInteger(scope.request) &&
      scope.request > 0
    )
  }

  async function presentHints(
    owner: PageHintOwner,
    revision: number,
    labels: PageHintLabel[],
    theme: 'light' | 'dark',
    presentation: HintPresentation,
  ): Promise<boolean> {
    const tab = tabs.get(owner.tab)
    if (
      !tab ||
      !hintOwns(tab, owner) ||
      tab.hintZoom !== (deps.window()?.webContents.getZoomFactor() ?? 1) ||
      tab.hintPageZoom !== tab.view.webContents.getZoomFactor() ||
      !Number.isSafeInteger(revision) ||
      revision <= tab.hintRevision
    )
      return false
    tab.hintRevision = revision
    const generation = tab.vimGeneration
    const lease = tab.shownLease
    const batch = tab.childHints
    const rootLabels = labels.filter((label) => !batch?.targets.has(label.id))
    const result = await inPage<boolean>(
      tab,
      `__holiPage.hints.present(${JSON.stringify(owner)}, ${revision}, ${JSON.stringify(rootLabels)}, ${JSON.stringify(theme)}, ${JSON.stringify(presentation)})`,
    ).catch(() => false)
    if (!result || !hintOwns(tab, owner) || batch !== tab.childHints) return false
    for (const world of batch?.worlds ?? []) {
      const localLabels = labels
        .filter((label) => batch!.targets.get(label.id)?.world.key === world.key)
        .map((label) => ({ ...label, id: batch!.targets.get(label.id)!.localId }))
      const records = [...batch!.targets.values()].filter(
        (record) => record.world.key === world.key,
      )
      const points = await world
        .projectDirectPoints(records.map((record) => record.point))
        .catch(() => [])
      if (!hintOwns(tab, owner) || batch !== tab.childHints || !world.current()) return false
      if (
        points.length !== records.length ||
        points.some(
          (point, index) =>
            !point ||
            point.x !== records[index]!.projected.x ||
            point.y !== records[index]!.projected.y,
        )
      ) {
        await clearHints(owner)
        return false
      }
      const shown = await world
        .evaluate<boolean>(
          `__holiPage.hints.present(${JSON.stringify(owner)}, ${revision}, ${JSON.stringify(localLabels)}, ${JSON.stringify(theme)}, ${JSON.stringify(presentation)})`,
        )
        .catch(() => false)
      if (!shown || !hintOwns(tab, owner) || batch !== tab.childHints || !world.current()) {
        await clearHints(owner)
        return false
      }
    }
    return (
      result &&
      tabs.get(tab.id) === tab &&
      hintOwns(tab, owner) &&
      generation === tab.vimGeneration &&
      lease === tab.shownLease
    )
  }

  async function clearHints(scope: PageHintScope): Promise<void> {
    const tab = tabs.get(scope.tab)
    if (!tab || !scopeMatches(tab, scope) || scope.request < tab.hintRequest) return
    tab.hintRequest = scope.request
    tab.hintClosed = true
    const owner = tab.hintOwner ?? tab.hintPendingOwner
    const input = tab.hintInput
    retireChildHints(tab, owner ?? undefined)
    tab.hintOwner = null
    tab.hintPendingOwner = null
    const retiredOwner = tab.hintCaptureOwner?.owner ?? owner
    if (tab.hintInput) {
      tab.hintRetiredInput = tab.hintInput
      tab.hintInput = null
    }
    if (retiredOwner) {
      tab.hintRetiredCapture = {
        capture: tab.hintRequestCapture,
        owner: retiredOwner,
      }
    }
    tab.hintCaptureOwner = null
    tab.hintRequestCapture = null
    tab.hintPendingKeys.clear()
    tab.hintSnapshot++
    tab.hintRevision++
    if (input) {
      const call = `__holiPage.hints.cancelCapture(${JSON.stringify(input.local)})`
      if (input.world) await input.world.evaluate(call).catch(() => false)
      else await inPage<boolean>(tab, call).catch(() => false)
    }
    if (owner)
      await inPage<boolean>(tab, `__holiPage.hints.clear(${JSON.stringify(owner)})`).catch(
        () => false,
      )
  }

  async function activateHint(owner: PageHintOwner, id: string): Promise<boolean> {
    const tab = tabs.get(owner.tab)
    if (!tab || !hintOwns(tab, owner) || !isPresented(tab)) return false
    const generation = tab.vimGeneration
    const attachment = tab.attachmentId
    const lease = tab.shownLease
    const bounds = tab.view.getBounds()
    const shellZoom = deps.window()?.webContents.getZoomFactor() ?? 1
    const pageZoom = tab.view.webContents.getZoomFactor()
    if (shellZoom !== tab.hintZoom || pageZoom !== tab.hintPageZoom) {
      revokeHints(tab)
      return false
    }
    const batch = tab.childHints
    const child = batch?.targets.get(id)
    if (child) {
      const owns = () =>
        hintOwns(tab, owner) &&
        tab.childHints === batch &&
        child.world.current() &&
        generation === tab.vimGeneration &&
        attachment === tab.attachmentId &&
        lease === tab.shownLease &&
        shellZoom === (deps.window()?.webContents.getZoomFactor() ?? 1) &&
        pageZoom === tab.view.webContents.getZoomFactor() &&
        JSON.stringify(bounds) === JSON.stringify(tab.view.getBounds())
      const local = () =>
        child.world
          .evaluate<{ x: number; y: number; field: boolean } | null>(
            `__holiPage.hints.activate(${JSON.stringify(owner)}, ${JSON.stringify(child.localId)})`,
          )
          .catch(() => null)
      let point = await local()
      if (!point || !owns() || point.x !== child.point.x || point.y !== child.point.y) return false
      if (point.field) {
        const entered = await child.world
          .evaluate<boolean>(
            `__holiPage.hints.enterInsert(${JSON.stringify(owner)}, ${JSON.stringify(child.localId)})`,
          )
          .catch(() => false)
        if (!entered || !owns()) return false
      }
      point = await local()
      if (!point || !owns() || point.x !== child.point.x || point.y !== child.point.y) return false
      const validateTarget = async (actualLocalPoint: { x: number; y: number }) => {
        const finalPoint = await child.world
          .evaluate<boolean>(
            `__holiPage.hints.validatePoint(${JSON.stringify(owner)}, ${JSON.stringify(child.localId)}, ${JSON.stringify(actualLocalPoint)})`,
          )
          .catch(() => false)
        const metadata = await local()
        return (
          !!finalPoint &&
          !!metadata &&
          metadata.x === child.point.x &&
          metadata.y === child.point.y &&
          owns()
        )
      }
      const clicked = await child.world
        .clickDirect(point, owns, child.projected, validateTarget)
        .catch(() => false)
      await clearHints(owner)
      return clicked
    }
    const point = await inPage<{ x: number; y: number; field: boolean } | null>(
      tab,
      `__holiPage.hints.activate(${JSON.stringify(owner)}, ${JSON.stringify(id)})`,
    ).catch(() => null)
    if (
      !point ||
      !hintOwns(tab, owner) ||
      generation !== tab.vimGeneration ||
      attachment !== tab.attachmentId ||
      lease !== tab.shownLease ||
      shellZoom !== (deps.window()?.webContents.getZoomFactor() ?? 1) ||
      pageZoom !== tab.view.webContents.getZoomFactor() ||
      JSON.stringify(bounds) !== JSON.stringify(tab.view.getBounds())
    )
      return false
    const win = tab.shownIn
    if (!win || !isPresented(tab)) return false
    const check = await inPage<{ x: number; y: number; field: boolean } | null>(
      tab,
      `__holiPage.hints.activate(${JSON.stringify(owner)}, ${JSON.stringify(id)})`,
    ).catch(() => null)
    if (
      !check ||
      check.x !== point.x ||
      check.y !== point.y ||
      !hintOwns(tab, owner) ||
      generation !== tab.vimGeneration ||
      attachment !== tab.attachmentId ||
      lease !== tab.shownLease ||
      shellZoom !== (deps.window()?.webContents.getZoomFactor() ?? 1) ||
      pageZoom !== tab.view.webContents.getZoomFactor() ||
      JSON.stringify(bounds) !== JSON.stringify(tab.view.getBounds())
    )
      return false
    const at = { x: Math.round(check.x * pageZoom), y: Math.round(check.y * pageZoom) }
    const wc = tab.view.webContents
    if (point.field) {
      const entered = await inPage<boolean>(
        tab,
        `__holiPage.hints.enterInsert(${JSON.stringify(owner)}, ${JSON.stringify(id)})`,
      ).catch(() => false)
      if (!entered || !hintOwns(tab, owner)) return false
      const afterHandoff = await inPage<{ x: number; y: number; field: boolean } | null>(
        tab,
        `__holiPage.hints.activate(${JSON.stringify(owner)}, ${JSON.stringify(id)})`,
      ).catch(() => null)
      if (
        !afterHandoff ||
        Math.round(afterHandoff.x * pageZoom) !== at.x ||
        Math.round(afterHandoff.y * pageZoom) !== at.y
      )
        return false
    }
    const finalPointValid = await inPage<boolean>(
      tab,
      `__holiPage.hints.validatePoint(${JSON.stringify(owner)}, ${JSON.stringify(id)}, ${JSON.stringify({ x: at.x / pageZoom, y: at.y / pageZoom })})`,
    ).catch(() => false)
    if (!finalPointValid) return false
    const stillCaptured = (): boolean =>
      hintOwns(tab, owner) &&
      generation === tab.vimGeneration &&
      attachment === tab.attachmentId &&
      lease === tab.shownLease &&
      shellZoom === (deps.window()?.webContents.getZoomFactor() ?? 1) &&
      pageZoom === tab.view.webContents.getZoomFactor() &&
      JSON.stringify(bounds) === JSON.stringify(tab.view.getBounds())
    if (!stillCaptured()) return false
    wc.sendInputEvent({ type: 'mouseMove', ...at })
    if (!stillCaptured()) return false
    wc.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 })
    if (!stillCaptured()) return false
    wc.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
    await clearHints(owner)
    return true
  }

  async function settle(tab: Tab): Promise<void> {
    await delay(150)
    await stopped(tab.view.webContents, LOAD_MS)
    await delay(SETTLE_MS)
  }

  function applyZoom(tab: Tab): void {
    const wc = tab.view.webContents
    const factor = deps.zoom?.factor() ?? 1
    if (wc.isDestroyed() || Math.abs(wc.getZoomFactor() - factor) < 0.001) return
    wc.setZoomFactor(factor)
    revokeHints(tab)
  }

  function zoom(step?: ZoomStep): number {
    if (deps.zoom === undefined) return 1
    return step === undefined ? deps.zoom.factor() : deps.zoom.step(step)
  }

  async function load(tab: Tab, url: string): Promise<PageInfo> {
    current = tab.id
    await Promise.race([tab.view.webContents.loadURL(url).catch(() => {}), delay(LOAD_MS)])
    return info(tab)
  }

  function contextMenu(tab: Tab, params: Electron.ContextMenuParams): void {
    revokeHints(tab)
    const win = deps.window()
    if (!isPresented(tab) || win === null || tab.shownIn !== win) return
    const lease = tab.shownLease
    const attachment = tab.attachment
    const attached = (): boolean => attachment !== null && tab.attachment === attachment
    const live = (): boolean =>
      isPresented(tab) && tab.shownLease === lease && attached() && deps.window() === win
    const wc = tab.view.webContents
    const items: MenuItemConstructorOptions[] = []
    const link = params.linkURL
    if (link !== '' && isPageUrl(link)) {
      items.push(
        {
          label: 'Open Link in New Tab',
          click: () => {
            if (live()) void open({ url: link, reveal: true, attachment: live })
          },
        },
        {
          label: 'Open Link in Your Browser',
          click: () => {
            if (live()) void shell.openExternal(link)
          },
        },
        {
          label: 'Copy Link Address',
          click: () => {
            if (live()) clipboard.writeText(link)
          },
        },
        { type: 'separator' },
      )
    }
    if (params.isEditable) {
      items.push(
        {
          label: 'Cut',
          click: () => {
            if (live()) wc.cut()
          },
        },
        {
          label: 'Copy',
          click: () => {
            if (live()) wc.copy()
          },
        },
        {
          label: 'Paste',
          click: () => {
            if (live()) wc.paste()
          },
        },
        { type: 'separator' },
      )
    } else if (params.selectionText.trim() !== '') {
      items.push(
        {
          label: 'Copy',
          click: () => {
            if (live()) wc.copy()
          },
        },
        { type: 'separator' },
      )
    }
    items.push(
      {
        label: 'Back',
        enabled: wc.navigationHistory.canGoBack(),
        click: () => {
          if (live()) wc.navigationHistory.goBack()
        },
      },
      {
        label: 'Forward',
        enabled: wc.navigationHistory.canGoForward(),
        click: () => {
          if (live()) wc.navigationHistory.goForward()
        },
      },
      {
        label: 'Reload',
        click: () => {
          if (live()) wc.reload()
        },
      },
    )
    const menu = Menu.buildFromTemplate(items)
    tab.menu?.closePopup()
    tab.menu = menu
    menu.once('menu-will-close', () => {
      if (tab.menu === menu) tab.menu = null
    })
    menu.popup({ window: win })
  }

  function watch(tab: Tab): void {
    const wc = tab.view.webContents
    wc.setWindowOpenHandler(({ url }) => {
      if (!isLive(tab)) return { action: 'deny' }
      if (isPageUrl(url) && url !== 'about:blank') {
        const attachment = tab.attachment
        void open({
          url,
          reveal: true,
          attachment: () => isPresented(tab) && tab.attachment === attachment,
        })
      } else if (/^(mailto|tel):/i.test(url) && isPresented(tab)) toSystem(url)
      return { action: 'deny' }
    })
    const guard = (event: { preventDefault(): void }, url: string): void => {
      if (isPageUrl(url)) return
      event.preventDefault()
      if (/^(mailto|tel):/i.test(url) && isPresented(tab)) toSystem(url)
    }
    wc.on('will-navigate', (event) => guard(event, event.url))
    wc.on('will-redirect', (event) => guard(event, event.url))
    wc.on('did-start-navigation', (event) => {
      tab.childVim?.revoke()
      if (event.isMainFrame) {
        if (!event.isSameDocument) {
          tab.error = null
          tab.vimNavigationPending = true
        }
        resetVimOwnership(tab)
      }
      changed()
    })
    wc.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      if (!isMainFrame) {
        if (isPresented(tab) && tab.vimEnabled) tab.childVim?.configure(true)
        return
      }
      tab.vimNavigationPending = false
      if (code !== ERR_ABORTED) {
        tab.error = { code, description, url }
        revokeHints(tab)
        changed()
      }
      void initializeVim(tab)
    })
    wc.on('render-process-gone', (_event, details) => {
      revokeHints(tab)
      tab.error = {
        code: -1,
        description: `The page stopped (${details.reason}).`,
        url: wc.getURL(),
      }
      changed()
    })
    wc.on('page-favicon-updated', (_event, icons) => {
      tab.favicon = icons.find(isPageUrl) ?? null
      changed()
    })
    for (const name of ['did-start-loading', 'page-title-updated'] as const) {
      wc.on(name as 'did-start-loading', changed)
    }
    wc.on('did-navigate', () => {
      applyZoom(tab)
      changed()
    })
    wc.on('did-stop-loading', () => {
      if (tab.vimNavigationPending) {
        tab.vimNavigationPending = false
        void initializeVim(tab)
      }
      changed()
    })
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (!isMainFrame) {
        if (isPresented(tab) && tab.vimEnabled) tab.childVim?.configure(true)
        return
      }
      resetVimOwnership(tab)
      void initializeVim(tab)
      changed()
    })
    wc.on('did-frame-finish-load', (_event, isMainFrame) => {
      if (!isMainFrame && isPresented(tab) && tab.vimEnabled) tab.childVim?.configure(true)
    })
    wc.on('did-finish-load', () => {
      tab.vimNavigationPending = false
      void initializeVim(tab)
    })
    wc.on('zoom-changed', () => revokeHints(tab))
    const shellContents = deps.window()?.webContents
    if (shellContents && !shellZoomListeners.some(({ contents }) => contents === shellContents)) {
      const listener = () => {
        for (const candidate of tabs.values()) revokeHints(candidate)
      }
      const retired = () => {
        splitFocus = null
      }
      const navigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (details.isMainFrame && !details.isSameDocument) retired()
      }
      shellZoomListeners.push({ contents: shellContents, listener, navigation, retired })
      shellContents.on('zoom-changed', listener)
      shellContents.on('did-start-navigation', navigation)
      shellContents.on('render-process-gone', retired)
      shellContents.on('destroyed', retired)
    }
    wc.on('context-menu', (_event, params) => contextMenu(tab, params))
    wc.on('before-input-event', (event, input) => {
      if (!isPresented(tab) || input.type !== 'keyDown') return
      setTimeout(() => reportVim(tab), 0)
      const win = deps.window()
      if (win === null) return
      const lease = tab.shownLease
      const attachment = tab.attachment
      const live = (): boolean =>
        isPresented(tab) &&
        tab.shownLease === lease &&
        tab.attachment === attachment &&
        deps.window() === win
      const handleSplit = createSplitFocusInput({
        context: () => (live() ? splitFocus : null),
        source: () => (live() ? `holi:surface:browser:${tab.id}` : null),
        deliver: (split, valid) => {
          win.webContents.focus()
          deps.key(
            tab.id,
            {
              key: input.key,
              code: input.code,
              meta: input.meta,
              ctrl: input.control,
              shift: input.shift,
              alt: input.alt,
              isComposing: input.isComposing,
              repeat: input.isAutoRepeat,
              splitFocus: split,
            },
            () => live() && valid(),
          )
        },
      })
      if (handleSplit(input)) {
        event.preventDefault()
        return
      }
      const command = process.platform === 'darwin' ? input.meta : input.control
      if (!command) return
      const key = input.key.toLowerCase()
      if (['meta', 'control', 'shift', 'alt'].includes(key)) return
      const step = input.alt ? undefined : zoomStepFor(input)
      if (step !== undefined) {
        event.preventDefault()
        zoom(step)
        return
      }
      if (PAGE_KEYS.has(key) && !input.alt) return
      if (key === 'w' && !input.alt && !input.shift) return
      event.preventDefault()
      if (key === 'l') {
        if (live()) {
          win.webContents.focus()
          deps.address(tab.id, live)
        }
        return
      }
      if (key === 'r') return void wc.reload()
      if (key === '[') return void wc.navigationHistory.goBack()
      if (key === ']') return void wc.navigationHistory.goForward()
      if (!live()) return
      win.webContents.focus()
      deps.key(
        tab.id,
        {
          key: input.key,
          code: input.code,
          meta: input.meta,
          ctrl: input.control,
          shift: input.shift,
          alt: input.alt,
          isComposing: input.isComposing,
          repeat: input.isAutoRepeat,
        },
        live,
      )
    })
  }

  async function open({
    url,
    id,
    reveal,
    attachment,
  }: {
    url?: string
    id?: string
    reveal: boolean
    attachment?: () => boolean
  }): Promise<PageInfo> {
    const known = id === undefined ? undefined : tabs.get(id)
    if (known !== undefined) return url === undefined ? info(known) : load(known, url)
    const ses = browserSession()
    installBrowserAdBlocking(ses)
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        safeDialogs: true,
        backgroundThrottling: false,
      },
    })
    view.setBackgroundColor('#ffffffff')
    view.setBounds({ x: 0, y: 0, ...UNSEEN })
    const tab: Tab = {
      id: id ?? randomUUID().slice(0, 8),
      view,
      error: null,
      favicon: null,
      shownIn: null,
      shownLease: null,
      attachment: null,
      attachmentId: null,
      menu: null,
      vimNonce: null,
      vimGeneration: 0,
      vimRevision: 0,
      vimRequestOwner: null,
      vimRequestRevision: 0,
      vimModeSequence: 0,
      vimPoll: null,
      vimLastSnapshot: null,
      vimNavigationPending: false,
      childVim: null,
      cookieBanners: createCookieBanners(view.webContents, COOKIE_BANNER_SCRIPT),
      preflight: Promise.resolve(),
      preflightDone: false,
      vimEnabled: false,
      vimFocusedFrame: null,
      hintRequest: 0,
      hintOwner: null,
      hintPendingOwner: null,
      hintRequestOrigin: null,
      hintRequestCapture: null,
      hintCaptureOwner: null,
      hintRetiredCapture: null,
      hintPendingKeys: new Map(),
      hintRevision: 0,
      hintSnapshot: 0,
      hintGeometry: 0,
      hintDraining: false,
      hintClosed: false,
      hintZoom: 1,
      hintPageZoom: 1,
      childHints: null,
      hintInput: null,
      hintRetiredInput: null,
      hintCaptureSequence: 0,
    }
    tab.childVim = createChildFrameVim(
      view.webContents,
      () => isPresented(tab),
      () => {
        const win = tab.shownIn
        if (win && !win.isDestroyed()) win.webContents.focus()
      },
    )
    tab.preflight = Promise.race([tab.cookieBanners.ready, delay(1_000)])
      .catch((error: unknown) => {
        if (isLive(tab)) console.warn('[browser] cookie banner handling unavailable', error)
      })
      .then(() => {
        tab.preflightDone = true
      })
    tabs.set(tab.id, tab)
    current = tab.id
    watch(tab)
    changed()
    if (reveal && deps.window() !== null)
      deps.reveal(tab.id, () => isLive(tab) && (attachment === undefined || attachment()))
    if (url !== undefined) return load(tab, url)
    return info(tab)
  }

  function hide(tab: Tab): void {
    tab.childVim?.revoke(true)
    tab.vimEnabled = false
    const win = tab.shownIn
    revokeHints(tab)
    tab.shownIn = null
    tab.shownLease = null
    tab.attachment = null
    tab.attachmentId = null
    tab.vimLastSnapshot = null
    if (tab.vimPoll !== null) clearInterval(tab.vimPoll)
    tab.vimPoll = null
    tab.vimRevision++
    if (tab.vimNonce !== null && !tab.view.webContents.isDestroyed()) {
      void inPage<boolean>(
        tab,
        `__holiPage.vim.configure(false, ${tab.vimRevision}, ${JSON.stringify(tab.vimNonce)})`,
      ).catch(() => {})
    }
    tab.menu?.closePopup()
    tab.menu = null
    if (win !== null && !win.isDestroyed()) win.contentView.removeChildView(tab.view)
  }

  function onScreen(tab: Tab): boolean {
    return isPresented(tab) && tab.shownIn !== null && tab.shownIn.isVisible()
  }

  async function press(tab: Tab, spec: string): Promise<void> {
    const { code, modifiers } = parseKey(spec)
    const wc = tab.view.webContents
    wc.sendInputEvent({ type: 'keyDown', keyCode: code, modifiers })
    const char = code === 'Enter' ? '\r' : code === 'Space' ? ' ' : code.length === 1 ? code : null
    if (char !== null) wc.sendInputEvent({ type: 'char', keyCode: char, modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode: code, modifiers })
  }

  let splitFocus: SplitFocusContext | null = null
  const offZoom = deps.zoom?.follow(() => {
    for (const tab of tabs.values()) applyZoom(tab)
  })
  const offDisplay = deps.onDisplayChange?.(() => {
    splitFocus = null
    for (const tab of tabs.values()) hide(tab)
  })

  return {
    setSplitFocus: (context) => {
      splitFocus = context
    },
    list,
    current: () => current,
    has: (id) => tabs.has(id),
    open,
    zoom,

    navigate: (id, url) => load(tabOf(id), url),

    async back(id) {
      const tab = tabOf(id)
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      current = id
      if (tab.view.webContents.navigationHistory.canGoBack()) {
        tab.view.webContents.navigationHistory.goBack()
        await settle(tab)
      }
      return info(tab)
    },

    async forward(id) {
      const tab = tabOf(id)
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      current = id
      if (tab.view.webContents.navigationHistory.canGoForward()) {
        tab.view.webContents.navigationHistory.goForward()
        await settle(tab)
      }
      return info(tab)
    },

    async reload(id) {
      const tab = tabOf(id)
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      current = id
      tab.view.webContents.reload()
      await settle(tab)
      return info(tab)
    },

    stop(id) {
      const tab = tabOf(id)
      tab.view.webContents.stop()
      return info(tab)
    },

    close(id) {
      const tab = tabs.get(id)
      if (tab === undefined) return
      hide(tab)
      tab.childVim?.dispose()
      void tab.cookieBanners.dispose()
      tabs.delete(id)
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
      if (current === id) current = [...tabs.keys()].at(-1) ?? null
      changed()
    },

    async read(id) {
      const tab = tabOf(id)
      current = id
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      await stopped(tab.view.webContents, LOAD_MS)
      const page = info(tab)
      if (page.url === '') return { id, url: '', title: '', text: '', truncated: false }
      const read = await inPage<{ title: string; url: string; text: string; truncated: boolean }>(
        tab,
        `__holiPage.read(${READ_MAX})`,
      )
      return { id, ...read }
    },

    async click(id, ref) {
      const tab = tabOf(id)
      current = id
      const point = await inPage<{ x: number; y: number; lands: boolean } | null>(
        tab,
        `__holiPage.point(${ref})`,
      )
      if (point === null) throw gone(ref)
      if (onScreen(tab) && point.lands) {
        const at = { x: Math.round(point.x), y: Math.round(point.y) }
        const wc = tab.view.webContents
        wc.sendInputEvent({ type: 'mouseMove', ...at })
        wc.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
      } else if (!(await inPage<boolean>(tab, `__holiPage.click(${ref})`))) {
        throw gone(ref)
      }
      await settle(tab)
      return info(tab)
    },

    async type(id, ref, text, submit) {
      const tab = tabOf(id)
      current = id
      const json = JSON.stringify(text)
      const focused = await inPage<boolean>(tab, `__holiPage.focus(${ref})`)
      let typed = false
      if (focused && text !== '') {
        await tab.view.webContents.insertText(text)
        const value = await inPage<string | null>(tab, `__holiPage.valueOf(${ref})`)
        typed = value !== null && value.includes(text)
      }
      if (!typed && !(await inPage<boolean>(tab, `__holiPage.fill(${ref}, ${json})`))) {
        const exists = await inPage<string | null>(tab, `__holiPage.valueOf(${ref})`)
        if (exists === null && !focused) throw gone(ref)
        throw new CapabilityError(
          'BAD_REQUEST',
          `control ${ref} does not take text${exists === null ? '' : ' (or has no such option)'}`,
          'type into a textbox, searchbox or select from holi browser read',
        )
      }
      if (submit) await press(tab, 'Enter')
      await settle(tab)
      return info(tab)
    },

    async press(id, key) {
      const tab = tabOf(id)
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      current = id
      await press(tab, key)
      await settle(tab)
      return info(tab)
    },

    async scroll(id, to) {
      const tab = tabOf(id)
      current = id
      const at = await inPage<{ atEnd: boolean }>(tab, `__holiPage.scroll(${JSON.stringify(to)})`)
      await delay(SETTLE_MS)
      return { ...info(tab), atEnd: at.atEnd }
    },

    async screenshot(id) {
      const tab = tabOf(id)
      current = id
      await tab.preflight
      if (!isLive(tab)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`)
      await stopped(tab.view.webContents, LOAD_MS)
      const image = await tab.view.webContents.capturePage(undefined, { stayHidden: true })
      if (image.isEmpty()) {
        throw new CapabilityError(
          'UNAVAILABLE',
          'the page has not drawn yet',
          'open its tab in Holi, or wait for it to load, then try again',
        )
      }
      return image.toPNG()
    },

    async still(id) {
      const tab = tabOf(id)
      const image = await tab.view.webContents.capturePage()
      if (image.isEmpty()) return null
      return `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`
    },

    placementGuard,

    configureVim,
    hintRequestCurrent,
    discoverHints,
    presentHints,
    clearHints,
    activateHint,

    place(id, rect) {
      const tab = tabs.get(id)
      if (tab === undefined) return
      if (disposed) return
      const win = deps.window()
      if (rect === null || win === null || rect.width < 1 || rect.height < 1) return hide(tab)
      const presentation = deps.presentationLease?.() ?? (() => true)
      if (!presentation()) return hide(tab)
      if (tab.shownIn !== win || tab.shownLease?.() !== true) {
        hide(tab)
        win.contentView.addChildView(tab.view)
        tab.shownIn = win
        tab.shownLease = presentation
        tab.attachment = Symbol(id)
        tab.attachmentId = randomUUID()
        tab.hintRequest = 0
        tab.hintSnapshot = 0
        tab.hintRevision = 0
        tab.hintClosed = false
        tab.hintRequestOrigin = null
        tab.hintRetiredCapture = null
        tab.hintPendingOwner = null
        tab.vimLastSnapshot = null
        tab.vimPoll = setInterval(() => reportVim(tab), 250)
        current = id
      }
      const zoom = win.webContents.getZoomFactor()
      const nextBounds = {
        x: Math.round(rect.x * zoom),
        y: Math.round(rect.y * zoom),
        width: Math.round(rect.width * zoom),
        height: Math.round(rect.height * zoom),
      }
      const previousBounds = tab.view.getBounds()
      if (
        tab.hintZoom !== zoom ||
        previousBounds.x !== nextBounds.x ||
        previousBounds.y !== nextBounds.y ||
        previousBounds.width !== nextBounds.width ||
        previousBounds.height !== nextBounds.height
      )
        revokeHints(tab)
      tab.view.setBounds({
        x: Math.round(rect.x * zoom),
        y: Math.round(rect.y * zoom),
        width: Math.round(rect.width * zoom),
        height: Math.round(rect.height * zoom),
      })
      reportVim(tab)
    },

    dispose() {
      if (disposed) return
      disposed = true
      splitFocus = null
      offZoom?.()
      offDisplay?.()
      for (const { contents, listener, navigation, retired } of shellZoomListeners) {
        contents.off('zoom-changed', listener)
        contents.off('did-start-navigation', navigation)
        contents.off('render-process-gone', retired)
        contents.off('destroyed', retired)
      }
      shellZoomListeners.length = 0
      for (const id of [...tabs.keys()]) {
        const tab = tabs.get(id)!
        hide(tab)
        tab.childVim?.dispose()
        void tab.cookieBanners.dispose()
        if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
      }
      tabs.clear()
      current = null
    },
  }
}
