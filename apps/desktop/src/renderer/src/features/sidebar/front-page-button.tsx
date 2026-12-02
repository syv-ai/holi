import { useAtomValue } from 'jotai'
import { HouseIcon } from 'lucide-react'
import { DAILY_FRONT_PAGE } from '@holi/shared'

import { SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { useTabLook } from '@/features/shell/tab-look'
import { frontPageAtom } from '@/state/front-page'
import { railTooltip } from './rail-tooltip'

/**
 * The footer's first button: the vault's front page (docs/features/home.md)
 * forward where it is open, else in the pane in front; ⌘-click opens it
 * beside. Its tooltip says what the front page is.
 */
export function FrontPageButton({
  activeId,
  onOpen,
}: {
  activeId: string | null
  onOpen: (beside: boolean) => void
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
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip={railTooltip('Front page', what)}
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
    </SidebarMenuItem>
  )
}
