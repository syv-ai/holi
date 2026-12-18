import { useAtomValue } from 'jotai'
import { HouseIcon } from 'lucide-react'
import { DAILY_FRONT_PAGE } from '@holi/shared'

import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { useTabLook } from '@/features/shell/tab-look'
import { frontPageAtom } from '@/state/front-page'
import { railTooltip } from './rail-tooltip'
import { RailShortcutHint } from './sidebar-apps'
import type { DestinationItemProps } from './sidebar-apps'

export function FrontPageButton({
  activeId,
  onOpen,
  item,
  hintSide = 'top',
}: {
  hintSide?: 'right' | 'top'
  activeId: string | null
  onOpen: (beside: boolean) => void

  item?: DestinationItemProps
}) {
  const frontPage = useAtomValue(frontPageAtom) ?? null
  const look = useTabLook()
  const what =
    frontPage === null
      ? 'A New tab'
      : frontPage === DAILY_FRONT_PAGE
        ? 'Today’s note'
        : look(frontPage).title
  const active = frontPage !== null && activeId === frontPage
  return (
    <SidebarMenuItem {...item}>
      <RailShortcutHint shortcutId="frontPage.open" side={hintSide}>
        <SidebarMenuButton
          tooltip={railTooltip('Front page', what, 'frontPage.open')}
          isActive={active}
          aria-current={active ? 'page' : undefined}
          aria-label={`Front page, ${what}`}
          onClick={(event) => onOpen(event.metaKey || event.ctrlKey)}
          variant="fill"
          size="rail"
        >
          <HouseIcon aria-hidden="true" />
          <span>Front page</span>
        </SidebarMenuButton>
      </RailShortcutHint>
    </SidebarMenuItem>
  )
}
