import { useAtomValue } from 'jotai'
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
import { runningPluginsAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { activeSurfaceIdAtom } from '@/state/surfaces'
import type { Move } from '@/lib/tree-actions'
import { SidebarApps } from './sidebar-apps'
import { FrontPageButton } from './front-page-button'
import { railTooltip } from './rail-tooltip'
import { FilesSection } from './files-section'
import { AccountMenu } from './account-menu'
import { BrandMark } from '@/composites/brand-mark'
import { VaultSwitcher } from './vault-switcher'
import { PlusIcon, PanelLeftIcon, SearchIcon } from 'lucide-react'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useGlobalPanelLayout } from '@/state/preferences'

export function AppSidebar({
  activeId,
  collapsed = false,
  onOpen,
  onMoved,
  onOpenSearch,
  onNewDocument,
  onAddVault,
  onToggle,
  activeApp,
  onOpenApp,
  onOpenFrontPage,
}: {
  /** The open tab: a vault path, or the board. */
  activeId: string | null
  /** Rail mode: the list is closed but the shell keeps its spine. */
  collapsed?: boolean
  onOpen: (id: string) => void
  onMoved: (moves: Move[]) => void
  onOpenSearch: () => void
  onNewDocument: () => void
  onAddVault: () => void
  onToggle: () => void
  activeApp: string | null
  onOpenApp: (id: string) => void
  /** The front page forward, or beside what is in front (`useFrontPage`). */
  onOpenFrontPage: (beside: boolean) => void
}) {
  const remote = useAtomValue(activeRemoteAtom)
  const activeAgentTabId = useAtomValue(activeSurfaceIdAtom('agent'))
  const { isMobile } = useSidebar()
  const running = useAtomValue(runningPluginsAtom)
  const agentsMode = running.find((plugin) => plugin.agentsMode)?.agentsMode
  const layout = useGlobalPanelLayout('sidebar-files-sessions')

  if (collapsed) {
    return (
      <Sidebar collapsible="none" className="h-full w-full overflow-hidden">
        <SidebarContent className="overflow-hidden">
          <div className="px-1 pt-2">
            <SidebarMenu className="mt-2">
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={railTooltip(
                    'New document',
                    undefined,
                    activeAgentTabId !== null ? undefined : 'document.new',
                  )}
                  onClick={onNewDocument}
                  aria-label="New document"
                  variant="fill"
                  size="rail"
                >
                  <PlusIcon aria-hidden="true" />
                  <span>New document</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={railTooltip('Search', undefined, 'search.open')}
                  onClick={onOpenSearch}
                  aria-label="Search"
                  variant="fill"
                  size="rail"
                >
                  <SearchIcon aria-hidden="true" />
                  <span>Search</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </div>
        </SidebarContent>
        <SidebarFooter>
          <SidebarApps
            lead={<FrontPageButton activeId={activeId} onOpen={onOpenFrontPage} />}
            activeId={activeId}
            activeApp={activeApp}
            onOpen={onOpen}
            onOpenApp={onOpenApp}
          />
          <AccountMenu collapsed />
        </SidebarFooter>
      </Sidebar>
    )
  }

  return (
    <Sidebar collapsible="none" className="h-full w-full">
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
      <SidebarContent className="min-h-0">
        {/* 4px around the 48px vault row: 56px, the document header's
            height, so the two centre on one line. */}
        <div className="flex shrink-0 flex-col gap-3 px-2 py-1">
          <VaultSwitcher onAddVault={onAddVault} />
          {agentsMode?.navigation ? <agentsMode.navigation /> : null}
        </div>
        <div key={remote} className="flex min-h-0 flex-1 flex-col">
          {agentsMode?.sidebar ? (
            <>
              <ResizablePanelGroup
                orientation="vertical"
                id="sidebar-files-sessions"
                defaultLayout={layout.defaultLayout ?? { files: 75, sessions: 25 }}
                onLayoutChanged={layout.onLayoutChanged}
                className="min-h-0 flex-1"
              >
                <ResizablePanel id="files" minSize={160} className="min-h-0">
                  <div className="flex h-full min-h-0 flex-col overflow-hidden">
                    <FilesSection
                      activeId={activeId}
                      onOpen={onOpen}
                      onMoved={onMoved}
                      onOpenSearch={onOpenSearch}
                    />
                  </div>
                </ResizablePanel>
                <ResizableHandle variant="grip" />
                <ResizablePanel id="sessions" minSize={96} className="min-h-0">
                  <div className="flex h-full min-h-0 flex-col overflow-hidden">
                    <agentsMode.sidebar />
                  </div>
                </ResizablePanel>
              </ResizablePanelGroup>
              {running.map(({ info, sidebarSection: Section }) =>
                Section === undefined ? null : <Section key={info.id} />,
              )}
            </>
          ) : (
            <FilesSection
              activeId={activeId}
              onOpen={onOpen}
              onMoved={onMoved}
              onOpenSearch={onOpenSearch}
            />
          )}
        </div>
      </SidebarContent>
      <SidebarFooter>
        <SidebarApps
          lead={<FrontPageButton activeId={activeId} onOpen={onOpenFrontPage} />}
          activeId={activeId}
          activeApp={activeApp}
          onOpen={onOpen}
          onOpenApp={onOpenApp}
        />
        <AccountMenu />
      </SidebarFooter>
    </Sidebar>
  )
}
