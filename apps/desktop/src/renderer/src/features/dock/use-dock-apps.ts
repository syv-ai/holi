import { useMemo } from 'react'
import { atom, useAtomValue } from 'jotai'

import { useLauncherApps } from '@/hooks/use-launcher-apps'
import { AGENTS_APP, dockApps, FILES_APP } from '@/state/app-groups'
import { dockKeptAtom } from '@/state/dock-kept'
import { runningPluginsAtom, surfacesAtom } from '@/state/plugins'
import type { ShellWorkspace } from '@/state/shell-workspace'
import { APPS_KEY, BOARD_KEY, parseTabKey, tabKey } from '@/state/tab-descriptor'
import { snapshotAtom } from '@/state/vaults'

/**
 * The dock's apps for a workspace (docs/features/dock.md), in the order the
 * dock shows them, which is the order ⌘1–9 count them in: Files, Agents
 * where a plugin gives an Agents mode, Board, Apps where they are on, what plugins
 * add, what a person keeps, then every other open app (`dockApps`).
 */
export function useDockApps(): (ws: ShellWorkspace) => ReturnType<typeof dockApps> {
  const hasAgents = useAtomValue(runningPluginsAtom).some(
    (plugin) => plugin.agentsMode !== undefined,
  )
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const launcherApps = useLauncherApps()
  /** A plugin's app is hidden while its `visible` says no (no account, say). */
  const listed = useAtomValue(
    useMemo(
      () =>
        atom((get) =>
          launcherApps
            .filter((app) => app.visible === undefined || get(app.visible))
            .map((app) => tabKey({ kind: 'app', id: app.id })),
        ),
      [launcherApps],
    ),
  )
  const kept = useAtomValue(dockKeptAtom)
  const snapshot = useAtomValue(snapshotAtom)
  /** What a person keeps whose file is here. One whose file is gone is
   *  hidden, not removed, so a file that comes back is in the dock again; a
   *  rename in Holi moves the kept key with it (`retargetTabsAtom`). */
  const keptHere = useMemo(() => {
    const files = new Set([...snapshot.docs, ...snapshot.files].map((file) => file.path))
    const dirs = new Set(snapshot.dirs)
    return kept.filter((key) => {
      const tab = parseTabKey(key)
      if (tab?.kind === 'doc') return files.has(tab.path)
      if (tab?.kind === 'vault-app') return dirs.has(tab.path)
      return true
    })
  }, [kept, snapshot])
  const fixed = [
    FILES_APP,
    ...(hasAgents ? [AGENTS_APP] : []),
    BOARD_KEY,
    ...(appsOn ? [APPS_KEY] : []),
    ...listed,
  ]
  return (ws) => dockApps(ws, fixed, keptHere)
}
