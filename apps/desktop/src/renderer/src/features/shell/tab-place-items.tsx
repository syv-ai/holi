import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowRightLeftIcon, PinIcon, PinOffIcon } from 'lucide-react'

import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu'
import { dockKeptAtom, keepable } from '@/state/dock-kept'
import { moveTabToSpaceAtom, vaultSpacesAtom } from '@/state/shell-tabs'
import { moveTabToSpace } from '@/state/spaces'

/**
 * Where a tab can go besides its own place (docs/features/dock.md), as items
 * of its menu: to another of the vault's spaces, and into the dock to keep.
 * Nothing when neither applies (one space, and a tab that is not a place to
 * come back to).
 */
export function TabPlaceItems({ tab }: { tab: string }) {
  const vs = useAtomValue(vaultSpacesAtom)
  const moveTo = useSetAtom(moveTabToSpaceAtom)
  const [kept, toggleKept] = useAtom(dockKeptAtom)
  const others = vs.spaces.filter((space) => moveTabToSpace(vs, tab, space.id) !== vs)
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
              <ContextMenuItem key={space.id} onSelect={() => moveTo(tab, space.id)}>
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
