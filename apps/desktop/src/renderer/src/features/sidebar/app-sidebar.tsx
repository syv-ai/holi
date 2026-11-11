import { useAtom, useAtomValue } from 'jotai'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { cn } from '@/lib/cn'
import { runningPluginsAtom } from '@/state/plugins'
import { appModeAtom, type AppMode } from '@/state/app-mode'
import { activeRemoteAtom } from '@/state/vaults'
import type { Move } from '@/lib/tree-actions'
import { FilesSection } from './files-section'
import { AccountMenu } from './account-menu'
import { BrandMark } from '@/composites/brand-mark'
import { VaultSwitcher } from './vault-switcher'
import { BotIcon, FolderTreeIcon, PanelLeftIcon, PlusIcon, SearchIcon } from 'lucide-react'

/**
 * The spine (docs/features/sidebar.md): the slim strip on the window's left
 * edge that is always there. It holds the sidebar's sections, Search, New
 * document and the account; the section in front is the panel that bulges
 * out of it (`AppSidebar`), and pressing that section again folds the panel
 * away.
 */
export function SidebarSpine({
  panelOpen,
  onTogglePanel,
  onShowPanel,
  onOpenSearch,
  onNewDocument,
}: {
  /** Whether the panel is out, which is when a section is marked. */
  panelOpen: boolean
  onTogglePanel: () => void
  onShowPanel: () => void
  onOpenSearch: () => void
  onNewDocument: () => void
}) {
  const [section, setSection] = useAtom(appModeAtom)
  const hasAgents = useAtomValue(runningPluginsAtom).some(
    (plugin) => plugin.agentsMode?.sidebar !== undefined,
  )

  /** A section's button brings its panel out; the one already out folds. */
  function pick(next: AppMode) {
    if (next === section) return onTogglePanel()
    setSection(next)
    onShowPanel()
  }

  // The spine is always narrow, so its tooltips show whatever the panel does.
  const rows = [
    {
      label: 'Vault',
      icon: FolderTreeIcon,
      current: panelOpen && section === 'documents',
      onClick: () => pick('documents'),
    },
    ...(hasAgents
      ? [
          {
            label: 'Agents',
            icon: BotIcon,
            current: panelOpen && section === 'agents',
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

/** The panel that bulges out of the spine: the vault, then the section's
 *  own list (the files, or the agent plugin's sidebar). */
export function AppSidebar({
  activeId,
  onOpen,
  onMoved,
  onAddVault,
  onToggle,
}: {
  /** The open tab: a vault path, or the board. */
  activeId: string | null
  onOpen: (id: string) => void
  onMoved: (moves: Move[]) => void
  onAddVault: () => void
  /** The phone sheet's own close. */
  onToggle: () => void
}) {
  const section = useAtomValue(appModeAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const { isMobile } = useSidebar()
  const running = useAtomValue(runningPluginsAtom)
  const AgentsSidebar = running.find((plugin) => plugin.agentsMode)?.agentsMode?.sidebar
  /** A switch of section or vault cross-fades the body. Off until the first
   *  one, so the sidebar's first paint is never held back by a fade. */
  const shown = `${section}:${remote}`
  const [seen, setSeen] = useState(shown)
  const [switched, setSwitched] = useState(false)
  if (seen !== shown) {
    setSeen(shown)
    setSwitched(true)
  }

  return (
    <Sidebar collapsible="none" className="h-full w-full">
      {/* On desktop the title band carries these; the phone sheet has no band. */}
      {isMobile ? (
        <SidebarHeader>
          <div className="flex items-center gap-2 px-1 pt-1">
            <BrandMark variant="monogram" className="h-5" />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">
              Holi
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Close sidebar" onClick={onToggle}>
              <PanelLeftIcon aria-hidden="true" />
            </Button>
          </div>
        </SidebarHeader>
      ) : null}

      <SidebarContent className="overflow-hidden">
        <div className="px-2 pt-3">
          <VaultSwitcher onAddVault={onAddVault} />
        </div>

        <div
          key={shown}
          className={cn('flex min-h-0 flex-1 flex-col', switched && 'motion-in-fade')}
        >
          {section === 'documents' ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <FilesSection activeId={activeId} onOpen={onOpen} onMoved={onMoved} />
              {/* What plugins say under the tree: a community plugin this
                  vault uses that this machine cannot run yet. */}
              {running.map(({ info, sidebarSection: Section }) =>
                Section === undefined ? null : <Section key={info.id} />,
              )}
            </div>
          ) : null}

          {section === 'agents' ? (
            // The agent plugin's own sidebar: Inbox, Automations, Holis, sessions.
            AgentsSidebar ? (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                <AgentsSidebar />
              </div>
            ) : null
          ) : null}
        </div>
      </SidebarContent>
    </Sidebar>
  )
}
