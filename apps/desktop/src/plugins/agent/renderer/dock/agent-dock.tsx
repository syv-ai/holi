/**
 * The agent dock: where the agents live. There is no Agents page; every open
 * session is a bubble over every tab (the agent's `floating`), in the bottom
 * right corner or in a group the person dragged it to.
 *
 * Made for the everyday task: + describes one, its bubble shows it working,
 * one press shows what it said, and Archive puts it away. Two presses open a
 * session as a tab; a bubble's right-click menu, and the ⋯ beside +, hold
 * everything else (Inbox, History, Memory, what other plugins add).
 *
 * Machines that would rather not have it turn it off with the agent's `dock`
 * setting.
 */
import './dock.css'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { EllipsisIcon, GripIcon, PlusIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { LiquidButton, LiquidCount } from '@/components/ui/liquid-metal'
import { usePluginSetting } from '@/plugin-api'
import { AGENT_INFO } from '../../info'
import { DeleteDialog } from '../sessions/session-card-menu'
import { inboxCountAtom } from '../state/agents-status'
import {
  closeSessionRowAtom,
  openSessionRowAtom,
  openSessionRowsAtom,
  type SessionRow,
} from '../state/session-list'
import { agentSessionsAtom } from '../state/sessions'
import { AgentOrb } from './agent-orb'
import { NewTaskCard, SessionChatCard } from './chat-card'
import { useNudges, type Point } from './avoid'
import { DockPanel } from './dock-panels'
import { moveGroup, moveKey, place, prune, type Drop } from './layout'
import { OrbStack, type BubbleHandlers } from './orb-stack'
import { dockChatAtom, dockGroupsAtom, dockMountedAtom, dockPanelAtom, type Anchor } from './state'

/** How far a press moves before it is a drag. */
const DRAG_PX = 5
/** A bubble's diameter, and the dock's inset from the corner, px. */
const BUBBLE_PX = 36
const INSET_PX = 16
/** How near a stack a drop joins it, past its own box. */
const JOIN_PX = 28

export function AgentDock(): React.JSX.Element | null {
  const enabled = usePluginSetting(AGENT_INFO, 'dock') !== false
  if (!enabled) return null
  return <Dock />
}

/** What is being dragged: a bubble, or a whole group by its grip. */
type Drag =
  | { kind: 'bubble'; row: SessionRow; from: string; x: number; y: number }
  | { kind: 'group'; id: string; x: number; y: number }

/** Whether something opened from the dock (a menu, a dialog) is where the
 *  pointer went: a press there closes nothing. */
const inOverlay = (target: Element): boolean =>
  target.closest(
    '[data-slot="chat"], [data-slot="dock-panel"], [data-slot="stack"], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"]',
  ) !== null

function Dock(): React.JSX.Element {
  const rows = useAtomValue(openSessionRowsAtom)
  const live = useAtomValue(agentSessionsAtom)
  const inbox = useAtomValue(inboxCountAtom)
  const [groups, setGroups] = useAtom(dockGroupsAtom)
  const [chat, setChat] = useAtom(dockChatAtom)
  const [panel, setPanel] = useAtom(dockPanelAtom)
  const setMounted = useSetAtom(dockMountedAtom)
  const openRow = useSetAtom(openSessionRowAtom)
  const closeRow = useSetAtom(closeSessionRowAtom)
  const [deleting, setDeleting] = useState<SessionRow | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  /** Set when a press became a drag, so the click after it opens nothing. */
  const dragged = useRef(false)

  // ⌘J and the rest find the dock through this.
  useEffect(() => {
    setMounted(true)
    return () => setMounted(false)
  }, [setMounted])

  useEffect(() => {
    const el = layer.current
    if (el === null) return
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Keys no row has any more leave the stored layout.
  const keys = rows.map((r) => r.item.key).join('\n')
  useEffect(() => {
    if (rows.length === 0) return
    setGroups((g) => prune(g, new Set(rows.map((r) => r.item.key))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, setGroups])

  // A press anywhere else closes the chat and the panel.
  useEffect(() => {
    if (chat === null && panel === null) return
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && inOverlay(event.target)) return
      setChat(null)
      setPanel(null)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [chat, panel, setChat, setPanel])

  const liveIds = new Set(live.map((s) => s.id))
  const placed = place(rows, (r) => r.item.key, groups)
  // Where each stack's first bubble would be, for it to step aside from what
  // the page has there.
  const spots: Record<string, Point> = {}
  if (size.width > 0) {
    spots.home = {
      x: size.width - INSET_PX - BUBBLE_PX / 2,
      y: size.height - INSET_PX - BUBBLE_PX / 2,
    }
    for (const { group } of placed.groups) {
      spots[group.id] = { x: group.x * size.width, y: group.y * size.height }
    }
  }
  const nudges = useNudges(layer, spots, BUBBLE_PX, drag !== null)

  const chatKey =
    chat?.kind === 'session' ? (rows.find((r) => r.item.jobId === chat.id)?.item.key ?? null) : null

  const anchorOf = useCallback((el: Element): Anchor => {
    const box = el.getBoundingClientRect()
    const origin = layer.current?.getBoundingClientRect() ?? { left: 0, top: 0 }
    return {
      left: box.left - origin.left,
      top: box.top - origin.top,
      width: box.width,
      height: box.height,
    }
  }, [])

  /** Where a new task's session opens: beside the dock's first bubble. */
  const homeAnchor = (): Anchor => {
    const el = layer.current?.querySelector('[data-slot="stack"][data-home]')
    return el === null || el === undefined
      ? { left: size.width - 52, top: size.height - 52, width: 36, height: 36 }
      : anchorOf(el)
  }

  /** The stack under a point, if a drop there would join it. */
  const stackAt = (clientX: number, clientY: number, from: string | null): string | null => {
    for (const el of document.elementsFromPoint?.(clientX, clientY) ?? []) {
      const stack = el.closest<HTMLElement>('[data-slot="stack"]')
      if (stack !== null && layer.current?.contains(stack) === true) {
        const id = stack.dataset.stack ?? null
        if (id !== from) return id
      }
    }
    let best: { id: string; d: number } | null = null
    for (const stack of layer.current?.querySelectorAll<HTMLElement>('[data-slot="stack"]') ?? []) {
      const id = stack.dataset.stack
      if (id === undefined || id === from) continue
      const box = stack.getBoundingClientRect()
      const d = Math.hypot(
        clientX - (box.left + box.width / 2),
        clientY - (box.top + box.height / 2),
      )
      if (d < box.width / 2 + JOIN_PX && (best === null || d < best.d)) best = { id, d }
    }
    return best?.id ?? null
  }

  /** Follow a press until it lets go; a drag past `DRAG_PX` calls `move`
   *  and then `drop`, a press that stays put neither. */
  const follow = (
    event: React.PointerEvent,
    move: (x: number, y: number, clientX: number, clientY: number) => void,
    drop: (clientX: number, clientY: number) => void,
  ) => {
    if (event.button !== 0) return
    dragged.current = false
    const startX = event.clientX
    const startY = event.clientY
    const origin = layer.current?.getBoundingClientRect()
    if (origin === undefined) return
    const onMove = (e: PointerEvent) => {
      if (!dragged.current && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_PX) return
      dragged.current = true
      move(e.clientX - origin.left, e.clientY - origin.top, e.clientX, e.clientY)
    }
    const onUp = (e: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      if (dragged.current) drop(e.clientX, e.clientY)
      setDrag(null)
      setDropAt(null)
    }
    const onCancel = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      setDrag(null)
      setDropAt(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  const fraction = (clientX: number, clientY: number) => {
    const box = layer.current!.getBoundingClientRect()
    return { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height }
  }

  const handlers: BubbleHandlers = {
    onPress: (row, el) => {
      setPanel(null)
      const id = row.item.jobId
      // A row with no session behind it (a past conversation left open) has
      // nothing to say in a chat: it opens as a tab.
      if (id === undefined || !liveIds.has(id)) {
        setChat(null)
        void openRow(row.item)
        return
      }
      setChat((c) =>
        c?.kind === 'session' && c.id === id ? null : { kind: 'session', id, anchor: anchorOf(el) },
      )
    },
    onOpen: (row) => {
      setChat(null)
      void openRow(row.item)
    },
    onPointerDown: (row, event) => {
      const from = event.currentTarget.closest<HTMLElement>('[data-slot="stack"]')?.dataset.stack
      follow(
        event,
        (x, y, cx, cy) => {
          setDrag({ kind: 'bubble', row, from: from ?? 'home', x, y })
          setDropAt(stackAt(cx, cy, from ?? null))
        },
        (cx, cy) => {
          const target = stackAt(cx, cy, from ?? null)
          let to: Drop
          if (target === 'home') to = { kind: 'dock' }
          else if (target !== null) to = { kind: 'group', id: target }
          else to = { kind: 'at', ...fraction(cx, cy), id: crypto.randomUUID() }
          setGroups((g) => moveKey(g, row.item.key, to))
          setChat(null)
        },
      )
    },
    wasDrag: () => dragged.current,
    onArchive: (row) => {
      if (chatKey === row.item.key) setChat(null)
      void closeRow(row.item)
    },
    onDelete: setDeleting,
  }

  const grip = (id: string) => (
    <LiquidButton
      shape="glass"
      data-small=""
      aria-label="Move this group"
      onPointerDown={(event) => {
        // The group keeps the spot it was taken by under the pointer.
        const box = event.currentTarget.closest('[data-slot="stack"]')?.getBoundingClientRect()
        const dx = box === undefined ? 0 : box.left + box.width / 2 - event.clientX
        const dy = box === undefined ? 0 : box.top + box.height / 2 - event.clientY
        follow(
          event,
          (x, y) => setDrag({ kind: 'group', id, x: x + dx, y: y + dy }),
          (cx, cy) => {
            const at = fraction(cx + dx, cy + dy)
            setGroups((g) => moveGroup(g, id, at.x, at.y))
          },
        )
      }}
    >
      <GripIcon aria-hidden="true" />
    </LiquidButton>
  )

  const draggedKey = drag?.kind === 'bubble' ? drag.row.item.key : null
  return (
    <div
      ref={layer}
      data-slot="dock"
      data-dragging={drag !== null ? '' : undefined}
      role="region"
      aria-label="Agents"
    >
      {placed.groups.map(({ group, members }) => {
        const moving = drag?.kind === 'group' && drag.id === group.id
        return (
          <OrbStack
            key={group.id}
            id={group.id}
            members={members}
            x={moving && size.width > 0 ? drag.x / size.width : group.x}
            y={moving && size.height > 0 ? drag.y / size.height : group.y}
            live={liveIds}
            chatKey={chatKey}
            dragging={draggedKey}
            dropTarget={dropAt === group.id}
            tools={grip(group.id)}
            nudge={moving ? undefined : nudges[group.id]}
            handlers={handlers}
          />
        )
      })}
      <OrbStack
        id="home"
        home
        members={placed.dock}
        live={liveIds}
        chatKey={chatKey}
        dragging={draggedKey}
        dropTarget={dropAt === 'home'}
        nudge={nudges.home}
        handlers={handlers}
        tools={
          <>
            <LiquidButton
              shape="glass"
              aria-label="New task"
              aria-keyshortcuts="Meta+J"
              aria-pressed={chat?.kind === 'new'}
              onClick={() => {
                setPanel(null)
                setChat((c) => (c?.kind === 'new' ? null : { kind: 'new' }))
              }}
            >
              <PlusIcon aria-hidden="true" />
            </LiquidButton>
            <LiquidButton
              shape="glass"
              aria-label={
                inbox > 0
                  ? `More: inbox, history, memory. ${inbox} need you`
                  : 'More: inbox, history, memory'
              }
              aria-pressed={panel !== null}
              aria-haspopup="dialog"
              onClick={() => {
                setChat(null)
                setPanel((p) => (p === null ? 'inbox' : null))
              }}
            >
              <EllipsisIcon aria-hidden="true" />
              {inbox > 0 && (
                <LiquidCount alert data-slot="tool-count">
                  {inbox}
                </LiquidCount>
              )}
            </LiquidButton>
          </>
        }
      />

      {drag?.kind === 'bubble' && (
        <div
          data-slot="drag-ghost"
          aria-hidden="true"
          style={{ '--gx': `${drag.x}px`, '--gy': `${drag.y}px` } as CSSProperties}
        >
          <BubbleGhost row={drag.row} live={liveIds} />
        </div>
      )}

      {chat?.kind === 'new' && <NewTaskCard anchor={homeAnchor} onClose={() => setChat(null)} />}
      {chat?.kind === 'session' && (
        <SessionChatCard
          key={chat.id}
          id={chat.id}
          anchor={chat.anchor}
          prompt={chat.prompt}
          layer={size}
          onClose={() => setChat(null)}
          onDelete={setDeleting}
        />
      )}
      {panel !== null && (
        <DockPanel view={panel} onView={setPanel} onClose={() => setPanel(null)} />
      )}
      <DeleteDialog row={deleting} onClose={() => setDeleting(null)} />
    </div>
  )
}

/** The bubble under the pointer while it is dragged. */
function BubbleGhost({
  row,
  live,
}: {
  row: SessionRow
  live: ReadonlySet<string>
}): React.JSX.Element {
  const isLive = row.item.jobId !== undefined && live.has(row.item.jobId)
  return <AgentOrb seed={row.item.key} state={row.state} live={isLive} tint={row.item.by?.color} />
}
