/**
 * A space's agents, inside its pill in the dock (docs/features/dock.md): one
 * orb per open session that sits in the space. An orb: one press opens its
 * small chat above the dock, two open it as a tab, its right-click menu
 * holds everything else, and a drag moves it to another space. It never
 * rests anywhere but in a space: while one is dragged, every other space
 * shows the place it would land, and letting go elsewhere leaves it where
 * it was.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArrowRightLeftIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { LiquidButton, LiquidCount } from '@/components/ui/liquid-metal'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { spaceListAtom, useNow, usePluginSetting } from '@/plugin-api'
import { AGENT_INFO } from '../../info'
import { ContextMenuActions, RenameField, useRowActions } from '../sessions/session-card-menu'
import {
  closeSessionRowAtom,
  openSessionRowAtom,
  openSessionRowsAtom,
  type SessionRow,
} from '../state/session-list'
import { agentSessionsAtom } from '../state/sessions'
import { AgentOrb } from './agent-orb'
import { subline } from './rows'
import { assign, rowsIn, spaceMembersAtom, spaceOf } from './space-members'
import { dockChatAtom, dockDeletingAtom, dockPanelAtom, orbDragAtom } from './state'

/** How many orbs a space shows before the rest are a count. */
const SHOWN = 4
/** How far a press moves before it is a drag. */
const DRAG_PX = 5

/** The space whose pill is under a point, by the `data-space` core puts on
 *  each pill. */
function spaceAt(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint?.(x, y) ?? []) {
    const pill = el.closest<HTMLElement>('[data-space]')
    if (pill !== null) return pill.dataset.space ?? null
  }
  return null
}

export function SpaceAgents({ space }: { space: string }): React.JSX.Element | null {
  const enabled = usePluginSetting(AGENT_INFO, 'dock') !== false
  const rows = useAtomValue(openSessionRowsAtom)
  const members = useAtomValue(spaceMembersAtom)
  const spaces = useAtomValue(spaceListAtom).spaces
  const drag = useAtomValue(orbDragAtom)
  const setPanel = useSetAtom(dockPanelAtom)
  const setChat = useSetAtom(dockChatAtom)
  if (!enabled) return null
  const ids = spaces.map((s) => s.id)
  const mine = rowsIn(rows, (row) => row.item.key, members, ids, space)
  /** Where a dragged orb from another space would land. */
  const landing = drag !== null && spaceOf(members, drag.key, ids) !== space
  if (mine.length === 0 && !landing) return null
  const hidden = mine.slice(SHOWN)
  return (
    <div data-slot="space-agents" role="group" aria-label="Agents">
      {mine.slice(0, SHOWN).map((row) => (
        <SpaceOrb key={row.item.key} row={row} space={space} />
      ))}
      {hidden.length > 0 && (
        <LiquidButton
          aria-label={`${hidden.length} more here: show them in History`}
          onClick={() => {
            setChat(null)
            setPanel('history')
          }}
        >
          <LiquidCount alert={hidden.some((row) => row.state === 'needs-you')}>
            +{hidden.length}
          </LiquidCount>
        </LiquidButton>
      )}
      {landing && (
        <span
          data-slot="orb-landing"
          data-over={drag.over === space ? '' : undefined}
          aria-hidden="true"
        />
      )}
    </div>
  )
}

function SpaceOrb({ row, space }: { row: SessionRow; space: string }): React.JSX.Element {
  const { item, state } = row
  const sessions = useAtomValue(agentSessionsAtom)
  const spaces = useAtomValue(spaceListAtom).spaces
  const [chat, setChat] = useAtom(dockChatAtom)
  const [drag, setDrag] = useAtom(orbDragAtom)
  const setPanel = useSetAtom(dockPanelAtom)
  const setMembers = useSetAtom(spaceMembersAtom)
  const setDeleting = useSetAtom(dockDeletingAtom)
  const openRow = useSetAtom(openSessionRowAtom)
  const closeRow = useSetAtom(closeSessionRowAtom)
  const [renaming, setRenaming] = useState(false)
  /** Set when a press became a drag, so the click after it opens nothing. */
  const dragged = useRef(false)
  const now = useNow()

  const id = item.jobId
  const live = id !== undefined && sessions.some((session) => session.id === id)
  const chatOpen = chat?.kind === 'session' && chat.id === id
  const actions = useRowActions(row, {
    onRename: () => setRenaming(true),
    onDelete: () => setDeleting(row),
    onClose: () => {
      if (chatOpen) setChat(null)
      void closeRow(item)
    },
  }).map((a) => (a.kind === 'item' && a.label === 'Close session' ? { ...a, label: 'Archive' } : a))
  const others = spaces.filter((other) => other.id !== space)
  const says = subline(row, now)

  const open = () => {
    setChat(null)
    void openRow(item)
  }
  const press = (el: HTMLElement) => {
    setPanel(null)
    // A row with no session behind it (a past conversation left open) has
    // nothing to say in a chat: it opens as a tab.
    if (id === undefined || !live) return open()
    const box = el.getBoundingClientRect()
    setChat((c) =>
      c?.kind === 'session' && c.id === id
        ? null
        : { kind: 'session', id, x: box.left + box.width / 2 },
    )
  }
  /** Follow a press until it lets go: past `DRAG_PX` it is a drag, which
   *  ends in the space under the pointer, or nowhere. */
  const follow = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    dragged.current = false
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (e: PointerEvent) => {
      if (!dragged.current && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_PX) return
      dragged.current = true
      setDrag({ key: item.key, x: e.clientX, y: e.clientY, over: spaceAt(e.clientX, e.clientY) })
    }
    const end = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      const to = e.type === 'pointerup' && dragged.current ? spaceAt(e.clientX, e.clientY) : null
      if (to !== null) {
        setMembers((members) => assign(members, item.key, to))
        setChat(null)
      }
      setDrag(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  return (
    <Popover open={renaming} onOpenChange={(next) => !next && setRenaming(false)}>
      <ContextMenu>
        <PopoverAnchor asChild>
          <ContextMenuTrigger asChild>
            <span
              data-slot="space-orb"
              data-session-key={item.key}
              data-dragging={drag?.key === item.key ? '' : undefined}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <LiquidButton
                    shape="round"
                    aria-label={`${item.title}, ${says}`}
                    aria-pressed={chatOpen}
                    aria-description="Press for its chat, twice to open it as a tab"
                    onPointerDown={follow}
                    onClick={(event) => {
                      if (!dragged.current) press(event.currentTarget)
                    }}
                    onDoubleClick={() => {
                      if (!dragged.current) open()
                    }}
                  >
                    <AgentOrb seed={item.key} state={state} live={live} tint={item.by?.color} />
                  </LiquidButton>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {item.title}
                  <span className="text-background/70"> · {says}</span>
                </TooltipContent>
              </Tooltip>
            </span>
          </ContextMenuTrigger>
        </PopoverAnchor>
        <ContextMenuContent className="w-52" onCloseAutoFocus={(e) => e.preventDefault()}>
          <ContextMenuActions actions={actions} />
          {others.length > 0 && (
            <>
              <ContextMenuSeparator />
              <ContextMenuSub>
                <ContextMenuSubTrigger>
                  <ArrowRightLeftIcon aria-hidden="true" />
                  Move to space
                </ContextMenuSubTrigger>
                <ContextMenuSubContent className="w-44">
                  {others.map((other) => (
                    <ContextMenuItem
                      key={other.id}
                      onSelect={() => setMembers((members) => assign(members, item.key, other.id))}
                    >
                      {other.name}
                    </ContextMenuItem>
                  ))}
                </ContextMenuSubContent>
              </ContextMenuSub>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent side="top" variant="flush" className="w-56">
        <RenameField row={row} onDone={() => setRenaming(false)} />
      </PopoverContent>
    </Popover>
  )
}
