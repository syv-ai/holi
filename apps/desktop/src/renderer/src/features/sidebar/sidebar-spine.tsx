import { useAtom, useAtomValue } from 'jotai'
import { BotIcon, FolderTreeIcon, PlusIcon, SearchIcon } from 'lucide-react'

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { appModeAtom, hasAgentsSideAtom, type AppMode } from '@/state/app-mode'

import { AccountMenu } from './account-menu'

/**
 * The spine (docs/features/sidebar.md): the slim strip on the window's left
 * edge that is always there. It holds the sidebar's sections, Search, New
 * document and the account; the section in front is the panel that bulges
 * out of it (`AppSidebar`), and pressing that section again folds the panel
 * away.
 */
export function SidebarSpine({
  panel,
  onTogglePanel,
  onShowSection,
  onOpenSearch,
  onNewDocument,
}: {
  /** What the panel holds: the section's list, Settings' nav while Settings
   *  is in front, or nothing while it is folded. A section is marked only
   *  while its own list is out. */
  panel: 'section' | 'settings' | 'folded'
  onTogglePanel: () => void
  /** The panel out, holding the section's list. */
  onShowSection: () => void
  onOpenSearch: () => void
  onNewDocument: () => void
}) {
  const [section, setSection] = useAtom(appModeAtom)
  const hasAgents = useAtomValue(hasAgentsSideAtom)

  /** A section's button brings its list out; the one already out folds. */
  function pick(next: AppMode) {
    if (panel === 'section' && next === section) return onTogglePanel()
    setSection(next)
    onShowSection()
  }

  // The spine is always narrow, so its tooltips show whatever the panel does.
  const rows = [
    {
      label: 'Vault',
      icon: FolderTreeIcon,
      current: panel === 'section' && section === 'documents',
      onClick: () => pick('documents'),
    },
    ...(hasAgents
      ? [
          {
            label: 'Agents',
            icon: BotIcon,
            current: panel === 'section' && section === 'agents',
            onClick: () => pick('agents'),
          },
        ]
      : []),
    { label: 'Search', icon: SearchIcon, onClick: onOpenSearch },
    { label: 'New document', icon: PlusIcon, onClick: onNewDocument },
  ]

  return (
    <Sidebar collapsible="none" className="relative h-full w-12 shrink-0 overflow-hidden">
      <SidebarContent className="overflow-hidden">
        <div className="px-2 pt-3">
          <SidebarMenu>
            {rows.map(({ label, icon: Icon, current, onClick }) => (
              <SidebarMenuItem key={label}>
                <SidebarMenuButton
                  tooltip={{ children: label, hidden: false }}
                  onClick={onClick}
                  aria-label={label}
                  aria-pressed={current}
                  isActive={current}
                  variant="fill"
                  size="rail"
                >
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </div>
      </SidebarContent>

      <SidebarFooter>
        <AccountMenu />
      </SidebarFooter>
      <span aria-hidden="true" data-spine="rim" />
    </Sidebar>
  )
}
