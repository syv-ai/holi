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
import { RailShortcutHint, SidebarApps } from './sidebar-apps'
import { FrontPageButton } from './front-page-button'
import { railTooltip } from './rail-tooltip'
import { FilesSection } from './files-section'
import { AccountMenu } from './account-menu'
import { BrandMark } from '@/composites/brand-mark'
import { VaultSwitcher } from './vault-switcher'
import { SidebarStack } from './sidebar-stack'
import { APPS, FILES, SETTINGS } from './sidebar-front'
import { SettingsNavBody, SettingsNavHeader } from '@/features/settings/settings-nav'
import { AppsSidebarBody, AppsSidebarHeader } from '@/features/apps/apps-sidebar'
import { PlusIcon, PanelLeftIcon, SearchIcon } from 'lucide-react'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { useGlobalPanelLayout } from '@/state/preferences'

export function AppSidebar({
  activeId,
  collapsed = false,
  navigation = 'foot',
  onOpen,
  onMoved,
  onOpenSearch,
  onNewDocument,
  onAddVault,
  onToggle,
  activeApp,
  onOpenApp,
  onOpenFrontPage,
  front = FILES,
  ownApps = [],
  onLeaveSettings,
}: {
  activeId: string | null

  collapsed?: boolean

  navigation?: 'foot' | 'rail'
  onOpen: (id: string) => void
  onMoved: (moves: Move[]) => void
  onOpenSearch: () => void
  onNewDocument: () => void
  onAddVault: () => void
  onToggle: () => void
  activeApp: string | null
  onOpenApp: (id: string) => void

  onOpenFrontPage: (beside: boolean) => void

  front?: string

  ownApps?: readonly string[]

  onLeaveSettings?: () => void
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
                <RailShortcutHint
                  shortcutId={activeAgentTabId === null ? 'document.new' : undefined}
                >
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
                </RailShortcutHint>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <RailShortcutHint shortcutId="search.open">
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
                </RailShortcutHint>
              </SidebarMenuItem>
            </SidebarMenu>
          </div>
        </SidebarContent>
        <SidebarFooter>
          <SidebarApps
            hintSide="right"
            lead={<FrontPageButton activeId={activeId} onOpen={onOpenFrontPage} hintSide="right" />}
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

  const files = (
    <>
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
    </>
  )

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
        <SidebarStack
          front={front}
          apps={ownApps}
          core={{
            [FILES]: {
              header: <VaultSwitcher onAddVault={onAddVault} />,
              body: (
                <>
                  {agentsMode?.navigation ? (
                    <div className="shrink-0 px-2 pt-3">
                      <agentsMode.navigation />
                    </div>
                  ) : null}
                  <div key={remote} className="flex min-h-0 flex-1 flex-col">
                    {files}
                  </div>
                </>
              ),
            },
            [SETTINGS]: {
              header: <SettingsNavHeader onBack={onLeaveSettings ?? (() => {})} />,
              body: <SettingsNavBody />,
            },
            [APPS]: {
              header: <AppsSidebarHeader onOpen={onOpen} />,
              body: <AppsSidebarBody activeId={activeId} onOpen={onOpen} />,
            },
          }}
        />
      </SidebarContent>
      {navigation === 'foot' ? (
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
      ) : null}
    </Sidebar>
  )
}
