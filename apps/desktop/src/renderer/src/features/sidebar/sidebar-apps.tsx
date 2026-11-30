import { atom, useAtomValue } from 'jotai'
import { useMemo } from 'react'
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

function appLabel(label: string, unread: number | null): string {
  if (unread === null) return label
  if (unread === 0) return `${label}, no unread threads`
  return `${label}, ${unread} unread ${unread === 1 ? 'thread' : 'threads'}`
}

/** One app's row: hidden while its `visible` says no (no account, say). */
export function SidebarAppItem({
  app,
  active,
  collapsed,
  onSelect,
}: {
  app: SidebarApp
  active: boolean
  collapsed: boolean
  onSelect: (id: string) => void
}) {
  const visible = useAtomValue(app.visible ?? LISTED)
  const unread = useAtomValue(app.unreadAtom ?? NO_UNREAD)
  if (!visible) return null
  const Icon = app.icon
  const label = appLabel(app.label, unread)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip={label}
        isActive={active}
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        onClick={() => onSelect(app.id)}
        variant="fill"
        size={collapsed ? 'rail' : 'default'}
      >
        <Icon aria-hidden={true} />
        <span>{app.label}</span>
      </SidebarMenuButton>
      {unread !== null && unread > 0 ? (
        <SidebarMenuBadge placement={collapsed ? 'rail' : 'menu'} aria-hidden="true">
          {unread}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  )
}

const APP_ORDER = ['Mail', 'Calendar', 'Board', 'Apps', 'Meetings'] as const

/** The app destinations and tab views, in one stable order in either sidebar mode. */
export function SidebarApps({
  activeId,
  activeApp,
  collapsed,
  onOpen,
  onOpenApp,
}: {
  activeId: string | null
  activeApp: string | null
  collapsed: boolean
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}) {
  const apps = useSidebarApps()
  const enabled = useAtomValue(enabledPluginsAtom)
  const attention = useAtomValue(taskDueAttentionAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const tabDrag = useTabDrag()
  const tasksOn = enabled.has('tasks')
  const boardLabel = attention?.due
    ? `Board, ${attention.overdue} overdue, ${attention.dueToday} due today, ${attention.open} open tasks`
    : `Board${attention?.open ? `, ${attention.open} open tasks` : ''}`
  const appByName = new Map(apps.map((app) => [app.label, app]))

  return (
    <SidebarMenu layout="wrap">
      {APP_ORDER.map((name) => {
        const app = appByName.get(name)
        if (app !== undefined) {
          return (
            <SidebarAppItem
              key={app.id}
              app={app}
              collapsed={collapsed}
              active={activeApp === app.id}
              onSelect={onOpenApp}
            />
          )
        }
        if (name === 'Board' && tasksOn) {
          return (
            <SidebarMenuItem key={name}>
              <SidebarMenuButton
                tooltip={{ children: boardLabel, hidden: false }}
                isActive={activeId === BOARD_KEY}
                aria-current={activeId === BOARD_KEY ? 'page' : undefined}
                aria-label={boardLabel}
                onClick={() => onOpen(BOARD_KEY)}
                {...tabDrag({ kind: 'board' })}
                variant="fill"
                size={collapsed ? 'rail' : 'default'}
              >
                <SquareKanbanIcon aria-hidden="true" />
                <span>Board</span>
              </SidebarMenuButton>
              {attention && (attention.due > 0 || attention.open > 0) ? (
                <SidebarMenuBadge placement={collapsed ? 'rail' : 'menu'} aria-hidden="true">
                  {collapsed
                    ? attention.due
                    : attention.due > 0
                      ? `${attention.due} due`
                      : attention.open}
                </SidebarMenuBadge>
              ) : null}
            </SidebarMenuItem>
          )
        }
        if (name === 'Apps' && appsOn) {
          return (
            <SidebarMenuItem key={name}>
              <SidebarMenuButton
                tooltip="Apps"
                isActive={activeId === APPS_KEY}
                aria-current={activeId === APPS_KEY ? 'page' : undefined}
                aria-label="Apps"
                onClick={() => onOpen(APPS_KEY)}
                variant="fill"
                size={collapsed ? 'rail' : 'default'}
              >
                <AppWindowIcon aria-hidden="true" />
                <span>Apps</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        }
        if (name === 'Meetings') {
          const meetingApp = apps.find((candidate) =>
            candidate.id.toLowerCase().includes('meeting'),
          )
          return meetingApp ? (
            <SidebarAppItem
              key={meetingApp.id}
              app={meetingApp}
              collapsed={collapsed}
              active={activeApp === meetingApp.id}
              onSelect={onOpenApp}
            />
          ) : null
        }
        return null
      })}
      {apps
        .filter((app) => !APP_ORDER.includes(app.label as (typeof APP_ORDER)[number]))
        .map((app) => (
          <SidebarAppItem
            key={app.id}
            app={app}
            collapsed={collapsed}
            active={activeApp === app.id}
            onSelect={onOpenApp}
          />
        ))}
    </SidebarMenu>
  )
}
