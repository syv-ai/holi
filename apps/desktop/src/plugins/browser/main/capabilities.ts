import { fenceUntrusted, isHintPresentation, type HintPresentation } from '@holi/shared'
import {
  cap,
  CapabilityError,
  flagParam,
  optionalStringParam,
  paramsObject,
  stringParam,
  writeScreenshot,
} from '../../../main/plugin-api'
import {
  isPageUrl,
  SCROLL_TO,
  type PageHintLabel,
  type PageHintOwner,
  type PageHintScope,
  type PageInfo,
  type PageRead,
  type ScrollTo,
} from '../shared/page'
import type { ZoomStep } from '../shared/zoom'

export const BROWSER_NAMESPACES = ['browser'] as const

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Pages {
  list(): PageInfo[]
  current(): string | null
  has(id: string): boolean
  open(options: { url?: string; id?: string; reveal: boolean }): Promise<PageInfo>
  navigate(id: string, url: string): Promise<PageInfo>
  back(id: string): Promise<PageInfo>
  forward(id: string): Promise<PageInfo>
  reload(id: string): Promise<PageInfo>
  stop(id: string): PageInfo
  close(id: string): void
  read(id: string): Promise<PageRead>
  click(id: string, ref: number): Promise<PageInfo>
  type(id: string, ref: number, text: string, submit: boolean): Promise<PageInfo>
  press(id: string, key: string): Promise<PageInfo>
  scroll(id: string, to: ScrollTo): Promise<PageInfo & { atEnd: boolean }>
  screenshot(id: string): Promise<Uint8Array>
  still(id: string): Promise<string | null>
  zoom(step?: ZoomStep): number
}

export interface BrowserHintPages extends Pages {
  hintRequestCurrent(scope: PageHintScope, origin: string): Promise<boolean>
  discoverHints(scope: PageHintScope): Promise<{
    owner: PageHintOwner
    targets: { id: string; label: string; x: number; y: number }[]
  } | null>
  presentHints(
    owner: PageHintOwner,
    revision: number,
    labels: PageHintLabel[],
    theme: 'light' | 'dark',
    presentation: HintPresentation,
  ): Promise<boolean>
  clearHints(scope: PageHintScope): Promise<void>
  activateHint(owner: PageHintOwner, id: string): Promise<boolean>
}

const NO_TAB = 'open one first: holi browser open <url>, or holi browser tabs to see what is open'

function tab(pages: Pages, id: string | undefined): string {
  if (id !== undefined) {
    if (!pages.has(id)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`, NO_TAB)
    return id
  }
  const current = pages.current()
  if (current === null) throw new CapabilityError('NOT_FOUND', 'no browser tab is open', NO_TAB)
  return current
}

function pageUrl(raw: Record<string, unknown>): string {
  const url = stringParam(raw, 'url').trim()
  if (!isPageUrl(url)) {
    throw new CapabilityError('BAD_REQUEST', `not a web address: ${url}`, 'give an http(s) address')
  }
  return url
}

function refParam(raw: Record<string, unknown>): number {
  const value = raw['ref']
  const n = typeof value === 'string' ? Number(value.replace(/^\[|\]$/g, '')) : value
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    throw new CapabilityError('BAD_REQUEST', 'ref must be a control number from holi browser read')
  }
  return n
}

const tabParams = (raw: unknown): { tab?: string } => {
  const id = optionalStringParam(paramsObject(raw), 'tab')
  return id === undefined ? {} : { tab: id }
}

function pageLine(page: PageInfo): string {
  const where = page.url === '' ? 'blank' : page.url
  const state = page.loading ? ' (still loading)' : ''
  const failed = page.error === null ? '' : `\nfailed to load: ${page.error.description}`
  return `[${page.id}] ${page.title || '(no title)'} — ${where}${state}${failed}`
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

const fencePage = <P extends { title: string; url: string }>(page: P, from = hostOf(page.url)) => ({
  ...page,
  title: fenceUntrusted(page.title, 'web', from === '' ? {} : { from }),
})

export function browserHintCapabilities(pages: BrowserHintPages) {
  const scope = (raw: unknown): PageHintScope => {
    const p = paramsObject(raw)
    const tab = stringParam(p, 'tab')
    const nonce = stringParam(p, 'nonce')
    const attachment = stringParam(p, 'attachment')
    const request = p['request']
    if (!Number.isSafeInteger(request) || (request as number) < 1)
      throw new CapabilityError('BAD_REQUEST', 'request must be a positive safe integer')
    if (
      !tab ||
      tab.length > 128 ||
      !nonce ||
      nonce.length > 128 ||
      !attachment ||
      attachment.length > 128
    )
      throw new CapabilityError('BAD_REQUEST', 'hint owner fields are too long')
    return { tab, nonce, attachment, request: request as number }
  }
  const ownerParams = (raw: unknown) => {
    const envelope = paramsObject(raw)
    const p = paramsObject(envelope['p'])
    const owner = envelope['owner'] as PageHintOwner
    if (
      !owner ||
      typeof owner !== 'object' ||
      typeof owner.tab !== 'string' ||
      owner.tab.length < 1 ||
      owner.tab.length > 128 ||
      typeof owner.nonce !== 'string' ||
      owner.nonce.length < 1 ||
      owner.nonce.length > 128 ||
      typeof owner.attachment !== 'string' ||
      owner.attachment.length < 1 ||
      owner.attachment.length > 128 ||
      typeof owner.origin !== 'string' ||
      owner.origin.length < 1 ||
      owner.origin.length > 128 ||
      !Number.isSafeInteger(owner.request) ||
      !Number.isSafeInteger(owner.snapshot) ||
      !Number.isSafeInteger(owner.geometry) ||
      owner.request < 1 ||
      owner.snapshot < 1 ||
      owner.geometry < 0
    )
      throw new CapabilityError('BAD_REQUEST', 'invalid hint owner')
    return { owner, p }
  }
  return {
    'browser.hints-current': cap({
      doors: ['ui'],
      params: (raw: unknown) => {
        const parsed = scope(raw)
        const origin = stringParam(paramsObject(raw), 'origin')
        if (!origin || origin.length > 128)
          throw new CapabilityError('BAD_REQUEST', 'invalid hint origin')
        return { ...parsed, origin }
      },
      run: async (_ctx, { origin, ...scope }) => pages.hintRequestCurrent(scope, origin),
    }),
    'browser.hints-discover': cap({
      doors: ['ui'],
      params: scope,
      run: async (_ctx, p) => pages.discoverHints(p),
    }),
    'browser.hints-present': cap({
      doors: ['ui'],
      params: ownerParams,
      run: async (_ctx, { owner, p }) => {
        const revision = p['revision'],
          labels = p['labels'],
          theme = p['theme']
        if (
          !Number.isSafeInteger(revision) ||
          (revision as number) < 1 ||
          !Array.isArray(labels) ||
          labels.length > 200 ||
          labels.some(
            (v) =>
              !v ||
              typeof v.id !== 'string' ||
              v.id.length < 1 ||
              v.id.length > 64 ||
              typeof v.key !== 'string' ||
              !/^[a-z]{1,4}$/.test(v.key),
          ) ||
          (theme !== 'light' && theme !== 'dark') ||
          !isHintPresentation(p['presentation'])
        )
          throw new CapabilityError('BAD_REQUEST', 'invalid hint labels, theme or revision')
        return pages.presentHints(
          owner,
          revision as number,
          labels as PageHintLabel[],
          theme as 'light' | 'dark',
          p['presentation'],
        )
      },
    }),
    'browser.hints-clear': cap({
      doors: ['ui'],
      params: scope,
      run: async (_ctx, p) => {
        await pages.clearHints(p)
        return { cleared: true }
      },
    }),
    'browser.hints-activate': cap({
      doors: ['ui'],
      params: ownerParams,
      run: async (_ctx, { owner, p }) => {
        if (typeof p['id'] !== 'string' || p['id'].length > 64)
          throw new CapabilityError('BAD_REQUEST', 'invalid target id')
        return pages.activateHint(owner, p['id'])
      },
    }),
  }
}

export function browserCapabilities(pages: Pages) {
  const at = (id: string | undefined): string => tab(pages, id)
  return {
    'browser.tabs': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'the open browser tabs, the one in use first' },
      params: () => ({}),
      run: async () => {
        const current = pages.current()
        const list = pages.list()
        return [...list.filter((p) => p.id === current), ...list.filter((p) => p.id !== current)]
      },
      cliValue: (list) => list.map((p) => fencePage(p)),
      text: (list) =>
        list.length === 0 ? 'no browser tabs are open' : list.map(pageLine).join('\n'),
    }),

    'browser.open': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['url?'],
        summary: 'open a web page in a new Holi tab (or --tab <id> to go there in that tab)',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const url = p['url'] === undefined || p['url'] === '' ? undefined : pageUrl(p)
        const id = optionalStringParam(p, 'tab')
        const reopen = optionalStringParam(p, 'reopen')
        const out: { url?: string; tab?: string; reopen?: string; shown?: boolean } = {}
        if (url !== undefined) out.url = url
        if (id !== undefined) out.tab = id
        if (reopen !== undefined) out.reopen = reopen
        if (p['shown'] === true) out.shown = true
        return out
      },
      run: async (_ctx, { url, tab: id, reopen, shown }) => {
        if (id !== undefined) {
          if (!pages.has(id)) throw new CapabilityError('NOT_FOUND', `no browser tab ${id}`, NO_TAB)
          return url === undefined
            ? pages.list().find((p) => p.id === id)!
            : pages.navigate(id, url)
        }
        return pages.open({
          ...(url === undefined ? {} : { url }),
          ...(reopen === undefined ? {} : { id: reopen }),
          reveal: shown !== true,
        })
      },
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.back': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'go back a page' },
      params: tabParams,
      run: async (_ctx, p) => pages.back(at(p.tab)),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.forward': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'go forward a page' },
      params: tabParams,
      run: async (_ctx, p) => pages.forward(at(p.tab)),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.reload': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'load the page again' },
      params: tabParams,
      run: async (_ctx, p) => pages.reload(at(p.tab)),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.stop': cap({
      doors: ['ui'],
      params: tabParams,
      run: async (_ctx, p) => pages.stop(at(p.tab)),
    }),

    'browser.zoom': cap({
      doors: ['ui'],
      params: (raw): { step?: ZoomStep } => {
        const step = optionalStringParam(paramsObject(raw), 'step')
        if (step === undefined) return {}
        if (step !== 'in' && step !== 'out' && step !== 'reset')
          throw new CapabilityError('BAD_REQUEST', `not a zoom step: ${step}`)
        return { step }
      },
      run: async (_ctx, { step }) => ({ factor: pages.zoom(step) }),
    }),

    'browser.close': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'close a browser tab' },
      params: tabParams,
      run: async (_ctx, p) => {
        const id = at(p.tab)
        pages.close(id)
        return { closed: id }
      },
      text: ({ closed }) => `closed ${closed}`,
    }),

    'browser.read': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'the page as text, its links, buttons and fields numbered for click and type',
      },
      params: tabParams,
      run: async (_ctx, p) => pages.read(at(p.tab)),
      cliValue: (page) => {
        const from = hostOf(page.url)
        return {
          ...fencePage(page, from),
          text: fenceUntrusted(page.text, 'web', from === '' ? {} : { from }),
        }
      },
      text: (page) =>
        [
          `[${page.id}] ${page.title} — ${page.url}`,
          '',
          page.text === '' ? '(the page shows no text)' : page.text,
          ...(page.truncated
            ? ['', '(cut here: holi browser scroll, then read again, for the rest)']
            : []),
        ].join('\n'),
    }),

    'browser.click': cap({
      doors: ['cli'],
      cli: { args: ['ref'], summary: 'click control <ref> from the last read' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...tabParams(p), ref: refParam(p) }
      },
      run: async (_ctx, p) => pages.click(at(p.tab), p.ref),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.type': cap({
      doors: ['cli'],
      cli: {
        args: ['ref', 'text'],
        flags: ['submit'],
        summary: 'type text into field <ref>, replacing it (--submit presses Enter after)',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const text = p['text']
        if (typeof text !== 'string') throw new CapabilityError('BAD_REQUEST', 'text is required')
        return { ...tabParams(p), ref: refParam(p), text, submit: flagParam(p, 'submit') }
      },
      run: async (_ctx, p) => pages.type(at(p.tab), p.ref, p.text, p.submit),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.press': cap({
      doors: ['cli'],
      cli: { args: ['key'], summary: 'press a key: Enter, Escape, Tab, ArrowDown, Backspace…' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...tabParams(p), key: stringParam(p, 'key') }
      },
      run: async (_ctx, p) => pages.press(at(p.tab), p.key),
      cliValue: (page) => fencePage(page),
      text: pageLine,
    }),

    'browser.scroll': cap({
      doors: ['cli'],
      cli: { args: ['to?'], summary: 'scroll the page: down (the default), up, top or bottom' },
      params: (raw) => {
        const p = paramsObject(raw)
        const to = optionalStringParam(p, 'to') ?? 'down'
        if (!SCROLL_TO.includes(to as ScrollTo)) {
          throw new CapabilityError('BAD_REQUEST', `to is one of ${SCROLL_TO.join(', ')}`)
        }
        return { ...tabParams(p), to: to as ScrollTo }
      },
      run: async (_ctx, p) => pages.scroll(at(p.tab), p.to),
      cliValue: (page) => fencePage(page),
      text: (page) => `${pageLine(page)}${page.atEnd ? '\n(at the end of the page)' : ''}`,
    }),

    'browser.screenshot': cap({
      doors: ['cli'],
      cli: { args: [], summary: "a PNG of the page; prints the PNG's path" },
      params: tabParams,
      run: async (_ctx, p) => ({ png: await writeScreenshot(await pages.screenshot(at(p.tab))) }),
      text: ({ png }) => png,
    }),

    'browser.still': cap({
      doors: ['ui'],
      params: (raw) => ({ tab: stringParam(paramsObject(raw), 'tab') }),
      run: async (_ctx, { tab: id }) => (pages.has(id) ? pages.still(id) : null),
    }),
  }
}
