import { StatusTray } from '@/features/status-bar/status-bar'

import { Launcher } from './launcher'
import { SpaceSwitcher } from './space-switcher'

/**
 * The dock (docs/features/dock.md): the one band at the window's foot, under
 * every view, split and the bottom panel, after a desktop's panel. Left, the
 * launcher: the places that are not files, and what the person keeps there.
 * In the middle, the vault's spaces, each with its agents inside it. Right,
 * the status tray: what plugins say, the branch and its sync, and the
 * Terminal and Output toggles.
 */
export function Dock({
  activeId,
  activeApp,
  compact,
  onOpen,
  onOpenApp,
}: {
  /** The view in front, which the launcher marks. */
  activeId: string | null
  /** The app in front (Mail, Calendar), or null. */
  activeApp: string | null
  /** The narrow window's dock: the tray holds only what plugins add. */
  compact: boolean
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}) {
  return (
    <footer
      data-slot="app-chrome"
      aria-label="Dock"
      className="@container/status flex h-12 shrink-0 items-center gap-2 border-t px-2"
    >
      <Launcher activeId={activeId} activeApp={activeApp} onOpen={onOpen} onOpenApp={onOpenApp} />
      <SpaceSwitcher />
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
