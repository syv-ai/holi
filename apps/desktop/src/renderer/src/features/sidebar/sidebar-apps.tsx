import { atom, useAtomValue } from 'jotai'
import { useMemo, type ReactNode } from 'react'
import { AppWindowIcon, SquareKanbanIcon } from 'lucide-react'

import {
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import type { SidebarApp } from '@/plugin-api'
import { runningPluginsAtom, enabledPluginsAtom, surfacesAtom } from '@/state/plugins'
import { taskDueAttentionAtom } from '@/state/tasks'
import { APPS_KEY, BOARD_KEY } from '@/state/tab-descriptor'
import { useTabDrag } from '@/features/shell/use-tab-drag'
import { railLabel, railTooltip } from './rail-tooltip'

/** Every running plugin's apps (Mail, Calendar), in their order. */
export function useSidebarApps(): readonly SidebarApp[] {
  const plugins = useAtomValue(runningPluginsAtom)
  return useMemo(
    () => plugins.flatMap((plugin) => plugin.sidebarApps ?? []).sort((a, b) => a.order - b.order),
    [plugins],
  )
}

const LISTED = atom(true)
const NO_UNREAD = atom<number | null>(null)

function unreadStatus(unread: number | null): string | undefined {
  if (unread === null) return undefined
  if (unread === 0) return 'no unread threads'
  return `${unread} unread ${unread === 1 ? 'thread' : 'threads'}`
}

/** One app's row: hidden while its `visible` says no (no account, say). */
function SidebarAppItem({
  app,
  active,
  onSelect,
}: {
  app: SidebarApp
  active: boolean
  onSelect: (id: string) => void
}) {
  const visible = useAtomValue(app.visible ?? LISTED)
  const unread = useAtomValue(app.unreadAtom ?? NO_UNREAD)
  if (!visible) return null
  const Icon = app.icon
  const status = unreadStatus(unread)
  const label = railLabel(app.label, status)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        // A sidebar app's key is `app.<id>` in the shortcut table.
        tooltip={railTooltip(app.label, status, `app.${app.id}`)}
        isActive={active}
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        onClick={() => onSelect(app.id)}
        variant="fill"
        size="rail"
      >
        <Icon aria-hidden={true} />
        <span>{app.label}</span>
      </SidebarMenuButton>
      {unread !== null && unread > 0 ? (
        <SidebarMenuBadge placement="rail" aria-hidden="true">
          {unread}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  )
}

const APP_ORDER = ['Mail', 'Calendar', 'Board', 'Apps', 'Meetings'] as const

/** The app destinations and tab views, in one stable order in either sidebar
 *  mode, after `lead` (the front page). */
export function SidebarApps({
  lead,
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
}: {
  lead?: ReactNode
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}) {
  const apps = useSidebarApps()
  const enabled = useAtomValue(enabledPluginsAtom)
  const attention = useAtomValue(taskDueAttentionAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const tabDrag = useTabDrag()
  const tasksOn = enabled.has('tasks')
  const boardStatus = attention?.due
    ? `${attention.overdue} overdue, ${attention.dueToday} due today, ${attention.open} open tasks`
    : attention?.open
      ? `${attention.open} open tasks`
      : undefined
  const boardLabel = railLabel('Board', boardStatus)
  const appByName = new Map(apps.map((app) => [app.label, app]))

  return (
    <SidebarMenu layout="wrap">
      {lead}
      {APP_ORDER.map((name) => {
        const app = appByName.get(name)
        if (app !== undefined) {
          return (
            <SidebarAppItem
              key={app.id}
              app={app}
              active={activeApp === app.id}
              onSelect={onOpenApp}
            />
          )
        }
        if (name === 'Board' && tasksOn) {
          return (
            <SidebarMenuItem key={name}>
              <SidebarMenuButton
                tooltip={railTooltip('Board', boardStatus, 'board.open')}
                isActive={activeId === BOARD_KEY}
                aria-current={activeId === BOARD_KEY ? 'page' : undefined}
                aria-label={boardLabel}
                onClick={() => onOpen(BOARD_KEY)}
                {...tabDrag({ kind: 'board' })}
                variant="fill"
                size="rail"
              >
                <SquareKanbanIcon aria-hidden="true" />
                <span>Board</span>
              </SidebarMenuButton>
              {attention && attention.due > 0 ? (
                <SidebarMenuBadge placement="rail" aria-hidden="true">
                  {attention.due}
                </SidebarMenuBadge>
              ) : null}
            </SidebarMenuItem>
          )
        }
        if (name === 'Apps' && appsOn) {
          return (
            <SidebarMenuItem key={name}>
              <SidebarMenuButton
                tooltip={railTooltip('Apps', undefined)}
                isActive={activeId === APPS_KEY}
                aria-current={activeId === APPS_KEY ? 'page' : undefined}
                aria-label="Apps"
                onClick={() => onOpen(APPS_KEY)}
                variant="fill"
                size="rail"
              >
                <AppWindowIcon aria-hidden="true" />
                <span>Apps</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        }
        return null
      })}
      {apps
        .filter((app) => !APP_ORDER.includes(app.label as (typeof APP_ORDER)[number]))
        .map((app) => (
          <SidebarAppItem
            key={app.id}
            app={app}
            active={activeApp === app.id}
            onSelect={onOpenApp}
          />
        ))}
    </SidebarMenu>
  )
}
