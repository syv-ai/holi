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
import {
  RailShortcutHint,
  useDestinations,
  type Destination,
  type DestinationItemProps,
} from './sidebar-apps'

const RAIL_MIME = 'application/x-holi-rail'

export function NavigationRail({
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
  onOpenSearch,
  onOpenFrontPage,
}: {
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
  onOpenSearch: () => void

  onOpenFrontPage: (beside: boolean) => void
}) {
  const destinations: Destination[] = [
    {
      key: 'front-page',
      label: 'Front page',
      render: (item) => (
        <FrontPageButton
          activeId={activeId}
          onOpen={onOpenFrontPage}
          item={item}
          hintSide="right"
        />
      ),
    },
    ...useDestinations({ activeId, activeApp, onOpen, onOpenApp }),
  ]
  const byKey = new Map(destinations.map((d) => [d.key, d]))
  const [saved, setSaved] = useAtom(railOrderAtom)
  const order = arrangeRail([...byKey.keys()], saved)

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
            <RailShortcutHint shortcutId="search.open">
              <TooltipTrigger asChild>
                <Button size="icon" aria-label="Search" onClick={onOpenSearch}>
                  <SearchIcon aria-hidden="true" />
                </Button>
              </TooltipTrigger>
            </RailShortcutHint>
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
