import type { ReactNode } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { LayoutGridIcon, PinOffIcon, SquareKanbanIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { IconButton } from '@/composites/icon-button'
import { useTabLook } from '@/features/shell/tab-look'
import { TabMark } from '@/features/shell/tab-strip'
import { useTabDragSource } from '@/features/shell/use-tab-drag'
import { useLauncherApps } from '@/hooks/use-launcher-apps'
import type { SidebarApp } from '@/plugin-api'
import { dockKeptAtom } from '@/state/dock-kept'
import { surfacesAtom } from '@/state/plugins'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { allTabs } from '@/state/shell-workspace'
import { APPS_KEY, BOARD_KEY, parseTabKey, tabKey } from '@/state/tab-descriptor'
import { openTaskCountAtom } from '@/state/tasks'
import { snapshotAtom } from '@/state/vaults'
import { atom } from 'jotai'

/**
 * The dock's launcher (docs/features/dock.md): the places that are not files
 * (Board, Apps, and the apps plugins add, such as Mail and Calendar), then
 * what the person keeps there: any document, vault app or view, from its
 * tab's menu. One press opens it in the space in front, or comes forward to
 * it where it is open; a dot under it says it is open here.
 */
export function Launcher({
  activeId,
  activeApp,
  onOpen,
  onOpenApp,
}: {
  activeId: string | null
  activeApp: string | null
  onOpen: (id: string) => void
  onOpenApp: (id: string) => void
}) {
  const ws = useAtomValue(shellWorkspaceAtom)
  const open = new Set(allTabs(ws))
  const openTasks = useAtomValue(openTaskCountAtom)
  const appsOn = useAtomValue(surfacesAtom).has('app')
  const apps = useLauncherApps()
  const dragSource = useTabDragSource()

  return (
    <nav aria-label="Launcher" className="flex shrink-0 items-center gap-1">
      <LauncherItem
        label="Board"
        tooltip={openTasks > 0 ? `Board, ${openTasks} open tasks` : 'Board'}
        current={activeId === BOARD_KEY}
        open={open.has(BOARD_KEY)}
        count={openTasks}
        onClick={() => onOpen(BOARD_KEY)}
        drag={dragSource(BOARD_KEY)}
      >
        <SquareKanbanIcon aria-hidden="true" />
      </LauncherItem>
      {appsOn ? (
        <LauncherItem
          label="Apps"
          current={activeId === APPS_KEY}
          open={open.has(APPS_KEY)}
          onClick={() => onOpen(APPS_KEY)}
          drag={dragSource(APPS_KEY)}
        >
          <LayoutGridIcon aria-hidden="true" />
        </LauncherItem>
      ) : null}
      {apps.map((app) => (
        <AppItem
          key={app.id}
          app={app}
          current={app.id === activeApp}
          open={open.has(tabKey({ kind: 'app', id: app.id }))}
          onSelect={onOpenApp}
        />
      ))}
      <KeptItems activeId={activeId} open={open} onOpen={onOpen} />
    </nav>
  )
}

const LISTED = atom(true)

/** A plugin's app: hidden while its `visible` says no (no account, say). */
function AppItem({
  app,
  current,
  open,
  onSelect,
}: {
  app: SidebarApp
  current: boolean
  open: boolean
  onSelect: (id: string) => void
}) {
  const visible = useAtomValue(app.visible ?? LISTED)
  if (!visible) return null
  const Icon = app.icon
  return (
    <LauncherItem label={app.label} current={current} open={open} onClick={() => onSelect(app.id)}>
      <Icon aria-hidden={true} />
    </LauncherItem>
  )
}

/** What the person keeps in the dock, after a hairline. One whose file is
 *  gone is hidden, not removed, so a file that comes back is in the dock
 *  again; a rename in Holi moves the kept key with it (`retargetTabsAtom`). */
function KeptItems({
  activeId,
  open,
  onOpen,
}: {
  activeId: string | null
  open: ReadonlySet<string>
  onOpen: (id: string) => void
}) {
  const [kept, toggleKept] = useAtom(dockKeptAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const look = useTabLook()
  const dragSource = useTabDragSource()
  const files = new Set([...snapshot.docs, ...snapshot.files].map((file) => file.path))
  const dirs = new Set(snapshot.dirs)
  const shown = kept.filter((key) => {
    const tab = parseTabKey(key)
    if (tab?.kind === 'doc') return files.has(tab.path)
    if (tab?.kind === 'vault-app') return dirs.has(tab.path)
    return true
  })
  if (shown.length === 0) return null
  return (
    <>
      <span aria-hidden="true" className="bg-border mx-1 h-5 w-px shrink-0" />
      {shown.map((key) => {
        const tab = look(key)
        return (
          <ContextMenu key={key}>
            <ContextMenuTrigger asChild>
              <span className="flex">
                <LauncherItem
                  label={tab.title}
                  current={activeId === key}
                  open={open.has(key)}
                  onClick={() => onOpen(key)}
                  drag={dragSource(key)}
                >
                  <TabMark tab={tab} dot={false} />
                </LauncherItem>
              </span>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-48">
              <ContextMenuItem onSelect={() => toggleKept(key)}>
                <PinOffIcon aria-hidden="true" />
                Remove from dock
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )
      })}
    </>
  )
}

/** One place in the launcher: its glyph, named by its tooltip, filled while
 *  it is the view in front, with a dot under it while it is open in this
 *  space and its count (the board's open tasks) on its corner. */
function LauncherItem({
  label,
  tooltip,
  current,
  open,
  count = 0,
  onClick,
  drag,
  children,
}: {
  label: string
  tooltip?: string
  current: boolean
  open: boolean
  count?: number
  onClick: () => void
  drag?: object
  children: ReactNode
}) {
  return (
    <span className="relative flex shrink-0">
      <IconButton
        label={label}
        tooltip={tooltip}
        tooltipSide="top"
        variant={current ? 'secondary' : 'ghost'}
        size="icon-lg"
        aria-current={current ? 'page' : undefined}
        onClick={onClick}
        {...drag}
      >
        {children}
      </IconButton>
      {count > 0 ? (
        <span aria-hidden="true" className="pointer-events-none absolute -end-1 -top-1">
          <Badge variant="secondary" size="sm" radius="full">
            {count}
          </Badge>
        </span>
      ) : null}
      {open && !current ? (
        <span
          aria-hidden="true"
          data-open-here=""
          className="bg-foreground/40 pointer-events-none absolute inset-x-0 bottom-0 mx-auto size-1 rounded-full"
        />
      ) : null}
    </span>
  )
}
