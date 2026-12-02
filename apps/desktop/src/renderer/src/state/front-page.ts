/**
 * The vault's front page (docs/features/home.md): what it opens on. Two
 * answers, the vault's in `app.yaml` and yours in `app.local.yaml`, yours
 * first (`frontPage`, `SettingLayers`); with neither, or neither that still
 * opens, the vault opens as it did without one, on a New tab.
 *
 * A front page is kept as the key the shell already opens it by
 * (`tab-descriptor.ts`), a vault path for a file, or `DAILY_FRONT_PAGE`,
 * which becomes today's note when it opens. Only something a person would
 * land on qualifies: a file, a vault app, the board, the graph, the apps, a
 * sidebar app (Calendar). A session, Settings or a New tab never does, and
 * a value a teammate committed that names one is passed over.
 */
import { atom } from 'jotai'
import { DAILY_FRONT_PAGE, type SettingLayers } from '@holi/shared'

import {
  enabledPluginsAtom,
  folderClaimsAtom,
  runningPluginsAtom,
  surfacesAtom,
} from './plugins'
import { folderDocumentAt } from './folder-documents'
import { activeVaultSettingsAtom } from './settings'
import { parseTabKey, tabForPath, tabKey } from './tab-descriptor'
import { readyVaultAtom, snapshotAtom, snapshotLoadedAtom } from './vaults'

/** The front page a tab would make, or null for a tab that cannot be one.
 *  A file is kept by its path, whatever surface shows it (a deck). */
/** @public */
export function frontPageFor(key: string): string | null {
  const tab = parseTabKey(key)
  switch (tab?.kind) {
    case 'doc':
    case 'vault-app':
      return key
    case 'surface':
      // A folder document's surface (a deck), by its vault path.
      return tab.id === undefined ? null : tabKey(tabForPath(tab.id))
    case 'board':
    case 'graph':
    case 'apps':
    case 'app':
      return key
    default:
      return null
  }
}

/** Yours, else the vault's, else none: the first answer that still opens. */
/** @public */
export function resolveFrontPage(
  layers: SettingLayers,
  opens: (value: string) => boolean,
): string | null {
  for (const value of [layers.user, layers.vault]) {
    if (value !== null && opens(value)) return value
  }
  return null
}

/** Whether a front page's value opens anything in this vault as it is now:
 *  its file is there, its plugin runs. */
const frontPageOpensAtom = atom((get): ((value: string) => boolean) => {
  const snapshot = get(snapshotAtom)
  const paths = new Set([
    ...snapshot.docs.map((f) => f.path),
    ...snapshot.files.map((f) => f.path),
    ...Object.values(snapshot.claimed).flatMap(({ items, broken }) => [
      ...items.map((item) => item.path),
      ...broken.map((item) => item.path),
    ]),
  ])
  const folderClaims = get(folderClaimsAtom)
  const apps = new Set(
    get(runningPluginsAtom).flatMap((plugin) => (plugin.sidebarApps ?? []).map((app) => app.id)),
  )
  const tasks = get(enabledPluginsAtom).has('tasks')
  const vaultApps = get(surfacesAtom).has('app')
  return (value) => {
    if (value === DAILY_FRONT_PAGE) return true
    const tab = parseTabKey(value)
    switch (tab?.kind) {
      case 'doc': {
        const document = folderDocumentAt(folderClaims, tab.path, (path) => paths.has(path))
        return paths.has(tab.path) || (document !== null && document.ready)
      }
      case 'vault-app': {
        const document = folderDocumentAt(folderClaims, tab.path, (path) => paths.has(path))
        return vaultApps && document?.folder.surface === 'app' && document.ready
      }
      case 'board':
        return tasks
      case 'graph':
        return true
      case 'apps':
        return vaultApps
      case 'app':
        return apps.has(tab.id)
      default:
        return false
    }
  }
})

/** The front page a tab would make in this vault, or null: what Set as front
 *  page offers to keep. */
export const frontPageCandidateAtom = atom((get): ((key: string) => string | null) => {
  const opens = get(frontPageOpensAtom)
  return (key) => {
    const value = frontPageFor(key)
    return value !== null && opens(value) ? value : null
  }
})

/** The open vault's two answers, or null until its settings are read. */
export const frontPageLayersAtom = atom(
  (get): SettingLayers | null => get(activeVaultSettingsAtom)?.frontPage ?? null,
)

/** The front page in force, `null` for the New tab; `undefined` until the
 *  settings and the files it is checked against are read. A front page
 *  named by a plugin's view (Calendar) counts once the settings that turn
 *  the plugin on are read, which is the same read. */
export const frontPageAtom = atom((get): string | null | undefined => {
  const layers = get(frontPageLayersAtom)
  // The files are this vault's only once main has opened it.
  if (layers === null || get(readyVaultAtom) === null || !get(snapshotLoadedAtom)) return undefined
  return resolveFrontPage(layers, get(frontPageOpensAtom))
})
