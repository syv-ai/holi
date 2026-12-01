import { useAtom } from 'jotai'
import { PinIcon, PinOffIcon } from 'lucide-react'

import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { dockKeptAtom, keepable } from '@/state/dock-kept'

/**
 * Where a tab can go besides its own place (docs/features/dock.md), as items
 * of its menu: into the dock to keep. Nothing when the tab is not a place to
 * come back to.
 */
export function TabPlaceItems({ tab }: { tab: string }) {
  const [kept, toggleKept] = useAtom(dockKeptAtom)
  if (!keepable(tab)) return null
  return (
    <>
      <ContextMenuItem onSelect={() => toggleKept(tab)}>
        {kept.includes(tab) ? (
          <>
            <PinOffIcon aria-hidden="true" />
            Remove from dock
          </>
        ) : (
          <>
            <PinIcon aria-hidden="true" />
            Keep in dock
          </>
        )}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}
