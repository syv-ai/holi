'use client'

import { Fragment, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import {
  Columns2Icon,
  EllipsisVerticalIcon,
  FileTextIcon,
  PanelRightCloseIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareSplitHorizontalIcon,
  UngroupIcon,
  XIcon,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'
import { saveBeforeClosing } from '@/lib/buffer-registry'
import type { IconGlyph } from '@/lib/icon-glyph'
import { useAppLook, useTabLook } from '@/features/shell/tab-look'
import { TabPlaceItems } from '@/features/shell/tab-place-items'
import { TabSwitcher, type SwitcherRow } from '@/features/shell/tab-switcher'
import { TAB_MIME, tabDragAtom, useTabDragSource } from '@/features/shell/use-tab-drag'
import { closeInApp, moveApp, type AppGroup } from '@/state/app-groups'
import { dockKeptAtom } from '@/state/dock-kept'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import {
  activeSplit,
  closeAllTabs,
  closeEntry,
  closeOtherTabs,
  closeTab,
  dropOnStrip,
  entriesByRecency,
  entryId,
  focusedTab,
  focusMember,
  isSplit,
  MAX_SPLIT,
  moveOut,
  openInSplit,
  reopenClosed,
  replaceWithNew,
  selectEntry,
  separate,
  splitActive,
  type ShellSplit,
  type ShellWorkspace,
} from '@/state/shell-workspace'
import { BOARD_KEY, parseTabKey } from '@/state/tab-descriptor'
import { openTaskCountAtom } from '@/state/tasks'

import { DockItem } from './dock-item'
import { useDockApps } from './use-dock-apps'

export type HeaderTab = {
  id: string
  title: string
  /** A view's own glyph (Settings' cog); a page when absent. */
  icon?: IconGlyph
  /** Drawn in place of the glyph: a session's Claude mark or Holi face. */
  mark?: ReactNode
  /** A session's state, or a document's Updated: a dot on the item's mark,
   *  or before its title where it has none. */
  status?: 'working' | 'needs-you' | 'done' | 'updated'
}

const STATUS_WORDS: Record<NonNullable<HeaderTab['status']>, string> = {
  working: 'working',
  'needs-you': 'needs you',
  done: 'done, not opened yet',
  updated: 'changed since you last looked',
}

/** The dot each state is drawn as. Working pulses, and holds still under
 *  reduced motion. */
const STATUS_DOT: Record<NonNullable<HeaderTab['status']>, string> = {
  working: 'bg-info animate-pulse motion-reduce:animate-none',
  'needs-you': 'bg-warning',
  done: 'bg-success',
  updated: 'bg-primary',
}

function spoken(tab: HeaderTab): string {
  return tab.status === undefined ? tab.title : `${tab.title}, ${STATUS_WORDS[tab.status]}`
}

/** Beside the tab's own type in a chip's drag: the drag is its whole app. */
const APP_MIME = 'application/x-holi-app'

/**
 * The dock's apps (docs/features/dock.md): every app, open or not, in one
 * row, after a desktop's dock and not a browser's tabs. First the apps that
 * are always there (Files, Agents, Board, Apps, what plugins add such as
 * Mail) and the ones a person keeps, then every other open app. Every open
 * document is one app, Files; so are the sessions, and a surface's pages.
 * The app in front is followed by a segmented pill of its open items, to
 * switch between; an app behind it has a dot. Pressing the app in front
 * folds or shows its sidebar. A split view is an app of its own, its members
 * side by side in its pill. Items and apps drag along the dock to reorder
 * and onto the content to split (`split-view.tsx`), and a split member's part
 * of its pill drags here to leave its split. On the phone's one column
 * nothing drags.
 */
export function DockApps({
  onOpen,
  onNewTab,
  panel,
  draggable = true,
}: {
  /** Open an app that has nothing open (by its app id), or a kept shortcut
   *  (by its tab key), as the shell opens them. */
  onOpen: (id: string) => void
  /** +, as the shell opens a New tab (or a session, with Agents in front). */
  onNewTab: () => void
  /** The sidebar of the app in front, when it keeps a list there: whether
   *  it is out, and the press that folds or shows it. */
  panel: { open: boolean; toggle: () => void } | null
  draggable?: boolean
}) {
  const [ws, setWs] = useAtom(shellWorkspaceAtom)
  const look = useTabLook()
  const appLook = useAppLook()
  const dragSource = useTabDragSource()
  const dragged = useAtomValue(tabDragAtom)
  const setDrag = useSetAtom(tabDragAtom)
  /** Where a drag along the dock would land: before this entry, or at the
   *  apps' end. */
  const [dropBefore, setDropBefore] = useState<string | 'end' | null>(null)
  /** A chip drags as the item it shows, and says in the drag itself that it
   *  is a whole app, which is what the dock then moves. Kept in the drag
   *  and not in state here: a chip dropped on the content is gone before
   *  its dragend, and state would outlive the drag. */
  const chipDrag = (key: string) => {
    const source = dragSource(key)
    return {
      ...source,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.setData(APP_MIME, key)
        source.onDragStart(event)
      },
    }
  }
  /** The member of a split's pill that was right-clicked, whose own
   *  actions its menu offers: a member has no header of its own. */
  const [menuMember, setMenuMember] = useState<string | null>(null)
  /** A member's part of the pill drags that member alone (out to the
   *  dock, onto another view), not the whole split. */
  const memberDrag = (key: string) => {
    const source = dragSource(key)
    return {
      ...source,
      onDragStart: (event: DragEvent) => {
        event.stopPropagation()
        source.onDragStart(event)
      },
    }
  }
  const act = (change: (w: ShellWorkspace) => ShellWorkspace) => setWs(change)
  const close = (change: (w: ShellWorkspace) => ShellWorkspace) =>
    void saveBeforeClosing(() => setWs(change))
  const split = activeSplit(ws)
  const count = ws.entries.length
  const focused = focusedTab(ws)
  const openTasks = useAtomValue(openTaskCountAtom)
  const [kept, toggleKept] = useAtom(dockKeptAtom)
  const docked = useDockApps()
  const { apps, shortcuts } = docked(ws)
  /** The apps of a workspace as the dock shows them: a drop that leaves
   *  this as it is would change nothing a person can see. */
  const shape = (w: ShellWorkspace) =>
    JSON.stringify(docked(w).apps.map((app) => [app.id, app.group?.members]))
  const itemsRef = useRef<HTMLDivElement>(null)

  // The item in front is always in sight: opening or selecting one past the
  // pill's edge scrolls the pill to it.
  useEffect(() => {
    if (ws.active === null) return
    for (const entry of itemsRef.current?.children ?? []) {
      if (entry.getAttribute('data-entry-id') === ws.active) {
        entry.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
  }, [ws.active, count])

  /** The entry a drop under the pointer would land before: the first one
   *  drawn whose middle is right of it, else the apps' end. */
  function entryAt(event: DragEvent<HTMLElement>): string | 'end' {
    for (const item of event.currentTarget.querySelectorAll<HTMLElement>('[data-entry-id]')) {
      const rect = item.getBoundingClientRect()
      if (event.clientX < rect.left + rect.width / 2) return item.dataset.entryId!
    }
    return 'end'
  }

  /** `ws` after a drop of `key` before `before`: an app's chip (`app`)
   *  takes its whole app there, anything else lands alone. */
  function dropped(
    w: ShellWorkspace,
    key: string,
    before: string | 'end',
    app: boolean,
  ): ShellWorkspace {
    if (app) return moveApp(w, key, before === 'end' ? null : before)
    const at = before === 'end' ? -1 : w.entries.findIndex((entry) => entryId(entry) === before)
    return dropOnStrip(w, key, at === -1 ? w.entries.length : at)
  }

  /** Where a drag over the dock would land, or null when it would change
   *  nothing to see (an item dropped where it is). */
  function dockDrop(event: DragEvent<HTMLElement>): string | 'end' | null {
    if (!draggable || !event.dataTransfer.types.includes(TAB_MIME)) return null
    if (dragged === null) return null
    const before = entryAt(event)
    const app = event.dataTransfer.types.includes(APP_MIME)
    return shape(dropped(ws, dragged, before, app)) === shape(ws) ? null : before
  }

  /** An entry as the tab switcher lists it: a tab's mark and title, a
   *  split's members side by side, as in the dock. */
  function switcherRow(id: string): SwitcherRow {
    const entry = ws.entries.find((candidate) => entryId(candidate) === id)
    if (isSplit(entry)) {
      const members = entry.views.map(look)
      return {
        name: `Split view: ${members.map(spoken).join(', ')}`,
        content: <SplitMembers members={members} focused={null} />,
      }
    }
    const tab = look(id)
    return {
      name: spoken(tab),
      content: (
        <>
          <TabMark tab={tab} />
          <span className="truncate">{tab.title}</span>
        </>
      ),
    }
  }

  /** One entry's menu: a tab's, or a split's with the member that was
   *  right-clicked. */
  function entryMenu(id: string) {
    const entry = ws.entries.find((candidate) => entryId(candidate) === id)
    const members = isSplit(entry) ? entry.views.map(look) : null
    return (
      <EntryMenu
        tab={members === null ? id : null}
        split={isSplit(entry) ? entry : null}
        member={menuMember === null ? null : (members?.find((m) => m.id === menuMember) ?? null)}
        onMoveOut={(key) => act((w) => moveOut(w, key))}
        onReplace={(key) => close((w) => replaceWithNew(w, key))}
        onCloseMember={(key) => close((w) => closeTab(w, key))}
        only={count < 2}
        onOpenInSplit={() => act((w) => openInSplit(w, id))}
        onSeparate={() => act((w) => separate(w, id))}
        onClose={() => close((w) => closeInApp(w, id))}
        onCloseOthers={() => close((w) => closeOtherTabs(w, id))}
        onReopen={() => act(reopenClosed)}
      />
    )
  }

  /** An app's own menu: its items to go to, and closing them all. */
  function appMenu(group: AppGroup, app: HeaderTab) {
    return (
      <ContextMenuContent className="w-56">
        <ContextMenuLabel className="text-muted-foreground truncate text-xs font-normal">
          {app.title}
        </ContextMenuLabel>
        {group.members.map((id) => {
          const tab = look(id)
          return (
            <ContextMenuItem key={id} onSelect={() => act((w) => selectEntry(w, id))}>
              <TabMark tab={tab} />
              <span className="truncate">{tab.title}</span>
            </ContextMenuItem>
          )
        })}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => close((w) => group.members.reduce((next, id) => closeEntry(next, id), w))}
        >
          <XIcon aria-hidden="true" />
          Close all in {app.title}
        </ContextMenuItem>
      </ContextMenuContent>
    )
  }

  /** The hairline where a dragged item would land, before this entry. */
  const dropMark =
    'data-drop-before:before:bg-primary data-drop-before:before:absolute data-drop-before:before:inset-y-1.5 data-drop-before:before:-start-0.5 data-drop-before:before:w-0.5 data-drop-before:before:rounded-full'

  /** An app's count on its corner: the board's open tasks. */
  const countOf = (id: string) => (id === BOARD_KEY ? openTasks : 0)

  /** The app in front: its place in the dock, then its items in one
   *  segmented pill. */
  function frontApp(group: AppGroup) {
    const app = appLook(group)
    const entry = ws.entries.find((candidate) => entryId(candidate) === group.current)
    const members = group.members.map(look)
    /** A collection stands in the dock before its items; an app that is
     *  one view (the board, a split) is its pill alone, named by that view. */
    const labelled = !isSplit(entry) && members.some((member) => member.title !== app.title)
    /** A split's members, when this app is one. */
    const views = isSplit(entry) ? entry.views.map(look) : null
    return (
      <Fragment key={group.id}>
        {labelled ? (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <span className="flex">
                <DockItem
                  label={app.title}
                  tooltip={
                    panel === null
                      ? app.title
                      : `${panel.open ? 'Hide' : 'Show'} the ${app.title} sidebar`
                  }
                  current
                  open
                  pressed={panel?.open}
                  onClick={panel?.toggle}
                >
                  <TabMark tab={app} dot={false} />
                </DockItem>
              </span>
            </ContextMenuTrigger>
            {appMenu(group, app)}
          </ContextMenu>
        ) : null}
        <Tabs
          value={ws.active ?? ''}
          onValueChange={(id) => act((w) => selectEntry(w, id))}
          className="max-w-96 shrink-0 items-center data-horizontal:flex-row"
        >
          <TabsList
            ref={itemsRef}
            aria-label={views === null ? app.title : 'Split view'}
            className="max-w-full min-w-0 justify-start overflow-x-auto"
          >
            {group.members.map((id, index) => {
              const tab = members[index]!
              return (
                <ContextMenu key={id}>
                  <ContextMenuTrigger asChild>
                    {/* The close button is the trigger's sibling: a button
                      cannot hold another button. */}
                    <div
                      data-entry-id={id}
                      data-tab-key={views === null ? id : undefined}
                      data-drop-before={dropBefore === id || undefined}
                      {...(draggable ? dragSource(id) : {})}
                      onContextMenu={(event) =>
                        setMenuMember(
                          (event.target as HTMLElement)
                            .closest<HTMLElement>('[data-member]')
                            ?.getAttribute('data-member') ?? null,
                        )
                      }
                      className={cn(
                        'group/tab relative flex h-full shrink',
                        // Items share the pill: each gives up width down to a
                        // floor, and only then does the pill scroll.
                        views === null
                          ? 'max-w-48 min-w-24'
                          : views.length > 2
                            ? 'max-w-80 min-w-56'
                            : 'max-w-64 min-w-44',
                        dropMark,
                      )}
                    >
                      <TabsTrigger
                        value={id}
                        aria-label={
                          views === null
                            ? spoken(tab)
                            : `Split view: ${views.map(spoken).join(', ')}`
                        }
                        onClick={(event) => {
                          // A member's part of the pill focuses that member.
                          const member = (event.target as HTMLElement)
                            .closest<HTMLElement>('[data-member]')
                            ?.getAttribute('data-member')
                          if (member) act((w) => focusMember(w, id, member))
                        }}
                        variant="tab"
                        className="w-full min-w-0"
                      >
                        {views !== null ? (
                          <SplitMembers
                            drag={draggable ? memberDrag : undefined}
                            members={views}
                            focused={split?.id === id ? split.focused : null}
                          />
                        ) : (
                          <>
                            {/* Inside a named app only a mark of the item's
                              own says more than the app's: a Holi's face, a
                              deck's glyph. Its state is then a dot alone. */}
                            {!labelled || tab.mark !== undefined ? (
                              <TabMark tab={tab} />
                            ) : tab.status !== undefined ? (
                              <StatusDot status={tab.status} />
                            ) : null}
                            <span className="truncate">{tab.title}</span>
                          </>
                        )}
                      </TabsTrigger>
                      {/* Shown on hover and keyboard focus, and always on the
                        item in front. */}
                      <span className="absolute end-1 top-1/2 -translate-y-1/2 opacity-0 group-hover/tab:opacity-100 group-has-data-active/tab:opacity-100 has-focus-visible:opacity-100">
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={views === null ? `Close ${tab.title}` : 'Close split view'}
                          onClick={() => close((w) => closeInApp(w, id))}
                        >
                          <XIcon aria-hidden="true" />
                        </Button>
                      </span>
                    </div>
                  </ContextMenuTrigger>
                  {entryMenu(id)}
                </ContextMenu>
              )
            })}
          </TabsList>
        </Tabs>
      </Fragment>
    )
  }

  /** An open app that is not in front: its place in the dock, with a dot,
   *  which brings it forward as it was left. Dragged along the dock it
   *  moves its whole app; dragged onto the content it is the item it would
   *  show. */
  function appChip(group: AppGroup) {
    const app = appLook(group)
    const entry = ws.entries.find((candidate) => entryId(candidate) === group.current)
    const views = isSplit(entry) ? entry.views.map(look) : null
    const several = group.members.length > 1
    const name =
      views !== null
        ? `Split view: ${views.map(spoken).join(', ')}`
        : several
          ? `${spoken(app)}, ${group.members.length} open`
          : spoken(app)
    return (
      <ContextMenu key={group.id}>
        <ContextMenuTrigger asChild>
          <div
            data-entry-id={group.members[0]}
            data-drop-before={dropBefore === group.members[0] || undefined}
            {...(draggable ? chipDrag(group.current) : {})}
            onContextMenu={() => setMenuMember(null)}
            className={cn('relative flex shrink-0', dropMark)}
          >
            <DockItem
              label={name}
              current={false}
              open
              count={countOf(group.id)}
              onClick={() => act((w) => selectEntry(w, group.current))}
            >
              {views !== null ? <Columns2Icon aria-hidden="true" /> : <TabMark tab={app} />}
            </DockItem>
          </div>
        </ContextMenuTrigger>
        {several ? appMenu(group, app) : entryMenu(group.current)}
      </ContextMenu>
    )
  }

  /** A place in the dock with nothing open behind it: one press opens it.
   *  One a person keeps there can be taken out again. */
  function place(id: string, shortcut: boolean) {
    const tab = shortcut ? look(id) : appLook({ id, members: [] })
    const isTab = parseTabKey(id) !== null
    const item = (
      <DockItem
        key={id}
        label={tab.title}
        tooltip={countOf(id) > 0 ? `${tab.title}, ${countOf(id)} open tasks` : undefined}
        current={shortcut && focused === id}
        open={shortcut && ws.entries.some((entry) => entryId(entry) === id)}
        count={countOf(id)}
        onClick={() => onOpen(id)}
        drag={draggable && isTab ? dragSource(id) : undefined}
      >
        <TabMark tab={tab} dot={false} />
      </DockItem>
    )
    if (!kept.includes(id)) return item
    return (
      <ContextMenu key={id}>
        <ContextMenuTrigger asChild>
          <span className="flex">{item}</span>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-48">
          <ContextMenuItem onSelect={() => toggleKept(id)}>
            <PinOffIcon aria-hidden="true" />
            Remove from dock
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return (
    <TabSwitcher
      order={entriesByRecency(ws)}
      active={ws.active}
      onSelect={(id) => act((w) => selectEntry(w, id))}
      row={switcherRow}
    >
      <div className="flex h-full min-w-0 flex-1 items-center gap-1">
        <div
          role="group"
          aria-label="Apps"
          data-drop-end={dropBefore === 'end' || undefined}
          className="data-drop-end:after:bg-primary no-scrollbar supports-[animation-timeline:scroll()]:scroll-fade-x relative flex h-full min-w-0 shrink items-center gap-1 overflow-x-auto overflow-y-hidden data-drop-end:after:absolute data-drop-end:after:inset-y-1.5 data-drop-end:after:end-0 data-drop-end:after:w-0.5 data-drop-end:after:rounded-full"
          onDragOver={(event) => {
            const before = dockDrop(event)
            if (before !== dropBefore) setDropBefore(before)
            if (before === null) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
          }}
          onDragLeave={(event) => {
            const to = event.relatedTarget
            if (!(to instanceof Node) || !event.currentTarget.contains(to)) setDropBefore(null)
          }}
          onDrop={(event) => {
            const before = dockDrop(event)
            const key = event.dataTransfer.getData(TAB_MIME) || dragged
            const app = event.dataTransfer.types.includes(APP_MIME)
            setDropBefore(null)
            setDrag(null)
            if (before === null || key === null) return
            event.preventDefault()
            act((w) => dropped(w, key, before, app))
          }}
        >
          {apps.map(({ id, group }) =>
            group === null
              ? place(id, false)
              : ws.active !== null && group.members.includes(ws.active)
                ? frontApp(group)
                : appChip(group),
          )}
        </div>
        {shortcuts.length > 0 ? (
          <>
            <span aria-hidden="true" className="bg-border mx-1 h-5 w-px shrink-0" />
            {shortcuts.map((key) => place(key, true))}
          </>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="New tab" onClick={onNewTab}>
              <PlusIcon aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">New tab</TooltipContent>
        </Tooltip>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Tab options">
              <EllipsisVerticalIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-56">
            <DropdownMenuItem
              disabled={ws.active === null || (split !== null && split.views.length >= MAX_SPLIT)}
              onSelect={() => act(splitActive)}
            >
              <Columns2Icon aria-hidden="true" />
              Split view
              <DropdownMenuShortcut>⌘\</DropdownMenuShortcut>
            </DropdownMenuItem>
            {split !== null ? (
              <DropdownMenuItem onSelect={() => act((w) => separate(w, split.id))}>
                <UngroupIcon aria-hidden="true" />
                Separate
                <DropdownMenuShortcut>⇧⌘\</DropdownMenuShortcut>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => act(reopenClosed)}>
              <RotateCcwIcon aria-hidden="true" />
              Reopen closed tab
              <DropdownMenuShortcut>⇧⌘T</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={count === 0} onSelect={() => close(closeAllTabs)}>
              <XIcon aria-hidden="true" />
              Close all tabs
              <DropdownMenuShortcut>⌥⌘W</DropdownMenuShortcut>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TabSwitcher>
  )
}

/** A split's pill inside: each member's mark and title, side by side and
 *  truncating evenly, a hairline between them. With the split active, the
 *  focused member's title has the full weight. */
function SplitMembers({
  members,
  focused,
  drag,
}: {
  members: HeaderTab[]
  focused: string | null
  drag?: (key: string) => object
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {members.map((member, at) => (
        <Fragment key={member.id}>
          {at > 0 ? <span aria-hidden="true" className="bg-border h-4 w-px shrink-0" /> : null}
          <span
            data-member={member.id}
            {...(drag ? drag(member.id) : {})}
            className={cn(
              'flex min-w-0 flex-1 basis-0 items-center gap-1.5 motion-respond',
              focused !== null && focused !== member.id && 'text-muted-foreground',
            )}
          >
            <TabMark tab={member} />
            <span className="truncate">{member.title}</span>
          </span>
        </Fragment>
      ))}
    </span>
  )
}

/** An entry's right-click menu. */
function EntryMenu({
  tab,
  split,
  member,
  onMoveOut,
  onReplace,
  onCloseMember,
  only,
  onOpenInSplit,
  onSeparate,
  onClose,
  onCloseOthers,
  onReopen,
}: {
  /** The entry's key when it is a tab, null for a split. */
  tab: string | null
  split: ShellSplit | null
  /** The right-clicked member of a split's pill, if any. */
  member: HeaderTab | null
  onMoveOut: (key: string) => void
  onReplace: (key: string) => void
  onCloseMember: (key: string) => void
  only: boolean
  onOpenInSplit: () => void
  onSeparate: () => void
  onClose: () => void
  onCloseOthers: () => void
  onReopen: () => void
}) {
  return (
    <ContextMenuContent className="w-56">
      {member !== null ? (
        <>
          <ContextMenuLabel className="text-muted-foreground truncate text-xs font-normal">
            {member.title}
          </ContextMenuLabel>
          <ContextMenuItem onSelect={() => onMoveOut(member.id)}>
            <PanelRightCloseIcon aria-hidden="true" />
            Move out of split
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onReplace(member.id)}>
            <PlusIcon aria-hidden="true" />
            Replace with New tab
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onCloseMember(member.id)}>
            <XIcon aria-hidden="true" />
            Close {member.title}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </>
      ) : null}
      {split === null ? (
        <ContextMenuItem onSelect={onOpenInSplit}>
          <SquareSplitHorizontalIcon aria-hidden="true" />
          Open in split view
        </ContextMenuItem>
      ) : (
        <ContextMenuItem onSelect={onSeparate}>
          <UngroupIcon aria-hidden="true" />
          Separate
          <ContextMenuShortcut>⇧⌘\</ContextMenuShortcut>
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      {/* The tab itself, or the member of the pill that was pressed. */}
      {(member?.id ?? tab) === null ? null : <TabPlaceItems tab={(member?.id ?? tab)!} />}
      <ContextMenuItem onSelect={onClose}>
        <XIcon aria-hidden="true" />
        Close
      </ContextMenuItem>
      <ContextMenuItem disabled={only} onSelect={onCloseOthers}>
        Close others
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onReopen}>
        <RotateCcwIcon aria-hidden="true" />
        Reopen closed tab
        <ContextMenuShortcut>⇧⌘T</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  )
}

/** An item's state as a dot: what a session is doing, or that a document
 *  changed while another was in front. Said in the item's own label, so
 *  hidden from the reader here. */
function StatusDot({
  status,
  className,
}: {
  status: NonNullable<HeaderTab['status']>
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[status], className)}
    />
  )
}

/** A tab's mark, with its state as a dot on its corner (`dot`). */
export function TabMark({ tab, dot = true }: { tab: HeaderTab; dot?: boolean }) {
  const Glyph = tab.icon ?? FileTextIcon
  return (
    <span className="relative flex shrink-0 items-center">
      {tab.mark ?? <Glyph aria-hidden={true} />}
      {dot && tab.status !== undefined ? (
        <StatusDot
          status={tab.status}
          className="ring-background absolute -end-0.5 -top-0.5 ring-2"
        />
      ) : null}
    </span>
  )
}
