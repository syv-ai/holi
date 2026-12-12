import type { TabDescriptor } from '@/state/tab-descriptor'

export const FILES = 'files'

export const APPS = 'apps'

export const SETTINGS = 'settings'

interface AppSidebarChoice {
  id: string
  sidebar?: 'own' | 'collapsed'
}

export function sidebarFront(
  tab: TabDescriptor | null,
  apps: readonly AppSidebarChoice[],
): { id: string; collapse: boolean } {
  if (tab?.kind === 'settings') return { id: SETTINGS, collapse: false }
  if (tab?.kind === 'apps' || tab?.kind === 'vault-app') return { id: APPS, collapse: false }
  if (tab?.kind === 'app') {
    const choice = apps.find((app) => app.id === tab.id)?.sidebar
    if (choice === 'own') return { id: tab.id, collapse: false }
    if (choice === 'collapsed') return { id: FILES, collapse: true }
  }
  return { id: FILES, collapse: false }
}

const railKey = (id: string) => (id === FILES ? 'front-page' : id)

export function slideFrom(from: string, to: string, order: readonly string[]): 'above' | 'below' {
  const a = order.indexOf(railKey(from))
  const b = order.indexOf(railKey(to))
  return a !== -1 && b !== -1 && b < a ? 'above' : 'below'
}
