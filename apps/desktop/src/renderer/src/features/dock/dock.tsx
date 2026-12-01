import type { ComponentProps } from 'react'
import { useAtomValue } from 'jotai'
import { SearchIcon } from 'lucide-react'

import { IconButton } from '@/composites/icon-button'
import { AccountMenu } from '@/features/sidebar/account-menu'
import { StatusTray } from '@/features/status-bar/status-bar'
import { runningPluginsAtom } from '@/state/plugins'

import { DockApps } from './dock-apps'

/**
 * The dock (docs/features/dock.md): the one band at the window's foot, under
 * every view, split and the bottom panel, after a desktop's dock. From its
 * start: the account and Search; every app, open or not, the one in front
 * with its open items beside it; the agents' chat heads (the Agents mode's
 * `dockAgents`); and the status tray (what plugins say, the branch and its sync,
 * the Terminal and Output toggles).
 */
export function Dock({
  compact,
  onOpenSearch,
  ...apps
}: ComponentProps<typeof DockApps> & {
  /** The narrow window's dock: the tray holds only what plugins add. */
  compact: boolean
  onOpenSearch: () => void
}) {
  const DockAgents = useAtomValue(runningPluginsAtom).find((plugin) => plugin.agentsMode)
    ?.agentsMode?.dockAgents
  return (
    <footer
      data-slot="app-chrome"
      aria-label="Dock"
      className="@container/status flex h-12 shrink-0 items-center gap-2 border-t px-2"
    >
      <div className="flex shrink-0 items-center gap-1">
        <AccountMenu />
        <IconButton
          label="Search"
          shortcut={['mod', 'K']}
          tooltipSide="top"
          size="icon-lg"
          onClick={onOpenSearch}
        >
          <SearchIcon aria-hidden="true" />
        </IconButton>
      </div>
      <DockApps {...apps} />
      {DockAgents === undefined ? null : <DockAgents />}
      <div
        role="group"
        aria-label="Status"
        className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs"
      >
        <StatusTray compact={compact} />
      </div>
    </footer>
  )
}
