/**
 * The vault apps' sidebar, in front for the launcher and any open vault
 * app: a header with New app, and every app by name, the archived ones
 * folded under their own row. Read off the `app` surface, as the launcher
 * (`apps-view.tsx`) is, so it says so when the apps plugin is off.
 */
import { useState } from 'react'
import { atom, useAtomValue } from 'jotai'
import {
  AppWindowIcon,
  ArchiveIcon,
  ChevronRightIcon,
  LayoutGridIcon,
  PlusIcon,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { surfacesAtom } from '@/state/plugins'
import { APPS_KEY, tabKey } from '@/state/tab-descriptor'
import { useNewApp } from './use-new-app'

const NO_APPS = atom<readonly string[]>([])

/** `onOpen` is the shell's navigation (a tab key), which also closes the
 *  sidebar's sheet on a phone. */
export function AppsSidebarHeader({ onOpen }: { onOpen: (key: string) => void }) {
  const { create, creating } = useNewApp((path) => onOpen(tabKey({ kind: 'vault-app', path })))
  return (
    <div className="flex items-center gap-2 ps-2">
      <h2 className="type-body min-w-0 flex-1 truncate font-semibold">Apps</h2>
      {create ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New app"
              disabled={creating}
              onClick={() => void create()}
            >
              <PlusIcon aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" title="New app" />
        </Tooltip>
      ) : null}
    </div>
  )
}

export function AppsSidebarBody({
  activeId,
  onOpen,
}: {
  activeId: string | null
  onOpen: (key: string) => void
}) {
  const surface = useAtomValue(surfacesAtom).get('app')
  const live = useAtomValue(surface?.instances ?? NO_APPS)
  const archived = useAtomValue(surface?.archived ?? NO_APPS)
  const [showArchived, setShowArchived] = useState(false)

  const labelOf = (path: string) =>
    surface === undefined
      ? path
      : typeof surface.label === 'function'
        ? surface.label(path)
        : surface.label
  const Icon = surface?.icon ?? AppWindowIcon

  function row(path: string) {
    return (
      <SidebarMenuItem key={path}>
        <SidebarMenuButton
          isActive={activeId === tabKey({ kind: 'vault-app', path })}
          onClick={() => onOpen(tabKey({ kind: 'vault-app', path }))}
        >
          <Icon aria-hidden={true} />
          <span>{labelOf(path)}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <SidebarGroup>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={activeId === APPS_KEY} onClick={() => onOpen(APPS_KEY)}>
              <LayoutGridIcon aria-hidden="true" />
              <span>All apps</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <SidebarGroupLabel>Your apps</SidebarGroupLabel>
        {surface === undefined ? (
          <p className="type-label px-2">
            The apps plugin is off. Turn it on in Settings, Plugins.
          </p>
        ) : live.length === 0 ? (
          <p className="type-label px-2">No apps yet. New app makes one with the agent.</p>
        ) : (
          <SidebarMenu>{live.map(row)}</SidebarMenu>
        )}
      </SidebarGroup>
      {archived.length > 0 ? (
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-expanded={showArchived}
                onClick={() => setShowArchived((open) => !open)}
              >
                <ArchiveIcon aria-hidden="true" />
                <span>Archived</span>
                <ChevronRightIcon
                  aria-hidden="true"
                  data-open={showArchived || undefined}
                  className="motion-respond ms-auto data-open:rotate-90"
                />
              </SidebarMenuButton>
            </SidebarMenuItem>
            {showArchived ? archived.map(row) : null}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
    </div>
  )
}
