/**
 * Which of the shell's sidebars is in front for the tab in front, and which
 * way the next one slides in (`docs/features/sidebar.md`, One sidebar).
 */
import type { TabDescriptor } from '@/state/tab-descriptor'

/** The files: the vault picker over the file tree and the sessions. */
export const FILES = 'files'
/** The vault apps, for the launcher and any open vault app. */
export const APPS = 'apps'
/** Settings' pages, with Back. */
export const SETTINGS = 'settings'

/** What an app says of the sidebar while it is in front (`SidebarApp.sidebar`). */
interface AppSidebarChoice {
  id: string
  sidebar?: 'own' | 'collapsed'
}

/** The sidebar in front, and whether the shell folds it away. */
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

/** The files stand where the front page does on the rail. */
const railKey = (id: string) => (id === FILES ? 'front-page' : id)

/** Down the rail the next sidebar rises from below; up it, it drops from
 *  above. `order` is the rail as arranged (`arrangeRail`). */
export function slideFrom(from: string, to: string, order: readonly string[]): 'above' | 'below' {
  const a = order.indexOf(railKey(from))
  const b = order.indexOf(railKey(to))
  return a !== -1 && b !== -1 && b < a ? 'above' : 'below'
}
