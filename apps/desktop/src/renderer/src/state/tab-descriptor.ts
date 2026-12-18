export type TabDescriptor =
  | { kind: 'doc'; path: string }
  | { kind: 'vault-app'; path: string }
  | { kind: 'board' }
  | { kind: 'graph' }
  | { kind: 'apps' }
  | { kind: 'surface'; surface: string; id?: string }
  | { kind: 'new'; n: number }
  | { kind: 'agents-home' }
  | { kind: 'session'; owner: string; id: string }
  | { kind: 'app'; id: string }
  | { kind: 'settings' }
  | { kind: 'catch-up' }

const SCHEME = 'holi:'
const APP_SUFFIX = '.app'

function view(...parts: (string | number)[]): string {
  return SCHEME + parts.join(':')
}

function ambiguous(path: string): boolean {
  return path.startsWith(SCHEME) || path.endsWith(APP_SUFFIX)
}

export function tabKey(tab: TabDescriptor): string {
  switch (tab.kind) {
    case 'doc':
      return ambiguous(tab.path) ? view('doc', tab.path) : tab.path
    case 'vault-app':
      return tab.path
    case 'board':
      return view('board')
    case 'graph':
      return view('graph')
    case 'apps':
      return view('apps')
    case 'surface':
      return tab.id === undefined
        ? view('surface', tab.surface)
        : view('surface', tab.surface, tab.id)
    case 'new':
      return view('new', tab.n)
    case 'agents-home':
      return view('agents')
    case 'session':
      return view('session', tab.owner, tab.id)
    case 'app':
      return view('app', tab.id)
    case 'settings':
      return view('settings')
    case 'catch-up':
      return view('catch-up')
  }
}

export function parseTabKey(key: string): TabDescriptor | null {
  if (key === '') return null
  if (!key.startsWith(SCHEME)) {
    return key.endsWith(APP_SUFFIX) ? { kind: 'vault-app', path: key } : { kind: 'doc', path: key }
  }
  const rest = key.slice(SCHEME.length)
  const colon = rest.indexOf(':')
  const kind = colon === -1 ? rest : rest.slice(0, colon)
  const tail = colon === -1 ? null : rest.slice(colon + 1)
  switch (kind) {
    case 'board':
      return tail === null ? { kind: 'board' } : null
    case 'graph':
      return tail === null ? { kind: 'graph' } : null
    case 'apps':
      return tail === null ? { kind: 'apps' } : null
    case 'surface': {
      if (!tail) return null
      const at = tail.indexOf(':')
      if (at === 0) return null
      return at === -1
        ? { kind: 'surface', surface: tail }
        : { kind: 'surface', surface: tail.slice(0, at), id: tail.slice(at + 1) }
    }
    case 'agents':
      return tail === null ? { kind: 'agents-home' } : null
    case 'settings':
      return tail === null ? { kind: 'settings' } : null
    case 'catch-up':
      return tail === null ? { kind: 'catch-up' } : null
    case 'doc':
      return tail ? { kind: 'doc', path: tail } : null
    case 'new': {
      const n = Number(tail)
      return tail && /^\d+$/.test(tail) ? { kind: 'new', n } : null
    }
    case 'app':
      return tail ? { kind: 'app', id: tail } : null
    case 'session': {
      if (tail === null) return null
      const at = tail.indexOf(':')
      if (at <= 0 || at === tail.length - 1) return null
      return {
        kind: 'session',
        owner: tail.slice(0, at),
        id: tail.slice(at + 1),
      }
    }
    default:
      return null
  }
}

export function isAgentTab(tab: TabDescriptor | null): boolean {
  return (
    tab?.kind === 'agents-home' ||
    tab?.kind === 'session' ||
    (tab?.kind === 'surface' && tab.surface === 'agent')
  )
}

export function tabForPath(path: string): TabDescriptor {
  return path.endsWith(APP_SUFFIX) ? { kind: 'vault-app', path } : { kind: 'doc', path }
}

export function tabPath(key: string | null): string | null {
  if (key === null) return null
  const tab = parseTabKey(key)
  return tab?.kind === 'doc' || tab?.kind === 'vault-app' ? tab.path : null
}

export function tabContextFile(key: string): { path: string; folder: boolean } | null {
  const tab = parseTabKey(key)
  if (tab?.kind === 'doc') return { path: tab.path, folder: false }
  if (tab?.kind === 'vault-app') return { path: tab.path, folder: true }
  return null
}

export const BOARD_KEY = tabKey({ kind: 'board' })
export const APPS_KEY = tabKey({ kind: 'apps' })
export const GRAPH_KEY = tabKey({ kind: 'graph' })
export const SETTINGS_KEY = tabKey({ kind: 'settings' })
export const AGENTS_HOME_KEY = tabKey({ kind: 'agents-home' })
export const CATCH_UP_KEY = tabKey({ kind: 'catch-up' })

export function sessionKey(selection: { owner: string; id: string }): string {
  return tabKey({ kind: 'session', owner: selection.owner, id: selection.id })
}

export function isDestinationKey(key: string): boolean {
  const tab = parseTabKey(key)
  return tab?.kind === 'board' || tab?.kind === 'apps' || tab?.kind === 'app'
}
