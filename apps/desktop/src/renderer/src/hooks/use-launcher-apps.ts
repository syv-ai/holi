import { useAtomValue } from 'jotai'
import { useMemo } from 'react'

import type { SidebarApp } from '@/state/plugin-types'
import { runningPluginsAtom } from '@/state/plugins'

/** Every running plugin's apps (Mail, Calendar), in their order: what the
 *  dock's launcher lists after Board and Apps. A plugin still names them
 *  `sidebarApps`, after where they were first drawn. */
export function useLauncherApps(): readonly SidebarApp[] {
  const plugins = useAtomValue(runningPluginsAtom)
  return useMemo(
    () => plugins.flatMap((plugin) => plugin.sidebarApps ?? []).sort((a, b) => a.order - b.order),
    [plugins],
  )
}
