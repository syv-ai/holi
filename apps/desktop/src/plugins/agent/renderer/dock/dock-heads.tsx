/**
 * The agents' chat heads, in the dock between the apps and the status tray
 * (docs/features/dock.md): one orb per open session, in the order they
 * opened. A head: one press opens its chat above the dock, two open it as a
 * tab, its right-click menu holds everything else, and dragged onto Archive,
 * which shows above the dock while it is dragged, it is archived, as a
 * finished conversation is cleared off a phone. Let go anywhere else and it
 * stays.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useRef, useState } from 'react'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { LiquidButton, LiquidCount } from '@/components/ui/liquid-metal'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow, usePluginSetting } from '@/plugin-api'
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
import { inOrder, shownHeads } from './heads'
import { subline } from './rows'
import {
  dockChatAtom,
  dockDeletingAtom,
  dockNoticeAtom,
  dockPanelAtom,
  headDragAtom,
  headOrderAtom,
} from './state'

/** How far a press moves before it is a drag. */
const DRAG_PX = 5

/** Whether a point is over the Archive target the dragged head can land on. */
function overArchive(x: number, y: number): boolean {
  return document
    .elementsFromPoint(x, y)
    .some((el) => el.closest('[data-slot="archive-target"]') !== null)
}

export function DockHeads(): React.JSX.Element | null {
  const enabled = usePluginSetting(AGENT_INFO, 'dock') !== false
  const rows = useAtomValue(openSessionRowsAtom)
  const order = useAtomValue(headOrderAtom)
  const setPanel = useSetAtom(dockPanelAtom)
  const setChat = useSetAtom(dockChatAtom)
  if (!enabled || rows.length === 0) return null
  const { shown, hidden } = shownHeads(inOrder(rows, order))
  return (
    <div data-slot="dock-heads" role="group" aria-label="Agents">
      {shown.map((row) => (
        <DockHead key={row.item.key} row={row} />
      ))}
      {hidden.length > 0 && (
        <LiquidButton
          aria-label={`${hidden.length} more: show them in History`}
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
    </div>
  )
}

function DockHead({ row }: { row: SessionRow }): React.JSX.Element {
  const { item, state } = row
  const sessions = useAtomValue(agentSessionsAtom)
  const [chat, setChat] = useAtom(dockChatAtom)
  const [drag, setDrag] = useAtom(headDragAtom)
  const setPanel = useSetAtom(dockPanelAtom)
  const setNotice = useSetAtom(dockNoticeAtom)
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
  const archive = () => {
    if (chatOpen) setChat(null)
    void closeRow(item)
  }
  const actions = useRowActions(row, {
    onRename: () => setRenaming(true),
    onDelete: () => setDeleting(row),
    onClose: archive,
  }).map((a) => (a.kind === 'item' && a.label === 'Close session' ? { ...a, label: 'Archive' } : a))
  const says = subline(row, now)

  const open = () => {
    setChat(null)
    void openRow(item)
  }
  const press = (el: HTMLElement) => {
    setPanel(null)
    setNotice(null)
    // A row with no agent session behind it (a Holi's run that is only its
    // owner's) has no conversation to show in a chat: it opens as a tab.
    if (id === undefined) return open()
    const box = el.getBoundingClientRect()
    setChat((c) =>
      c?.kind === 'session' && c.id === id
        ? null
        : { kind: 'session', id, x: box.left + box.width / 2 },
    )
  }
  /** Follow a press until it lets go: past `DRAG_PX` it is a drag, which
   *  archives the session when it ends on Archive, and does nothing else. */
  const follow = (event: React.PointerEvent) => {
    if (event.button !== 0) return
    dragged.current = false
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (e: PointerEvent) => {
      if (!dragged.current && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_PX) return
      dragged.current = true
      setDrag({
        key: item.key,
        startX,
        x: e.clientX,
        y: e.clientY,
        overArchive: overArchive(e.clientX, e.clientY),
      })
    }
    const end = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      if (e.type === 'pointerup' && dragged.current && overArchive(e.clientX, e.clientY)) archive()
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
              data-slot="dock-head"
              data-session-key={item.key}
              data-job={id}
              data-dragging={drag?.key === item.key ? '' : undefined}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <LiquidButton
                    shape="round"
                    aria-label={`${item.title}, ${says}`}
                    aria-pressed={chatOpen}
                    aria-description="Press for its chat, twice to open it as a tab, drag onto Archive to archive it"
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
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent side="top" variant="flush" className="w-56">
        <RenameField row={row} onDone={() => setRenaming(false)} />
      </PopoverContent>
    </Popover>
  )
}
