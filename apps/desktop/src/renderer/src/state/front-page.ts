import { atom } from 'jotai'
import { DAILY_FRONT_PAGE, type SettingLayers } from '@holi/shared'

import { enabledPluginsAtom, folderClaimsAtom, runningPluginsAtom, surfacesAtom } from './plugins'
import { folderDocumentAt } from './folder-documents'
import { activeVaultSettingsAtom } from './settings'
import { parseTabKey, tabForPath, tabKey } from './tab-descriptor'
import { readyVaultAtom, snapshotAtom, snapshotLoadedAtom } from './vaults'

/** @public */
export function frontPageFor(key: string): string | null {
  const tab = parseTabKey(key)
  switch (tab?.kind) {
    case 'doc':
    case 'vault-app':
      return key
    case 'surface':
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

export const frontPageCandidateAtom = atom((get): ((key: string) => string | null) => {
  const opens = get(frontPageOpensAtom)
  return (key) => {
    const value = frontPageFor(key)
    return value !== null && opens(value) ? value : null
  }
})

export const frontPageLayersAtom = atom(
  (get): SettingLayers | null => get(activeVaultSettingsAtom)?.frontPage ?? null,
)

export const frontPageAtom = atom((get): string | null | undefined => {
  const layers = get(frontPageLayersAtom)
  if (layers === null || get(readyVaultAtom) === null || !get(snapshotLoadedAtom)) return undefined
  return resolveFrontPage(layers, get(frontPageOpensAtom))
})
