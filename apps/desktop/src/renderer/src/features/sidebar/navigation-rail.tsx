import { useAtom } from 'jotai'
import { Fragment, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { SearchIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Sidebar, SidebarContent, SidebarFooter, SidebarMenu } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { isMac } from '@/lib/platform'
import { shortcutCaps } from '@/lib/shortcuts'
import { railOrderAtom } from '@/state/navigation-rail'
import { AccountMenu } from './account-menu'
import { FrontPageButton } from './front-page-button'
import { arrangeRail, moveRailKey, saveRail, stepRailKey } from './rail-order'
import { useDestinations, type Destination, type DestinationItemProps } from './sidebar-apps'

/** A rail row in flight, so a drop elsewhere (the tab strip, for Board)
 *  never reads as a move. */
const RAIL_MIME = 'application/x-holi-rail'

/**
 * The navigation rail (`navigationRail`): a narrow column before the sidebar
 * that holds where a person goes rather than what is in the vault.
 *
 * Search leads it in the brand's fill, in a cell as tall as the vault picker's
 * beside it and the view header's (`h-14`), so the rule under the three runs
 * as one line. The destinations follow in this machine's arrangement
 * (`railOrderAtom`): a person drags one to a new place, or moves the focused
 * one with ⌥↑ and ⌥↓. Board's drag still carries it to the tab strip, the
 * same gesture landing somewhere else. The profile sits at the foot.
 */
export function NavigationRail({
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
  onOpenSearch,
  onOpenFrontPage,
}: {
  /** The open tab: a vault path, or the board. */
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
  onOpenSearch: () => void
  /** The front page forward, or beside what is in front (`useFrontPage`). */
  onOpenFrontPage: (beside: boolean) => void
}) {
  const destinations: Destination[] = [
    {
      key: 'front-page',
      label: 'Front page',
      render: (item) => (
        <FrontPageButton activeId={activeId} onOpen={onOpenFrontPage} item={item} />
      ),
    },
    ...useDestinations({ activeId, activeApp, onOpen, onOpenApp }),
  ]
  const byKey = new Map(destinations.map((d) => [d.key, d]))
  const [saved, setSaved] = useAtom(railOrderAtom)
  const order = arrangeRail([...byKey.keys()], saved)
  /** The order while a drag is over the rail, shown before it is saved. */
  const [preview, setPreview] = useState<string[] | null>(null)
  const dragging = useRef<string | null>(null)
  const shown = preview ?? order

  function allowDrop(event: DragEvent) {
    if (dragging.current === null) return false
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    return true
  }

  function commit() {
    if (preview !== null) setSaved(saveRail(preview, saved))
  }

  function itemProps(key: string): DestinationItemProps {
    return {
      draggable: true,
      onDragStart: (event) => {
        // Board's own drag set the tab first; this adds the rail's.
        event.dataTransfer.setData(RAIL_MIME, key)
        event.dataTransfer.effectAllowed = 'move'
        dragging.current = key
      },
      onDragOver: (event) => {
        if (!allowDrop(event) || dragging.current === key) return
        const from = dragging.current!
        setPreview((current) => moveRailKey(current ?? order, from, key))
      },
      onDrop: (event) => {
        if (!allowDrop(event)) return
        commit()
      },
      onDragEnd: () => {
        dragging.current = null
        setPreview(null)
      },
      onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => {
        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
        event.preventDefault()
        setSaved(saveRail(stepRailKey(order, key, event.key === 'ArrowUp' ? -1 : 1), saved))
      },
    }
  }

  return (
    <Sidebar collapsible="none" className="h-full w-full overflow-hidden">
      <SidebarContent className="overflow-hidden">
        <div className="flex h-14 shrink-0 items-center justify-center border-b">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" aria-label="Search" onClick={onOpenSearch}>
                <SearchIcon aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent
              side="right"
              title="Search"
              shortcut={shortcutCaps('search.open', isMac())}
            />
          </Tooltip>
        </div>
        <div className="p-2">
          <SidebarMenu
            aria-label="Navigation, drag or press Alt and an arrow key to reorder"
            onDragOver={allowDrop}
            onDrop={(event) => {
              if (allowDrop(event)) commit()
            }}
          >
            {shown.map((key) => {
              const destination = byKey.get(key)
              return destination === undefined ? null : (
                <Fragment key={key}>{destination.render(itemProps(key))}</Fragment>
              )
            })}
          </SidebarMenu>
        </div>
      </SidebarContent>
      <SidebarFooter>
        <AccountMenu collapsed />
      </SidebarFooter>
    </Sidebar>
  )
}
