/**
 * What the agents open over the page (docs/features/dock.md). The agents
 * themselves live in the dock at the window's foot: an orb per open session
 * inside its space (`space-agents.tsx`), and New task and the Inbox in the
 * status tray (`agent-tray.tsx`). This is the layer above the dock that
 * their cards open in (the agent's `floating`): a session's small chat over
 * its orb, a new task's field and the Inbox panel over the tray, and the orb
 * under the pointer while it is dragged to another space.
 *
 * It also puts every open session in a space: one seen for the first time
 * joins the space in front.
 *
 * Machines that would rather not have it turn it off with the agent's `dock`
 * setting.
 */
import './dock.css'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { spaceListAtom, usePluginSetting } from '@/plugin-api'
import { AGENT_INFO } from '../../info'
import { DeleteDialog } from '../sessions/session-card-menu'
import { openSessionRowsAtom, sessionsStatusAtom } from '../state/session-list'
import { agentSessionsAtom } from '../state/sessions'
import { AgentOrb } from './agent-orb'
import { NewTaskCard, SessionChatCard } from './chat-card'
import { DockPanel } from './dock-panels'
import { adopt, spaceMembersAtom } from './space-members'
import {
  dockChatAtom,
  dockDeletingAtom,
  dockMountedAtom,
  dockPanelAtom,
  orbDragAtom,
} from './state'

export function AgentDock(): React.JSX.Element | null {
  const enabled = usePluginSetting(AGENT_INFO, 'dock') !== false
  if (!enabled) return null
  return <Overlays />
}

/** Whether something of the agents' (an orb, the tray, a card, a menu or a
 *  dialog one of them opened) is where the pointer went: a press there
 *  closes nothing. */
const inOverlay = (target: Element): boolean =>
  target.closest(
    '[data-slot="chat"], [data-slot="dock-panel"], [data-slot="space-agents"], [data-slot="agent-tray"], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"]',
  ) !== null

function Overlays(): React.JSX.Element {
  const rows = useAtomValue(openSessionRowsAtom)
  const loaded = useAtomValue(sessionsStatusAtom) === 'ready'
  const live = useAtomValue(agentSessionsAtom)
  const active = useAtomValue(spaceListAtom).active
  const drag = useAtomValue(orbDragAtom)
  const [chat, setChat] = useAtom(dockChatAtom)
  const [panel, setPanel] = useAtom(dockPanelAtom)
  const [deleting, setDeleting] = useAtom(dockDeletingAtom)
  const setMembers = useSetAtom(spaceMembersAtom)
  const setMounted = useSetAtom(dockMountedAtom)
  const layer = useRef<HTMLDivElement>(null)
  /** The layer's left edge in the window, for a card to sit over its orb. */
  const [left, setLeft] = useState(0)

  // ⌘J and the rest find the dock through this.
  useEffect(() => {
    setMounted(true)
    return () => setMounted(false)
  }, [setMounted])

  useEffect(() => {
    const el = layer.current
    if (el === null) return
    const read = () => setLeft(el.getBoundingClientRect().left)
    read()
    // The sidebar opening or resizing moves the edge and changes the width.
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Every open session sits in a space: one seen for the first time joins
  // the space in front.
  const keys = rows.map((row) => row.item.key).join('\n')
  useEffect(() => {
    if (!loaded || keys === '') return
    setMembers((members) => adopt(members, keys.split('\n'), active))
  }, [loaded, keys, active, setMembers])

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

  const draggedRow = drag === null ? undefined : rows.find((row) => row.item.key === drag.key)
  return (
    <div ref={layer} data-slot="agent-layer">
      {drag !== null && draggedRow !== undefined && (
        <div
          data-slot="drag-ghost"
          aria-hidden="true"
          style={{ '--gx': `${drag.x}px`, '--gy': `${drag.y}px` } as CSSProperties}
        >
          <AgentOrb
            seed={draggedRow.item.key}
            state={draggedRow.state}
            live={live.some((session) => session.id === draggedRow.item.jobId)}
            tint={draggedRow.item.by?.color}
          />
        </div>
      )}
      {chat?.kind === 'new' && <NewTaskCard onClose={() => setChat(null)} />}
      {chat?.kind === 'session' && (
        <SessionChatCard
          key={chat.id}
          id={chat.id}
          x={chat.x === undefined ? undefined : chat.x - left}
          prompt={chat.prompt}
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
