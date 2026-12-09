'use client'

import type { EntryCloseRequest } from '@/state/shell-close'
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import {
  CheckIcon,
  CircleAlertIcon,
  EllipsisVerticalIcon,
  FileTextIcon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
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
import { Tabs, TabsEntry, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ContextMenuActions } from '@/composites/menu-actions'
import { cn } from '@/lib/cn'
import { isMac } from '@/lib/platform'
import type { IconGlyph } from '@/lib/icon-glyph'
import {
  canStartConversationAtom,
  startSessionLabel,
  startSessionWithFilesAtom,
} from '@/state/agents-slots'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { useFrontPageMenu } from './use-front-page'
import { tabContextFile } from '@/state/tab-descriptor'
import { openingBeside } from '@/state/alt-open'
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'
import {
  activeSplit,
  tabIsOpen,
  combineOnStrip,
  dropOnStrip,
  entriesByRecency,
  entryId,
  focusMember,
  isSplit,
  isSticky,
  setSticky,
  isViewKey,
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

import { useTabLook } from './tab-look'
import { TabSwitcher, TabSwitcherButton, type SwitcherRow } from './tab-switcher'
import { TAB_MIME, stripDropZone, tabDragAtom, useTabDragSource } from './use-tab-drag'

export type HeaderTab = {
  id: string
  title: string
  /** A view's own glyph (Settings' cog); a page when absent. */
  icon?: IconGlyph
  /** Drawn in place of the glyph: a session's Claude mark or Holi face. */
  mark?: ReactNode
  /** A session's state, or a document's Updated: a badge on a tab, a dot
   *  on a split member's mark. */
  status?: 'working' | 'needs-you' | 'done' | 'updated'
}

const STATUS_WORDS: Record<NonNullable<HeaderTab['status']>, string> = {
  working: 'working',
  'needs-you': 'needs you',
  done: 'done, unread',
  updated: 'changed since you last looked',
}

function spoken(tab: HeaderTab): string {
  return tab.status === undefined ? tab.title : `${tab.title}, ${STATUS_WORDS[tab.status]}`
}

/**
 * The one tab strip (docs/features/tabs-panes.md), in the title band always,
 * after Arc's: every entry, a split view among them as one pill holding its
 * members' marks and titles side by side. Clicking the pill selects the
 * split; clicking a member in it selects the split focused on that member.
 * Entries drag along the strip to reorder and onto the content to split
 * (`split-view.tsx`), and a split member's header drags here to leave its
 * split. On the phone's one column nothing drags.
 */
export function TabStrip({
  onNewTab,
  onCloseRequest,
  draggable = true,
}: {
  /** +, as the shell opens a New tab (or the Agents home). */
  onNewTab: () => void
  onCloseRequest: (request: EntryCloseRequest) => void
  draggable?: boolean
}) {
  const [ws, setWs] = useAtom(shellWorkspaceAtom)
  const store = useStore()
  const look = useTabLook()
  const dragSource = useTabDragSource()
  const drag = useAtomValue(tabDragAtom)
  const dragged = drag?.key ?? null
  const dragVault = drag?.vault ?? null
  const dragWasOpen = drag?.wasOpen ?? false
  const remote = useAtomValue(activeRemoteAtom)
  const vaultRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const setDrag = useSetAtom(tabDragAtom)
  const canStartSession = useAtomValue(canStartConversationAtom)
  const startSession = useSetAtom(startSessionWithFilesAtom)
  const stripGeometry = useRef<{
    list: HTMLElement
    scrollLeft: number
    lastScrollLeft: number
    intendedScrollLeft: number
    workspace: ShellWorkspace
    vaultRevision: number
    rects: Map<string, DOMRect>
  } | null>(null)
  const [preview, setPreview] = useState<{
    target: string | null
    index: number
    next: ShellWorkspace
    drag: NonNullable<typeof drag>
    workspace: ShellWorkspace
  } | null>(null)
  const previewCurrent =
    preview !== null &&
    preview.drag === drag &&
    preview.workspace === ws &&
    dragVault === remote &&
    drag?.vaultRevision === vaultRevision
  const displayed = previewCurrent ? preview : null
  const dropAt = displayed?.target === null ? displayed.index : null
  const clearPreview = useCallback(() => {
    if (displayed === null) stripGeometry.current = null
    setPreview(null)
  }, [displayed])
  useLayoutEffect(() => {
    const geometry = stripGeometry.current
    if (geometry === null) return
    if (geometry.workspace === ws && geometry.vaultRevision === vaultRevision) {
      // Layout, not pointer movement, may clamp the viewport. Restore its
      // intended offset when room returns, and start the next scroll delta
      // from the post-projection position rather than counting that clamp.
      geometry.list.scrollLeft = geometry.intendedScrollLeft
      geometry.lastScrollLeft = geometry.list.scrollLeft
    }
    if (displayed === null) stripGeometry.current = null
  }, [displayed, ws, vaultRevision, drag])
  /** The member of a split's pill that was right-clicked, whose own
   *  actions its menu offers: a member has no header of its own. */
  const [menuMember, setMenuMember] = useState<string | null>(null)
  const [shortcutModifierHeld, setShortcutModifierHeld] = useState(false)
  /** Radix also changes the controlled value on pointer press and focus.
   *  Only keyboard interaction may select before the click handler. */
  const keyboardNavigation = useRef(false)
  useEffect(() => {
    const modifierHeld = (event: KeyboardEvent) => (isMac() ? event.metaKey : event.ctrlKey)
    const updateModifier = (event: KeyboardEvent) => setShortcutModifierHeld(modifierHeld(event))
    const clearModifier = () => setShortcutModifierHeld(false)
    const visibilityChanged = () => {
      if (document.visibilityState !== 'visible') clearModifier()
    }
    window.addEventListener('keydown', updateModifier, true)
    window.addEventListener('keyup', updateModifier, true)
    window.addEventListener('blur', clearModifier)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      window.removeEventListener('keydown', updateModifier, true)
      window.removeEventListener('keyup', updateModifier, true)
      window.removeEventListener('blur', clearModifier)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [])
  useEffect(() => {
    const clearKeyboardNavigation = () => {
      keyboardNavigation.current = false
    }
    window.addEventListener('keyup', clearKeyboardNavigation, true)
    window.addEventListener('blur', clearKeyboardNavigation)
    return () => {
      window.removeEventListener('keyup', clearKeyboardNavigation, true)
      window.removeEventListener('blur', clearKeyboardNavigation)
    }
  }, [])
  /** A member's part of the pill drags that member alone (out to the
   *  strip, onto another view), not the whole split. */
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
  const menuContext = useRef<{ remote: string | null; workspace: ShellWorkspace } | null>(null)
  const captureMenu = (open: boolean) => {
    if (open) menuContext.current = { remote, workspace: ws }
  }
  const menuCurrent = () =>
    menuContext.current?.remote === store.get(activeRemoteAtom) &&
    menuContext.current?.workspace === store.get(shellWorkspaceAtom)
  const menuAct = (change: (w: ShellWorkspace) => ShellWorkspace) => {
    if (menuCurrent()) setWs(change)
  }
  const menuClose = (request: EntryCloseRequest) => {
    if (menuCurrent()) onCloseRequest(request)
  }
  const current = () =>
    store.get(activeRemoteAtom) === remote && store.get(shellWorkspaceAtom) === ws
  const act = (change: (w: ShellWorkspace) => ShellWorkspace) => {
    if (current()) setWs(change)
  }
  const requestClose = (request: EntryCloseRequest) => {
    if (current()) onCloseRequest(request)
  }
  const split = activeSplit(ws)
  const count = ws.entries.length
  /** Whether the strip holds more tabs than it shows, which is when it says
   *  how many there are. */
  const listRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    if (
      dragged !== null &&
      (dragVault !== remote ||
        drag?.vaultRevision !== vaultRevision ||
        (dragWasOpen && !tabIsOpen(ws, dragged)))
    ) {
      setDrag(null)
    }
    setPreview(null)
    stripGeometry.current = null
  }, [drag, remote, vaultRevision, ws, dragVault, dragWasOpen, dragged, setDrag])

  useEffect(() => {
    window.addEventListener('resize', clearPreview)
    return () => window.removeEventListener('resize', clearPreview)
  }, [clearPreview])

  useEffect(() => {
    const list = listRef.current
    if (list === null) return
    // The list and each entry: a window resize, or an entry turning into a
    // wider split. A newly observed element reports at once, so the first
    // measure needs no call of its own.
    const observer = new ResizeObserver(() => setOverflowing(list.scrollWidth > list.clientWidth))
    observer.observe(list)
    for (const child of list.children) observer.observe(child)
    return () => observer.disconnect()
  }, [ws.entries])

  /** The rendered gesture may outlive its workspace or drag ownership until
   *  React commits. Read the store at event time before allowing its operation. */
  function gestureContextCurrent(): boolean {
    return (
      store.get(activeRemoteAtom) === remote &&
      store.get(shellWorkspaceAtom) === ws &&
      store.get(tabDragAtom) === drag &&
      drag?.vaultRevision === store.get(activeRemoteRevisionValueAtom)
    )
  }

  /** Capture the resting slots before presentation moves them. Scrolling
   *  translates these same zones; hover never measures a displaced entry. */
  function stripDrop(event: DragEvent<HTMLElement>): typeof preview {
    if (!draggable || !event.dataTransfer.types.includes(TAB_MIME)) return null
    if (!gestureContextCurrent() || drag === null || drag.vault !== remote) return null
    if (!tabIsOpen(ws, drag.key) && (drag.wasOpen || !isViewKey(drag.key))) return null
    const list = event.currentTarget
    let geometry = stripGeometry.current
    if (geometry === null) {
      geometry = {
        list,
        scrollLeft: list.scrollLeft,
        lastScrollLeft: list.scrollLeft,
        intendedScrollLeft: list.scrollLeft,
        workspace: ws,
        vaultRevision,
        rects: new Map(
          [...list.querySelectorAll<HTMLElement>('[data-entry-id]')].map((item) => [
            item.dataset.entryId!,
            item.getBoundingClientRect(),
          ]),
        ),
      }
      stripGeometry.current = geometry
    }
    const actualScroll = list.scrollLeft
    geometry.intendedScrollLeft += actualScroll - geometry.lastScrollLeft
    geometry.lastScrollLeft = actualScroll
    const x = event.clientX + geometry.intendedScrollLeft - geometry.scrollLeft
    const slots = [...geometry.rects]
    const at = slots.findIndex(([, rect]) => x < rect.left + rect.width / 2)
    const index = at < 0 ? slots.length : at
    const hit = slots.find(([, rect]) => x >= rect.left && x <= rect.right)
    if (hit !== undefined) {
      const [target, rect] = hit
      if (stripDropZone(rect.width > 0 ? (x - rect.left) / rect.width : 0) === 'combine') {
        if (displayed?.target === target) return displayed
        const next = combineOnStrip(ws, drag.key, target)
        if (next !== ws) return { target, index, next, drag, workspace: ws }
      }
    }
    if (displayed?.target === null && displayed.index === index) return displayed
    const next = dropOnStrip(ws, drag.key, index)
    return next === ws ? null : { target: null, index, next, drag, workspace: ws }
  }

  /** Keep every original DOM subtree in place while projecting the result.
   *  A detached member can collapse its original group to one remaining view. */
  const projection = ws.entries.map((entry) => {
    if (displayed === null) return { entry, order: undefined }
    const id = entryId(entry)
    let next = displayed.next.entries.find((candidate) => entryId(candidate) === id)
    if (displayed.target === id) {
      next = displayed.next.entries.find(
        (candidate) => entryId(candidate) === displayed.next.active,
      )
    } else if (next === undefined && isSplit(entry) && entry.views.includes(displayed.drag.key)) {
      next = displayed.next.entries.find(
        (candidate) =>
          typeof candidate === 'string' &&
          entry.views.includes(candidate) &&
          candidate !== displayed.drag.key,
      )
    }
    return {
      entry: next,
      order: next === undefined ? undefined : displayed.next.entries.indexOf(next),
    }
  })
  const newcomers =
    displayed?.next.entries.filter((entry) => !projection.some((item) => item.entry === entry)) ??
    []

  /** An entry as the tab switcher lists it: a tab's mark and title, a
   *  split's members side by side, as in the strip. */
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

  return (
    <TabSwitcher
      order={entriesByRecency(ws)}
      active={ws.active}
      onSelect={(id) => act((w) => selectEntry(w, id))}
      row={switcherRow}
    >
      {/* A row, not a landmark: the title band holds it on desktop, the mobile
        column's header on phones. */}
      <div
        data-slot="site-header"
        className="group/strip flex h-full min-w-0 flex-1 items-center gap-2 px-2"
      >
        <Tabs
          value={ws.active ?? ''}
          onValueChange={(id) => {
            if (keyboardNavigation.current) act((w) => selectEntry(w, id))
          }}
          className="min-w-0 flex-1 items-center data-horizontal:flex-row"
        >
          {count > 0 ? (
            <TabsList
              ref={listRef}
              variant="line"
              aria-label="Tabs"
              onKeyDownCapture={() => {
                keyboardNavigation.current = true
              }}
              onPointerDownCapture={() => {
                keyboardNavigation.current = false
              }}
              // No bar: the app's would take 10px of the strip's height. It
              // still scrolls, and the tab count says when it holds more.
              className="no-scrollbar min-w-0 flex-1 justify-start overflow-x-auto group-data-horizontal/tabs:h-9"
              onDragOver={(event) => {
                const next = stripDrop(event)
                setPreview(next)
                if (next === null) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
              }}
              onDragLeave={(event) => {
                const to = event.relatedTarget
                if (to instanceof Node && event.currentTarget.contains(to)) return
                // Preview layout can move a child out from under the pointer;
                // its dragleave is not a departure from the strip itself.
                const rect = event.currentTarget.getBoundingClientRect()
                if (
                  rect.width > 0 &&
                  event.clientX >= rect.left &&
                  event.clientX < rect.right &&
                  event.clientY >= rect.top &&
                  event.clientY < rect.bottom
                )
                  return
                clearPreview()
              }}
              onDrop={(event) => {
                const key = event.dataTransfer.getData(TAB_MIME)
                const valid =
                  gestureContextCurrent() &&
                  displayed !== null &&
                  event.dataTransfer.types.includes(TAB_MIME) &&
                  key === displayed.drag.key
                clearPreview()
                setDrag(null)
                if (!valid || displayed === null) return
                event.preventDefault()
                act(() => displayed.next)
              }}
            >
              {ws.entries.map((entry, index) => {
                const shortcutNumber =
                  count <= 8 ? index + 1 : index < 8 ? index + 1 : index === count - 1 ? 9 : null
                const id = entryId(entry)
                const projected = projection[index]!
                const presented = projected.entry ?? entry
                const sticky = isSticky(displayed?.next ?? ws, entryId(presented))
                const members = isSplit(entry) ? entry.views.map(look) : null
                const tab = members === null ? look(id) : null
                const targetPreview = displayed?.target === id
                const changed = projected.entry !== undefined && presented !== entry
                const previewMembers =
                  changed && isSplit(presented) ? presented.views.map(look) : null
                const previewTab = changed && typeof presented === 'string' ? look(presented) : null
                // A session from the menu: the right-clicked member of a
                // split, else every file the entry shows.
                const menuFiles = (
                  isSplit(entry)
                    ? menuMember !== null && entry.views.includes(menuMember)
                      ? [menuMember]
                      : entry.views
                    : [id]
                ).flatMap((key) => tabContextFile(key) ?? [])
                const label = isSplit(presented)
                  ? `Split view: ${presented.views.map((key) => spoken(look(key))).join(', ')}`
                  : spoken(look(presented))
                return (
                  <ContextMenu key={id} onOpenChange={captureMenu}>
                    <ContextMenuTrigger asChild>
                      {/* The close button is the trigger's sibling: a button
                        cannot hold another button. */}
                      <TabsEntry
                        size={
                          sticky
                            ? isSplit(presented)
                              ? 'sticky-group'
                              : 'sticky'
                            : isSplit(presented)
                              ? presented.views.length > 2
                                ? 'tab-wide'
                                : 'tab-group'
                              : 'tab'
                        }
                        data-entry-id={id}
                        presentationOrder={projected.order}
                        presentation={projected.entry === undefined ? 'removed' : 'normal'}
                        data-combine-preview={targetPreview || undefined}
                        aria-description={targetPreview ? 'Split preview' : undefined}
                        data-tab-key={tab === null ? undefined : id}
                        data-drop-before={dropAt === index || undefined}
                        data-drop-after={(dropAt === count && index === count - 1) || undefined}
                        {...(draggable ? dragSource(id) : {})}
                        onContextMenu={(event) =>
                          setMenuMember(
                            (event.target as HTMLElement)
                              .closest<HTMLElement>('[data-member]')
                              ?.getAttribute('data-member') ?? null,
                          )
                        }
                      >
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <TabsTrigger
                              value={id}
                              data-combine-preview={targetPreview || undefined}
                              aria-label={label}
                              aria-description={sticky ? 'Sticky tab' : undefined}
                              onClick={(event) => {
                                const member = (event.target as HTMLElement)
                                  .closest<HTMLElement>('[data-member]')
                                  ?.getAttribute('data-member')
                                const key = member ?? id
                                const wholeGroup = ws.entries.some(
                                  (candidate) => isSplit(candidate) && candidate.id === id,
                                )
                                // A primary-modifier click opens the clicked view
                                // beside the active one rather than selecting it.
                                if (event.altKey) openingBeside()
                                if (
                                  !event.shiftKey &&
                                  (event.metaKey || event.ctrlKey || event.altKey)
                                ) {
                                  event.preventDefault()
                                  event.stopPropagation()
                                  if ((wholeGroup && member === null) || !isViewKey(key)) {
                                    const sourceGroup = entry as ShellSplit
                                    if (ws.active !== sourceGroup.id) {
                                      act(() => combineOnStrip(ws, sourceGroup.id, ws.active ?? ''))
                                    }
                                  } else {
                                    act((w) => openInSplit(w, key))
                                  }
                                  return
                                }
                                if (member) act((w) => focusMember(w, id, member))
                                else if (ws.active !== id) act((w) => selectEntry(w, id))
                              }}
                              variant={sticky ? 'sticky' : 'tab'}
                            >
                              {/* Transparent, not invisible: Chromium must keep the same native drag target. */}
                              <span className="relative flex min-w-0 flex-1 items-center gap-2">
                                {shortcutModifierHeld && shortcutNumber !== null ? (
                                  <Kbd
                                    aria-hidden="true"
                                    className="absolute bottom-0 start-1/2 z-10 -translate-x-1/2"
                                  >
                                    {shortcutNumber}
                                  </Kbd>
                                ) : null}
                                <span
                                  className={cn(
                                    'flex min-w-0 flex-1 items-center gap-2',
                                    changed && 'opacity-0',
                                    changed && sticky && 'absolute inset-0',
                                  )}
                                >
                                  {tab !== null ? (
                                    <>
                                      <TabMark tab={tab} dot={sticky} />
                                      <span hidden={sticky} className="truncate">
                                        {tab.title}
                                      </span>
                                      {!sticky && tab.status !== undefined ? (
                                        <TabStatus status={tab.status} />
                                      ) : null}
                                    </>
                                  ) : (
                                    <SplitMembers
                                      drag={draggable ? memberDrag : undefined}
                                      members={members!}
                                      compact={sticky}
                                      focused={
                                        split?.id === id ? (entry as ShellSplit).focused : null
                                      }
                                    />
                                  )}
                                </span>
                                {previewMembers !== null || previewTab !== null ? (
                                  <span
                                    aria-hidden="true"
                                    className={cn(
                                      'pointer-events-none flex min-w-0 items-center gap-2',
                                      sticky ? 'relative' : 'absolute inset-0',
                                    )}
                                  >
                                    {previewMembers !== null ? (
                                      <SplitMembers
                                        members={previewMembers}
                                        focused={null}
                                        compact={sticky}
                                      />
                                    ) : (
                                      <>
                                        <TabMark tab={previewTab!} dot={sticky} />
                                        <span hidden={sticky} className="truncate">
                                          {previewTab!.title}
                                        </span>
                                      </>
                                    )}
                                  </span>
                                ) : null}
                              </span>
                            </TabsTrigger>
                          </TooltipTrigger>
                          <TooltipContent>
                            {label}
                            {sticky ? ', sticky' : ''}
                          </TooltipContent>
                        </Tooltip>
                        {/* Shown on hover and keyboard focus, and always on the tab
                          in front unless its status badge holds the place. */}
                        {!sticky ? (
                          <span
                            className={cn(
                              'absolute end-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/tab:opacity-100 has-focus-visible:opacity-100',
                              tab?.status === undefined && 'group-has-data-active/tab:opacity-100',
                            )}
                          >
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={tab !== null ? `Close ${tab.title}` : 'Close split view'}
                              onClick={() => requestClose({ kind: 'entry', id })}
                            >
                              <XIcon aria-hidden="true" />
                            </Button>
                          </span>
                        ) : null}
                      </TabsEntry>
                    </ContextMenuTrigger>
                    <EntryMenu
                      view={
                        menuMember !== null && isSplit(entry) && entry.views.includes(menuMember)
                          ? menuMember
                          : id
                      }
                      split={isSplit(entry) ? entry : null}
                      member={
                        isSplit(entry) && menuMember !== null && entry.views.includes(menuMember)
                          ? (members!.find((m) => m.id === menuMember) ?? null)
                          : null
                      }
                      onMoveOut={(key) => menuAct((w) => moveOut(w, key))}
                      onReplace={(key) => menuAct((w) => replaceWithNew(w, key))}
                      onCloseMember={(key) =>
                        menuClose({ kind: 'member', id: key, explicit: true })
                      }
                      sticky={isSticky(
                        ws,
                        menuMember !== null && isSplit(entry) && entry.views.includes(menuMember)
                          ? menuMember
                          : id,
                      )}
                      onSticky={() => {
                        const key =
                          menuMember !== null && isSplit(entry) && entry.views.includes(menuMember)
                            ? menuMember
                            : id
                        menuAct((w) => setSticky(w, key, !isSticky(w, key)))
                      }}
                      last={index === count - 1}
                      only={count < 2}
                      onOpenInSplit={() => menuAct((w) => openInSplit(w, id))}
                      onSeparate={() => menuAct((w) => separate(w, id))}
                      onClose={() => menuClose({ kind: 'entry', id, explicit: true })}
                      onCloseOthers={() => menuClose({ kind: 'others', id })}
                      onCloseRight={() => menuClose({ kind: 'right', id })}
                      onReopen={() => menuAct(reopenClosed)}
                      sessionCount={canStartSession ? menuFiles.length : 0}
                      onStartSession={() => {
                        if (menuCurrent()) void startSession(menuFiles)
                      }}
                    />
                  </ContextMenu>
                )
              })}
              {newcomers.map((entry) => {
                const key = entryId(entry)
                const sticky = isSticky(displayed!.next, key)
                return (
                  <TabsEntry
                    key={`preview:${key}`}
                    aria-hidden="true"
                    presentation="ghost"
                    size={sticky ? 'sticky' : 'tab'}
                    presentationOrder={displayed!.next.entries.indexOf(entry)}
                  >
                    {isSplit(entry) ? (
                      <SplitMembers members={entry.views.map(look)} focused={null} />
                    ) : (
                      <>
                        <TabMark tab={look(entry)} dot={sticky} />
                        <span hidden={sticky} className="truncate">
                          {look(entry).title}
                        </span>
                      </>
                    )}
                  </TabsEntry>
                )
              })}
            </TabsList>
          ) : null}
          {count > 0 && overflowing ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <TabSwitcherButton variant="quiet" size="xs">
                  {count === 1 ? '1 tab' : `${count} tabs`}
                </TabSwitcherButton>
              </TooltipTrigger>
              <TooltipContent>Switch tab (⌃Tab)</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="New tab" onClick={onNewTab}>
                <PlusIcon aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>New tab</TooltipContent>
          </Tooltip>
        </Tabs>

        <DropdownMenu onOpenChange={captureMenu}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Tab options">
              <EllipsisVerticalIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem
              disabled={ws.active === null || (split !== null && split.views.length >= MAX_SPLIT)}
              onSelect={() => menuAct(splitActive)}
            >
              Split view
              <DropdownMenuShortcut>⌘\</DropdownMenuShortcut>
            </DropdownMenuItem>
            {split !== null ? (
              <DropdownMenuItem onSelect={() => menuAct((w) => separate(w, split.id))}>
                Separate
                <DropdownMenuShortcut>⇧⌘\</DropdownMenuShortcut>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => menuAct(reopenClosed)}>
              Reopen closed tab
              <DropdownMenuShortcut>⇧⌘T</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={count === 0} onSelect={() => menuClose({ kind: 'all' })}>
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
  compact = false,
}: {
  members: HeaderTab[]
  focused: string | null
  compact?: boolean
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
            <span hidden={compact} className="truncate">
              {member.title}
            </span>
          </span>
        </Fragment>
      ))}
    </span>
  )
}

/** A strip entry's right-click menu. */
function EntryMenu({
  view,
  split,
  member,
  onMoveOut,
  sticky,
  onSticky,
  onReplace,
  onCloseMember,
  last,
  only,
  onOpenInSplit,
  onSeparate,
  onClose,
  onCloseOthers,
  onCloseRight,
  onReopen,
  sessionCount,
  onStartSession,
}: {
  /** The view the menu is about: the tab, or the right-clicked member. */
  view: string
  split: ShellSplit | null
  /** The right-clicked member of a split's pill, if any. */
  member: HeaderTab | null
  sticky: boolean
  onSticky: () => void
  onMoveOut: (key: string) => void
  onReplace: (key: string) => void
  onCloseMember: (key: string) => void
  last: boolean
  only: boolean
  onOpenInSplit: () => void
  onSeparate: () => void
  onClose: () => void
  onCloseOthers: () => void
  onCloseRight: () => void
  onReopen: () => void
  /** How many files Start session takes as its context; 0 hides it. */
  sessionCount: number
  onStartSession: () => void
}) {
  const frontPage = useFrontPageMenu(view)
  return (
    <ContextMenuContent className="w-56">
      <ContextMenuItem onSelect={onSticky}>
        {sticky ? 'Make non-sticky' : 'Make sticky'}
      </ContextMenuItem>
      {frontPage !== null ? <ContextMenuActions actions={[frontPage]} /> : null}
      <ContextMenuSeparator />
      {member !== null ? (
        <>
          <ContextMenuLabel className="type-caption truncate font-normal">
            {member.title}
          </ContextMenuLabel>
          <ContextMenuItem onSelect={() => onMoveOut(member.id)}>Move out of split</ContextMenuItem>
          <ContextMenuItem onSelect={() => onReplace(member.id)}>
            Replace with New tab
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onCloseMember(member.id)}>
            Close {member.title}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </>
      ) : null}
      {split === null ? (
        <ContextMenuItem onSelect={onOpenInSplit}>Open in split view</ContextMenuItem>
      ) : (
        <ContextMenuItem onSelect={onSeparate}>
          Separate
          <ContextMenuShortcut>⇧⌘\</ContextMenuShortcut>
        </ContextMenuItem>
      )}
      <ContextMenuSeparator />
      {sessionCount > 0 ? (
        <>
          <ContextMenuItem onSelect={onStartSession}>
            {startSessionLabel(sessionCount)}
          </ContextMenuItem>
          <ContextMenuSeparator />
        </>
      ) : null}
      <ContextMenuItem onSelect={onClose}>Close</ContextMenuItem>
      <ContextMenuItem disabled={only} onSelect={onCloseOthers}>
        Close others
      </ContextMenuItem>
      <ContextMenuItem disabled={last} onSelect={onCloseRight}>
        Close tabs to the right
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={onReopen}>
        Reopen closed tab
        <ContextMenuShortcut>⇧⌘T</ContextMenuShortcut>
      </ContextMenuItem>
    </ContextMenuContent>
  )
}

/** A tab's state, at its end: what a session is doing, or that a document
 *  changed while another tab was in front. Said in the tab's own label, so
 *  hidden from the reader here. */
const TAB_STATUS = {
  working: { variant: 'info', label: 'Working' },
  'needs-you': { variant: 'warning', label: 'Needs you' },
  done: { variant: 'success', label: 'Done' },
  updated: { variant: 'default', label: 'Updated' },
} as const

function TabStatus({ status }: { status: NonNullable<HeaderTab['status']> }) {
  const { variant, label } = TAB_STATUS[status]
  return (
    <span className="ms-auto group-hover/tab:opacity-0 group-has-[button:focus-visible]/tab:opacity-0">
      <Badge aria-hidden="true" variant={variant} data-tab-status={status}>
        {status === 'working' ? (
          <Spinner className="size-3" />
        ) : status === 'needs-you' ? (
          <CircleAlertIcon />
        ) : status === 'done' ? (
          <CheckIcon />
        ) : (
          <PencilIcon />
        )}
        {label}
      </Badge>
    </span>
  )
}

/** A tab's mark, with its state as a dot on its corner where there is no
 *  room for its badge (`dot`: a split's members, a dragged view's label). */
export function TabMark({ tab, dot = true }: { tab: HeaderTab; dot?: boolean }) {
  const Glyph = tab.icon ?? FileTextIcon
  return (
    <span className="relative flex shrink-0 items-center">
      {tab.mark ?? <Glyph aria-hidden={true} />}
      {dot && tab.status !== undefined ? (
        <span
          aria-hidden="true"
          data-tab-status={tab.status}
          className={cn(
            'ring-background absolute -end-0.5 -top-0.5 size-1.5 rounded-full ring-2',
            tab.status === 'working' && 'bg-info animate-pulse motion-reduce:animate-none',
            tab.status === 'needs-you' && 'bg-warning',
            tab.status === 'done' && 'bg-success',
            tab.status === 'updated' && 'bg-primary',
          )}
        />
      ) : null}
    </span>
  )
}
