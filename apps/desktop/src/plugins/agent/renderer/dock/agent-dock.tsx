/**
 * What the agents open over the page (docs/features/dock.md). The agents
 * themselves live in the dock at the window's foot: a chat head per open
 * session (`dock-heads.tsx`), and New task and the Inbox in the status tray
 * (`agent-tray.tsx`). This is the layer above the dock that their cards open
 * in (the agent's `floating`): a session's small chat over its head, a new
 * task's field and the Inbox panel over the tray, the bubble a head puts up
 * when its session finishes or waits on you, and, while a head is dragged,
 * the head under the pointer and the Archive target it can be dropped on.
 *
 * It also keeps the heads' order, and notices which sessions changed state.
 *
 * Machines that would rather not have it turn it off with the agent's `dock`
 * setting.
 */
import './dock.css'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ArchiveIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { usePluginSetting } from '@/plugin-api'
import { AGENT_INFO } from '../../info'
import { DeleteDialog } from '../sessions/session-card-menu'
import {
  openSessionRowsAtom,
  sessionsStatusAtom,
  type SessionRowState,
} from '../state/session-list'
import { agentSessionsAtom } from '../state/sessions'
import { AgentOrb } from './agent-orb'
import { NewTaskCard, SessionChatCard } from './chat-card'
import { DockPanel } from './dock-panels'
import { HeadBubble } from './head-bubble'
import { arrivals, keepOrder } from './heads'
import {
  dockChatAtom,
  dockDeletingAtom,
  dockMountedAtom,
  dockNoticeAtom,
  dockPanelAtom,
  headCenter,
  headDragAtom,
  headOrderAtom,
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
    '[data-slot="chat"], [data-slot="dock-panel"], [data-slot="dock-heads"], [data-slot="head-bubble"], [data-slot="agent-tray"], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"]',
  ) !== null

function Overlays(): React.JSX.Element {
  const rows = useAtomValue(openSessionRowsAtom)
  const loaded = useAtomValue(sessionsStatusAtom) === 'ready'
  const live = useAtomValue(agentSessionsAtom)
  const drag = useAtomValue(headDragAtom)
  const [chat, setChat] = useAtom(dockChatAtom)
  const [panel, setPanel] = useAtom(dockPanelAtom)
  const [notice, setNotice] = useAtom(dockNoticeAtom)
  const [deleting, setDeleting] = useAtom(dockDeletingAtom)
  const setOrder = useSetAtom(headOrderAtom)
  const setMounted = useSetAtom(dockMountedAtom)
  /** Each open row's state as last seen, to tell what changed. */
  const seen = useRef<Map<string, SessionRowState> | null>(null)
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

  // The heads keep their places: one that opens joins at the end.
  const keys = rows.map((row) => row.item.key).join('\n')
  useEffect(() => {
    if (!loaded) return
    setOrder((order) => keepOrder(order, keys === '' ? [] : keys.split('\n')))
  }, [loaded, keys, setOrder])

  // A session that finished a turn or came to wait on you puts up a bubble
  // over its head, unless its chat is open: then it is being watched.
  useEffect(() => {
    if (!loaded) return
    const prev = seen.current
    seen.current = new Map(rows.map((row) => [row.item.key, row.state]))
    if (prev === null) return
    const last = arrivals(prev, rows).at(-1)
    const row = last === undefined ? undefined : rows.find((r) => r.item.key === last.key)
    const id = row?.item.jobId
    if (last === undefined || id === undefined) return
    if (chat?.kind === 'session' && chat.id === id) return
    setNotice({ key: last.key, id, kind: last.kind, at: Date.now() })
  }, [loaded, rows, chat, setNotice])

  const closeNotice = useCallback(() => setNotice(null), [setNotice])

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
  const noticeRow = notice === null ? undefined : rows.find((row) => row.item.key === notice.key)
  const noticeX = notice === null ? undefined : headCenter(notice.id)
  const showNotice =
    notice !== null && noticeRow !== undefined && chat === null && panel === null && drag === null
  return (
    <div ref={layer} data-slot="agent-layer">
      {drag !== null && draggedRow !== undefined && (
        <>
          <div
            data-slot="archive-target"
            data-over={drag.overArchive ? '' : undefined}
            style={{ '--cx': `${drag.startX - left}px` } as CSSProperties}
          >
            <ArchiveIcon aria-hidden="true" />
            <span className="text-xs">Archive</span>
          </div>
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
        </>
      )}
      {showNotice && (
        <HeadBubble
          key={`${notice.key}:${notice.at}`}
          notice={notice}
          row={noticeRow}
          x={noticeX === undefined ? undefined : noticeX - left}
          onOpen={() => {
            setNotice(null)
            setChat({ kind: 'session', id: notice.id, x: noticeX })
          }}
          onClose={closeNotice}
        />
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
