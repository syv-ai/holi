import type { WebContents } from 'electron'

type DocumentLifetime = {
  ready: boolean
  generation: object | null
  listeners: Set<(retireDocument: boolean) => void>
}

const lifetimes = new WeakMap<Pick<WebContents, 'on'>, DocumentLifetime>()

function documentLifetime(contents: Pick<WebContents, 'on'>): DocumentLifetime {
  const existing = lifetimes.get(contents)
  if (existing) return existing
  const lifetime: DocumentLifetime = { ready: false, generation: {}, listeners: new Set() }
  lifetimes.set(contents, lifetime)
  const retire = (retireDocument: boolean) => {
    lifetime.generation = null
    for (const listener of lifetime.listeners) listener(retireDocument)
  }
  const discard = () => {
    lifetime.ready = false
    retire(true)
  }
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) retire(false)
  })
  contents.on('did-navigate', () => {
    discard()
    lifetime.generation = {}
    lifetime.ready = true
  })
  contents.on('did-fail-provisional-load', (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame) discard()
  })
  contents.on('render-process-gone', discard)
  contents.on('destroyed', discard)
  return lifetime
}

export function captureRendererDocument(contents: Pick<WebContents, 'on'>): () => boolean {
  const lifetime = documentLifetime(contents)
  const generation = lifetime.generation
  return () => generation !== null && lifetime.generation === generation
}

export function trackMdxDocument(
  contents: Pick<WebContents, 'on'>,
  retire: (retireDocument: boolean) => void,
): () => boolean {
  const lifetime = documentLifetime(contents)
  retire(true)
  lifetime.listeners.add(retire)
  return () => lifetime.ready
}
