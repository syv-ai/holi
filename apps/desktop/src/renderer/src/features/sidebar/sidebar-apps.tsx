import { atom, useAtomValue } from 'jotai'
import { Fragment, useMemo, type ComponentProps, type ReactNode } from 'react'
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

/** What a destination's row takes from whoever lays it out: the rail makes
 *  each one draggable. */
export type DestinationItemProps = Omit<ComponentProps<typeof SidebarMenuItem>, 'children'>

/** One place the sidebar's foot or the navigation rail goes to: `key` names it
 *  for an arrangement (`board`, `apps`, or the app's id), `label` for the
 *  foot's fixed order. A destination whose app is hidden renders nothing. */
export interface Destination {
  key: string
  label: string
  render: (item: DestinationItemProps) => ReactNode
}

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
  item,
}: {
  app: SidebarApp
  active: boolean
  onSelect: (id: string) => void
  item: DestinationItemProps
}) {
  const visible = useAtomValue(app.visible ?? LISTED)
  const unread = useAtomValue(app.unreadAtom ?? NO_UNREAD)
  if (!visible) return null
  const Icon = app.icon
  const status = unreadStatus(unread)
  const label = railLabel(app.label, status)
  return (
    <SidebarMenuItem {...item}>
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

const APP_ORDER: readonly string[] = ['Mail', 'Calendar', 'Board', 'Apps', 'Meetings']

/**
 * The app destinations and tab views this vault has: Board and Apps where
 * they are on, then every running plugin's apps in their own order. Each
 * renders its row, so a caller decides the order and what wraps it.
 */
export function useDestinations({
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
}: {
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}): Destination[] {
  const apps = useSidebarApps()
  const enabled = useAtomValue(enabledPluginsAtom)
  const attention = useAtomValue(taskDueAttentionAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const tabDrag = useTabDrag()
  const boardStatus = attention?.due
    ? `${attention.overdue} overdue, ${attention.dueToday} due today, ${attention.open} open tasks`
    : attention?.open
      ? `${attention.open} open tasks`
      : undefined
  const boardLabel = railLabel('Board', boardStatus)

  const destinations: Destination[] = []
  if (enabled.has('tasks')) {
    destinations.push({
      key: 'board',
      label: 'Board',
      render: (item) => (
        <SidebarMenuItem {...item}>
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
      ),
    })
  }
  if (appsOn) {
    destinations.push({
      key: 'apps',
      label: 'Apps',
      render: (item) => (
        <SidebarMenuItem {...item}>
          <SidebarMenuButton
            tooltip={railTooltip('Apps', undefined, 'apps.open')}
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
      ),
    })
  }
  for (const app of apps) {
    destinations.push({
      key: app.id,
      label: app.label,
      render: (item) => (
        <SidebarAppItem app={app} active={activeApp === app.id} onSelect={onOpenApp} item={item} />
      ),
    })
  }
  return destinations
}

/** The sidebar's foot: the destinations in one stable order, after `lead`
 *  (the front page); plugin apps it does not name follow. */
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
  const destinations = useDestinations({ activeId, activeApp, onOpen, onOpenApp })
  const rank = (d: Destination) => {
    const i = APP_ORDER.indexOf(d.label)
    return i === -1 ? APP_ORDER.length : i
  }
  const ordered = [...destinations].sort((a, b) => rank(a) - rank(b))
  return (
    <SidebarMenu layout="wrap">
      {lead}
      {ordered.map((d) => (
        <Fragment key={d.key}>{d.render({})}</Fragment>
      ))}
    </SidebarMenu>
  )
}
