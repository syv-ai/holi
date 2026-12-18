import { atom, useAtomValue } from 'jotai'
import { Fragment, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { KbdShortcut } from '@/components/ui/kbd'
import { isMac } from '@/lib/platform'
import { shortcutCaps } from '@/lib/shortcuts'
import { useShortcutModifierHeld } from '@/hooks/use-shortcut-modifier'
import { liveShortcutIdsAtom } from '@/state/shortcuts'
import { AppWindowIcon, SquareKanbanIcon } from 'lucide-react'

import {
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import type { SidebarApp } from '@/plugin-api'
import { sidebarAppsAtom, enabledPluginsAtom, surfacesAtom } from '@/state/plugins'
import { shortcutTableAtom } from '@/state/shortcuts'
import { taskDueAttentionAtom } from '@/state/tasks'
import { appsDestinationVisibleAtom, boardDestinationVisibleAtom } from '@/state/navigation-rail'
import { APPS_KEY, BOARD_KEY } from '@/state/tab-descriptor'
import { railLabel, railTooltip } from './rail-tooltip'

export function useSidebarApps(): readonly SidebarApp[] {
  return useAtomValue(sidebarAppsAtom)
}

const LISTED = atom(true)
const NO_UNREAD = atom<number | null>(null)

export type DestinationItemProps = Omit<ComponentProps<typeof SidebarMenuItem>, 'children'>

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

function SidebarAppItem({
  app,
  active,
  onSelect,
  item,
  hintSide,
}: {
  hintSide: 'right' | 'top'
  app: SidebarApp
  active: boolean
  onSelect: (id: string) => void
  item: DestinationItemProps
}) {
  const visible = useAtomValue(app.visible ?? LISTED)
  const unread = useAtomValue(app.unreadAtom ?? NO_UNREAD)
  const shortcuts = useAtomValue(shortcutTableAtom)
  if (!visible) return null
  const Icon = app.icon
  const status = unreadStatus(unread)
  const label = railLabel(app.label, status)
  return (
    <SidebarMenuItem {...item}>
      <RailShortcutHint shortcutId={`plugin.sidebar.${app.id}`} side={hintSide}>
        <SidebarMenuButton
          tooltip={railTooltip(app.label, status, `plugin.sidebar.${app.id}`, shortcuts)}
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
      </RailShortcutHint>
      {unread !== null && unread > 0 ? (
        <SidebarMenuBadge placement="rail" aria-hidden="true">
          {unread}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  )
}

export function RailShortcutHint({
  shortcutId,
  children,
  side,
}: {
  shortcutId?: string
  children: ReactElement
  side?: 'right' | 'top'
}) {
  const held = useShortcutModifierHeld()
  const live = useAtomValue(liveShortcutIdsAtom)
  const table = useAtomValue(shortcutTableAtom)
  const keys =
    shortcutId !== undefined && live.has(shortcutId)
      ? shortcutCaps(shortcutId, isMac(), table)
      : undefined
  const hint = keys?.filter((key) => key !== '⌘' && key !== 'Ctrl').join(isMac() ? '' : ' ')
  return (
    <KbdShortcut shortcut={held ? hint : undefined} side={side}>
      {children}
    </KbdShortcut>
  )
}

const APP_ORDER: readonly string[] = ['mail', 'calendar', 'board', 'apps', 'meetings']

export function useDestinations({
  hintSide = 'right',
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
}: {
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
  hintSide?: 'right' | 'top'
}): Destination[] {
  const apps = useSidebarApps()
  const enabled = useAtomValue(enabledPluginsAtom)
  const attention = useAtomValue(taskDueAttentionAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const showBoard = useAtomValue(boardDestinationVisibleAtom)
  const showApps = useAtomValue(appsDestinationVisibleAtom)
  const boardStatus = attention?.due
    ? `${attention.overdue} overdue, ${attention.dueToday} due today, ${attention.open} open tasks`
    : attention?.open
      ? `${attention.open} open tasks`
      : undefined
  const boardLabel = railLabel('Board', boardStatus)

  const destinations: Destination[] = []
  if (enabled.has('tasks') && showBoard) {
    destinations.push({
      key: 'board',
      label: 'Board',
      render: (item) => (
        <SidebarMenuItem {...item}>
          <RailShortcutHint shortcutId="board.open" side={hintSide}>
            <SidebarMenuButton
              tooltip={railTooltip('Board', boardStatus, 'board.open')}
              isActive={activeId === BOARD_KEY}
              aria-current={activeId === BOARD_KEY ? 'page' : undefined}
              aria-label={boardLabel}
              onClick={() => onOpen(BOARD_KEY)}
              variant="fill"
              size="rail"
            >
              <SquareKanbanIcon aria-hidden="true" />
              <span>Board</span>
            </SidebarMenuButton>
          </RailShortcutHint>
          {attention && attention.due > 0 ? (
            <SidebarMenuBadge placement="rail" aria-hidden="true">
              {attention.due}
            </SidebarMenuBadge>
          ) : null}
        </SidebarMenuItem>
      ),
    })
  }
  if (appsOn && showApps) {
    destinations.push({
      key: 'apps',
      label: 'Apps',
      render: (item) => (
        <SidebarMenuItem {...item}>
          <RailShortcutHint shortcutId="apps.open" side={hintSide}>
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
          </RailShortcutHint>
        </SidebarMenuItem>
      ),
    })
  }
  for (const app of apps) {
    destinations.push({
      key: app.id,
      label: app.label,
      render: (item) => (
        <SidebarAppItem
          app={app}
          active={activeApp === app.id}
          onSelect={onOpenApp}
          item={item}
          hintSide={hintSide}
        />
      ),
    })
  }
  return destinations
}

export function SidebarApps({
  hintSide = 'top',
  lead,
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
}: {
  lead?: ReactNode
  hintSide?: 'right' | 'top'
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}) {
  const destinations = useDestinations({ activeId, activeApp, onOpen, onOpenApp, hintSide })
  const rank = (d: Destination) => {
    const i = APP_ORDER.indexOf(d.key)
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
