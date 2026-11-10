import { useAtom } from 'jotai'
import { ArrowRightLeftIcon, PinIcon, PinOffIcon } from 'lucide-react'

import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu'
import { saveBeforeClosing } from '@/lib/buffer-registry'
import { dockKeptAtom, keepable } from '@/state/dock-kept'
import { vaultSpacesAtom } from '@/state/shell-tabs'
import { moveTabToSpace } from '@/state/spaces'
import { parseTabKey } from '@/state/tab-descriptor'

/**
 * Where a tab can go besides its strip (docs/features/dock.md), as items of
 * its menu: to another of the vault's spaces, and into the dock's launcher.
 * Nothing when neither applies (one space, and a tab that is not a place to
 * come back to).
 */
export function TabPlaceItems({ tab }: { tab: string }) {
  const [vs, change] = useAtom(vaultSpacesAtom)
  const [kept, toggleKept] = useAtom(dockKeptAtom)
  const others =
    parseTabKey(tab)?.kind === 'new' ? [] : vs.spaces.filter((space) => space.id !== vs.active)
  const canKeep = keepable(tab)
  if (others.length === 0 && !canKeep) return null
  return (
    <>
      {others.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <ArrowRightLeftIcon aria-hidden="true" />
            Move to space
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-44">
            {others.map((space) => (
              <ContextMenuItem
                key={space.id}
                // It leaves this strip, so its editor is saved first, as on a close.
                onSelect={() =>
                  void saveBeforeClosing(() =>
                    change((spaces) => moveTabToSpace(spaces, tab, space.id)),
                  )
                }
              >
                {space.name}
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      {canKeep ? (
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
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
