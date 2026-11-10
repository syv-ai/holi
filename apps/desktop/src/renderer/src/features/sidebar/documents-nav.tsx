import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { hotkeyLabels } from '@/lib/hotkey'
import { isMac } from '@/lib/platform'
import { SearchIcon } from 'lucide-react'

/** Search, at the top of the Documents tab. The places that are not files
 *  (Board, Apps, Mail…) are in the dock's launcher (docs/features/dock.md). */
export function DocumentsNav({ onOpenSearch }: { onOpenSearch: () => void }) {
  return (
    <div className="px-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={onOpenSearch} variant="fill">
            <SearchIcon aria-hidden="true" />
            <span>Search</span>
            <KbdGroup className="ms-auto">
              {hotkeyLabels('⌘K', isMac()).map((label) => (
                <Kbd key={label}>{label}</Kbd>
              ))}
            </KbdGroup>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  )
}
