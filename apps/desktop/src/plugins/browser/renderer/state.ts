import type { NativeSplitFocus } from '@holi/shared'
import { atom } from 'jotai'
import { GlobeIcon } from 'lucide-react'
import {
  activeRemoteAtom,
  dispatchNativeSplitFocusAtom,
  closeSurfaceTabsAtom,
  openSurfaceAtom,
  surfaceTabIdsAtom,
  type CommandMenuEntry,
  type PluginEventHandler,
  type PluginStore,
  type SurfaceTabLook,
} from '@/plugin-api'
import { browserCap } from './browser-cap'
import { pageLabel, type PageInfo } from '../shared/page'
import { dispatchBrowserHintEvent } from './browser-hints'

export const BROWSER = 'browser'
export const BROWSER_SURFACE = 'browser'

export const pagesAtom = atom<readonly PageInfo[]>([])

export const vimModesAtom = atom<
  Record<string, { nonce: string; attachment: string; revision: number; mode: 'insert' | 'normal' }>
>({})

export const addressAskAtom = atom<{ id: string; n: number } | null>(null)

export const tabLooksAtom = atom((get): readonly SurfaceTabLook[] =>
  get(pagesAtom).map((p) => ({
    id: p.id,
    label: pageLabel(p),
    ...(p.url === '' ? {} : { tooltip: p.url }),
  })),
)

const SAVED = 'holi.browser.addresses'
const CLOSED = 'holi.browser.closed-addresses'
const CLOSED_LIMIT = 50

function savedAddresses(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED) ?? '{}')
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function saveAddresses(addresses: Record<string, string>): void {
  try {
    localStorage.setItem(SAVED, JSON.stringify(addresses))
  } catch {}
}

function closedAddresses(): Record<string, Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CLOSED) ?? '{}')
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, Record<string, string>>)
      : {}
  } catch {
    return {}
  }
}

function saveClosedAddresses(addresses: Record<string, Record<string, string>>): void {
  try {
    localStorage.setItem(CLOSED, JSON.stringify(addresses))
  } catch {}
}

const newPageAtom = atom(null, async (get, set, url?: string): Promise<void> => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const page = await browserCap.open(remote, { shown: true, ...(url === undefined ? {} : { url }) })
  set(openSurfaceAtom, BROWSER_SURFACE, page.id)
})

export const browserMenuEntriesAtom = atom((): readonly CommandMenuEntry[] => [
  {
    id: 'new',
    label: 'New Browser Tab',
    group: 'action',
    icon: GlobeIcon,
    keywords: ['web', 'browse', 'url', 'website'],
  },
])

export const runBrowserMenuEntryAtom = atom(null, (_get, set, id: string): void => {
  if (id === 'new') void set(newPageAtom)
})

function replayKey(payload: unknown): void {
  const k = payload as Partial<
    Record<'key' | 'code', string> &
      Record<'meta' | 'ctrl' | 'shift' | 'alt' | 'isComposing' | 'repeat', boolean>
  >
  if (typeof k.key !== 'string') return
  const event = new KeyboardEvent('keydown', {
    key: k.key,
    code: k.code ?? '',
    metaKey: k.meta === true,
    ctrlKey: k.ctrl === true,
    shiftKey: k.shift === true,
    altKey: k.alt === true,
    isComposing: k.isComposing === true,
    repeat: k.repeat === true,
    bubbles: true,
    cancelable: true,
  })
  ;(document.activeElement ?? document.body).dispatchEvent(event)
}

let asks = 0

const pendingReveals = new Map<string, Set<string>>()

export const browserEvents: Readonly<Record<string, PluginEventHandler>> = {
  tabs: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom)) {
      const list = payload as PageInfo[]
      const pending = pendingReveals.get(remote)
      if (pending !== undefined) {
        for (const id of pending) pending.delete(id)
        if (pending.size === 0) pendingReveals.delete(remote)
      }
      store.set(pagesAtom, list)
    }
  },
  reveal: ({ remote, payload }, store) => {
    const id = (payload as { id?: unknown }).id
    if (remote === store.get(activeRemoteAtom) && typeof id === 'string') {
      const pending = pendingReveals.get(remote) ?? new Set<string>()
      pending.add(id)
      pendingReveals.set(remote, pending)
      store.set(openSurfaceAtom, BROWSER_SURFACE, id)
    }
  },
  address: ({ remote, payload }, store) => {
    const id = (payload as { id?: unknown }).id
    if (remote === store.get(activeRemoteAtom) && typeof id === 'string') {
      store.set(addressAskAtom, { id, n: ++asks })
    }
  },
  key: ({ remote, payload }, store) => {
    if (remote !== store.get(activeRemoteAtom)) return
    const split = (payload as { splitFocus?: NativeSplitFocus }).splitFocus
    if (split) store.set(dispatchNativeSplitFocusAtom, split)
    else replayKey(payload)
  },
  hints: ({ remote, payload }, store) => {
    if (remote === store.get(activeRemoteAtom)) dispatchBrowserHintEvent(remote, payload)
  },
  'vim-mode': ({ remote, payload }, store) => {
    if (remote !== store.get(activeRemoteAtom) || typeof payload !== 'object' || payload === null)
      return
    const value = payload as {
      id?: unknown
      nonce?: unknown
      attachment?: unknown
      revision?: unknown
      mode?: unknown
    }
    if (
      typeof value.id !== 'string' ||
      typeof value.nonce !== 'string' ||
      typeof value.attachment !== 'string' ||
      !Number.isSafeInteger(value.revision) ||
      !['insert', 'normal'].includes(String(value.mode))
    )
      return
    store.set(vimModesAtom, (modes) => ({
      ...modes,
      [value.id as string]: {
        nonce: value.nonce as string,
        attachment: value.attachment as string,
        revision: value.revision as number,
        mode: value.mode as 'insert' | 'normal',
      },
    }))
  },
}

export function browserVault(remote: string, store: PluginStore): () => void {
  const tabs = surfaceTabIdsAtom(BROWSER_SURFACE, remote)
  const asked = store.get(pagesAtom)
  const knownAddresses = savedAddresses()
  const closed = closedAddresses()
  const archive = (closed[remote] ??= {})
  for (const page of asked) {
    knownAddresses[page.id] = page.url
    delete archive[page.id]
  }
  saveAddresses(knownAddresses)
  saveClosedAddresses(closed)
  let stopped = false
  let pages = new Set(asked.map((p) => p.id))
  let open = new Set(store.get(tabs))
  const requested = new Set<string>()
  const closing = new Set<string>()
  const opened = new Set<string>()
  const reopening = new Map<string, Promise<void>>()

  const addressFor = (id: string): string | undefined =>
    savedAddresses()[id] ?? closedAddresses()[remote]?.[id]

  const ensureOpen = (id: string): void => {
    if (
      stopped ||
      pendingReveals.get(remote)?.has(id) ||
      !requested.has(id) ||
      !store.get(tabs).includes(id) ||
      opened.has(id)
    )
      return
    if (reopening.has(id)) return
    if (pages.has(id)) {
      if (!closing.has(id)) requested.delete(id)
      return
    }
    const url = addressFor(id)
    if (url === undefined) {
      requested.delete(id)
      store.set(
        closeSurfaceTabsAtom,
        BROWSER_SURFACE,
        store.get(tabs).filter((tab) => tab !== id),
        remote,
      )
      return
    }
    const pending = browserCap
      .open(remote, { reopen: id, url, shown: true })
      .then(async () => {
        if (stopped || !store.get(tabs).includes(id)) {
          await browserCap.close(remote, { tab: id }).catch(() => {})
        } else {
          requested.delete(id)
          opened.add(id)
        }
      })
      .catch(() => {
        requested.delete(id)
        if (!stopped && store.get(tabs).includes(id))
          store.set(
            closeSurfaceTabsAtom,
            BROWSER_SURFACE,
            store.get(tabs).filter((tab) => tab !== id),
            remote,
          )
      })
      .finally(() => reopening.delete(id))
    reopening.set(id, pending)
  }

  void browserCap
    .tabs(remote)
    .then((list) => {
      if (stopped) return
      if (store.get(pagesAtom) === asked) store.set(pagesAtom, list)
      const authoritative = store.get(pagesAtom)
      const live = new Set(authoritative.map((p) => p.id))
      for (const id of store.get(tabs)) {
        if (live.has(id)) continue
        requested.add(id)
        ensureOpen(id)
      }
    })
    .catch(() => {})

  const offPages = store.sub(pagesAtom, () => {
    const list = store.get(pagesAtom)
    const now = new Set(list.map((p) => p.id))
    const gone = [...pages].filter((id) => !now.has(id))
    pages = now
    for (const id of gone) closing.delete(id)
    for (const id of now) opened.delete(id)
    for (const id of gone) opened.delete(id)
    const activeTabs = store.get(tabs)
    const lost = gone.filter((id) => !requested.has(id))
    if (lost.length > 0) {
      store.set(
        closeSurfaceTabsAtom,
        BROWSER_SURFACE,
        activeTabs.filter((id) => !lost.includes(id)),
        remote,
      )
    }
    const saved = savedAddresses()
    const closed = closedAddresses()
    const archive = (closed[remote] ??= {})
    for (const id of gone) {
      const url = saved[id]
      if (url !== undefined) {
        delete archive[id]
        archive[id] = url
      }
      delete saved[id]
    }
    for (const p of list) {
      saved[p.id] = p.url
      delete archive[p.id]
    }
    const recent = Object.keys(archive)
    for (const id of recent.slice(0, -CLOSED_LIMIT)) delete archive[id]
    saveAddresses(saved)
    saveClosedAddresses(closed)
    for (const id of requested) ensureOpen(id)
  })

  const offTabs = store.sub(tabs, () => {
    const now = new Set(store.get(tabs))
    for (const id of open) {
      if (!now.has(id)) {
        requested.delete(id)
        if (pages.has(id)) closing.add(id)
        if (!reopening.has(id)) void browserCap.close(remote, { tab: id }).catch(() => {})
      }
    }
    for (const id of now) {
      if (open.has(id)) continue
      if (!pages.has(id) || closing.has(id)) {
        requested.add(id)
        ensureOpen(id)
      }
    }
    open = now
  })

  return () => {
    stopped = true
    pendingReveals.delete(remote)
    offPages()
    offTabs()
    store.set(pagesAtom, [])
    store.set(vimModesAtom, {})
  }
}
