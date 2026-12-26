import { useAtomValue } from 'jotai'
import { isScheduleFilePath } from '@holi/shared'
import { AppWindowIcon, AstroidIcon, FileTextIcon, SearchIcon } from 'lucide-react'

import { IconStackEmpty } from '@/components/ui/icon-stack-empty'
import { SettingsView } from '@/features/settings/settings-view'
import { runningPluginsAtom, surfacesAtom } from '@/state/plugins'
import { parseTabKey } from '@/state/tab-descriptor'
import { snapshotAtom } from '@/state/vaults'

import { CatchUpView } from '@/features/catch-up/catch-up-view'
import { AppsView } from '@/features/apps/apps-view'
import { VaultAppTab } from '@/features/apps/vault-app-tab'
import { DocumentView } from '@/features/documents/document-view'
import { FileView } from '@/features/files/file-view'
import { GraphView } from '@/features/graph/graph-view'
import { PlanningView } from '@/features/planning/planning-view'
import { NewTabView } from './new-tab-view'
import { useSidebarApps } from '@/features/sidebar/sidebar-apps'

export function TabView({
  tab,
  visible = true,
  focused = visible,
  settingsNavInSidebar,
  onOpen,
  onOpenBeside,
  reading = null,
  onMoved,
  onNewDocument,
  onOpenSearch,
}: {
  tab: string | null
  visible?: boolean
  focused?: boolean
  settingsNavInSidebar: boolean
  onOpen: (key: string) => void
  onOpenBeside: (key: string) => void
  reading?: string | null
  onMoved: (from: string, to: string) => void
  onNewDocument: () => void
  onOpenSearch: () => void
}) {
  const running = useAtomValue(runningPluginsAtom)
  const surfaces = useAtomValue(surfacesAtom)
  const vaultFiles = useAtomValue(snapshotAtom).files
  const apps = useSidebarApps()
  const AgentsMain = running.find((plugin) => plugin.agentsMode)?.agentsMode?.main
  const descriptor = tab === null ? null : parseTabKey(tab)

  switch (descriptor?.kind) {
    case undefined:
    case 'new':
      return (
        <NewTabView
          key={tab ?? 'none'}
          visible={visible}
          onOpen={onOpen}
          onNewDocument={onNewDocument}
        />
      )
    case 'board':
      return <PlanningView onOpenTask={onOpen} visible={visible} focused={focused} />
    case 'graph':
      return <GraphView onOpen={onOpenBeside} reading={reading} displayed={visible} />
    case 'apps':
      return <AppsView visible={visible} onOpen={onOpen} />
    case 'surface': {
      const Surface = surfaces.get(descriptor.surface)?.render
      if (Surface !== undefined) {
        return <Surface key={tab} id={descriptor.id ?? ''} visible={visible} />
      }
      return (
        <IconStackEmpty
          icon={AppWindowIcon}
          title="This view is not running"
          description="Turn its plugin on to open it here."
          action={{ label: 'Search', icon: SearchIcon, onClick: onOpenSearch }}
        />
      )
    }
    case 'settings':
      return <SettingsView navHidden={!settingsNavInSidebar} visible={visible} />
    case 'catch-up':
      return <CatchUpView visible={visible} focused={focused} />
    case 'app': {
      const AppView = apps.find((app) => app.id === descriptor.id)?.render
      if (AppView === undefined) {
        return (
          <IconStackEmpty
            icon={AppWindowIcon}
            title="This app is not running"
            description="Turn its plugin on, or connect the account it needs, to open it here."
            action={{
              label: 'Search',
              icon: SearchIcon,
              onClick: onOpenSearch,
            }}
          />
        )
      }
      return (
        <div key={tab} className="motion-in-rise flex min-h-0 flex-1 flex-col">
          <AppView visible={visible} focused={focused} />
        </div>
      )
    }
    case 'agents-home':
    case 'session':
      if (AgentsMain === undefined) {
        return (
          <IconStackEmpty
            icon={AstroidIcon}
            title="Agents are not running"
            description="The agent plugin is off in this vault."
            action={{
              label: 'Search',
              icon: SearchIcon,
              onClick: onOpenSearch,
            }}
          />
        )
      }
      return (
        <AgentsMain
          key={tab}
          visible={visible}
          selection={
            descriptor.kind === 'session' ? { owner: descriptor.owner, id: descriptor.id } : null
          }
        />
      )
    case 'vault-app':
      return (
        <VaultAppTab
          key={tab}
          path={descriptor.path}
          visible={visible}
          onOpenSearch={onOpenSearch}
        />
      )
    case 'doc':
      if (isScheduleFilePath(descriptor.path)) {
        return <FileView key={tab} path={descriptor.path} visible={visible} focused={focused} />
      }
      if (/\.md$/i.test(descriptor.path)) {
        return (
          <DocumentView
            key={tab}
            path={descriptor.path}
            onOpen={onOpen}
            onMoved={onMoved}
            visible={visible}
            focused={focused}
          />
        )
      }
      if (vaultFiles.some((file) => file.path === descriptor.path)) {
        return <FileView key={tab} path={descriptor.path} visible={visible} focused={focused} />
      }
      return (
        <IconStackEmpty
          key={tab}
          icon={FileTextIcon}
          title={descriptor.path}
          description="This file is no longer in the vault."
          action={{ label: 'Search', icon: SearchIcon, onClick: onOpenSearch }}
        />
      )
  }
}
