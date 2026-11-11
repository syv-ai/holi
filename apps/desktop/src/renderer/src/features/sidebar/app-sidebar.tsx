import { useAtomValue } from 'jotai'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Sidebar, SidebarContent, SidebarHeader, useSidebar } from '@/components/ui/sidebar'
import { cn } from '@/lib/cn'
import { runningPluginsAtom } from '@/state/plugins'
import { appModeAtom } from '@/state/app-mode'
import { activeRemoteAtom } from '@/state/vaults'
import type { Move } from '@/lib/tree-actions'
import { FilesSection } from './files-section'
import { BrandMark } from '@/composites/brand-mark'
import { VaultSwitcher } from './vault-switcher'
import { PanelLeftIcon } from 'lucide-react'

/** The panel that bulges out of the spine (`sidebar-spine.tsx`): the vault,
 *  then the section's own list (the files, or the agent plugin's sidebar). */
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
