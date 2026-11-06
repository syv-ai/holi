/**
 * One stack of bubbles: the dock's, in the bottom right corner, or a group the
 * person dragged somewhere. Resting, the first three overlap; with the pointer
 * on it, they stand in a column with their names beside them.
 *
 * A bubble: one press opens its small chat, two open it as a tab, a drag
 * moves it (out of the stack, into another, or to a new spot), and its
 * right-click menu holds everything else. A finished one has Archive on its
 * name, one press away.
 */
import { ArchiveIcon } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { LiquidButton, LiquidCount, LiquidGlass } from '@/components/ui/liquid-metal'
import { cn } from '@/plugin-api'
import { ContextMenuActions, RenameField, useRowActions } from '../sessions/session-card-menu'
import type { SessionRow } from '../state/session-list'
import { AgentOrb } from './agent-orb'
import { orientation } from './layout'
import { subline } from './rows'

/** How many bubbles show while a stack rests. */
const RESTING = 3
/** How long the pointer may leave before a stack closes, so crossing the gap
 *  between two bubbles does not. */
const CLOSE_DELAY_MS = 260

export interface BubbleHandlers {
  /** One press. `el` is the bubble, for the card to sit beside. */
  onPress: (row: SessionRow, el: HTMLElement) => void
  /** Two presses. */
  onOpen: (row: SessionRow) => void
  /** A press that may become a drag. */
  onPointerDown: (row: SessionRow, event: React.PointerEvent<HTMLElement>) => void
  /** Whether the press that just ended was a drag, so it opens nothing. */
  wasDrag: () => boolean
  onArchive: (row: SessionRow) => void
  onDelete: (row: SessionRow) => void
}

export function OrbStack({
  id,
  members,
  home = false,
  x = 1,
  y = 1,
  live,
  chatKey,
  dragging,
  dropTarget,
  tools,
  nudge,
  handlers,
}: {
  /** `home` for the dock, else the group's id. */
  id: string
  members: readonly SessionRow[]
  home?: boolean
  x?: number
  y?: number
  live: ReadonlySet<string>
  /** The row whose small chat is open. */
  chatKey: string | null
  /** The row being dragged, drawn faint where it was. */
  dragging: string | null
  dropTarget: boolean
  /** What follows the last bubble while open (the dock's + and ⋯, a group's
   *  grip). */
  tools?: React.ReactNode
  /** How far it is drawn from its spot, px, to keep off what the page has
   *  there. */
  nudge?: { x: number; y: number }
  handlers: BubbleHandlers
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** Menus open on a bubble: the stack stays open under them. */
  const menus = useRef(0)
  useEffect(() => () => clearTimeout(closing.current), [])
  const { up, labelsLeft } = home ? { up: true, labelsLeft: true } : orientation(x, y)

  const reveal = () => {
    clearTimeout(closing.current)
    setOpen(true)
  }
  const dismiss = () => {
    clearTimeout(closing.current)
    if (menus.current > 0 || renaming !== null) return
    closing.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS)
  }
  const onMenu = (menuOpen: boolean) => {
    menus.current = Math.max(0, menus.current + (menuOpen ? 1 : -1))
    if (!menuOpen) dismiss()
  }

  const hiddenNeedsYou = members.slice(RESTING).some((r) => r.state === 'needs-you')
  return (
    <div
      data-slot="stack"
      data-stack={id}
      data-home={home ? '' : undefined}
      data-open={open ? '' : undefined}
      data-down={up ? undefined : ''}
      data-labels={labelsLeft ? 'left' : 'right'}
      data-empty={members.length === 0 ? '' : undefined}
      data-drop={dropTarget ? '' : undefined}
      data-nudged={nudge !== undefined && (nudge.x !== 0 || nudge.y !== 0) ? '' : undefined}
      style={
        {
          '--x': x,
          '--y': y,
          '--n': members.length,
          '--ax': `${nudge?.x ?? 0}px`,
          '--ay': `${nudge?.y ?? 0}px`,
        } as CSSProperties
      }
      onPointerEnter={reveal}
      onPointerLeave={dismiss}
      onFocus={reveal}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) dismiss()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || renaming !== null || !open) return
        event.stopPropagation()
        setOpen(false)
      }}
    >
      {members.map((row, index) => (
        <Bubble
          key={row.item.key}
          row={row}
          index={index}
          live={row.item.jobId !== undefined && live.has(row.item.jobId)}
          chatOpen={chatKey === row.item.key}
          dragging={dragging === row.item.key}
          renaming={renaming === row.item.key}
          onRename={() => setRenaming(row.item.key)}
          onRenamed={() => setRenaming(null)}
          onMenu={onMenu}
          handlers={handlers}
        />
      ))}
      {tools !== undefined && <div data-slot="dock-tools">{tools}</div>}
      {members.length > RESTING && (
        <LiquidCount aria-hidden="true" data-slot="more-count" alert={hiddenNeedsYou}>
          +{members.length - RESTING}
        </LiquidCount>
      )}
    </div>
  )
}

function Bubble({
  row,
  index,
  live,
  chatOpen,
  dragging,
  renaming,
  onRename,
  onRenamed,
  onMenu,
  handlers,
}: {
  row: SessionRow
  index: number
  live: boolean
  chatOpen: boolean
  dragging: boolean
  renaming: boolean
  onRename: () => void
  onRenamed: () => void
  onMenu: (open: boolean) => void
  handlers: BubbleHandlers
}): React.JSX.Element {
  const { item, state } = row
  const actions = useRowActions(row, {
    onRename,
    onDelete: () => handlers.onDelete(row),
    onClose: () => handlers.onArchive(row),
  }).map((a) => (a.kind === 'item' && a.label === 'Close session' ? { ...a, label: 'Archive' } : a))
  const finished = state === 'idle' || state === 'done'
  return (
    <div
      data-slot="bubble"
      data-top={index === 0 ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-session-key={item.key}
      style={{ '--i': index } as CSSProperties}
    >
      <ContextMenu onOpenChange={onMenu}>
        <ContextMenuTrigger asChild>
          <LiquidButton
            shape="round"
            aria-label={`${item.title}, ${subline(row, Date.now())}`}
            aria-pressed={chatOpen}
            aria-description="Press for its chat, twice to open it as a tab"
            onPointerDown={(e) => handlers.onPointerDown(row, e)}
            onClick={(e) => {
              if (handlers.wasDrag()) return
              handlers.onPress(row, e.currentTarget)
            }}
            onDoubleClick={() => {
              if (!handlers.wasDrag()) handlers.onOpen(row)
            }}
          >
            <AgentOrb seed={item.key} state={state} live={live} tint={item.by?.color} />
          </LiquidButton>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52" onCloseAutoFocus={(e) => e.preventDefault()}>
          <ContextMenuActions actions={actions} />
        </ContextMenuContent>
      </ContextMenu>
      <LiquidGlass data-slot="bubble-label">
        {renaming ? (
          <div className="w-52">
            <RenameField row={row} onDone={onRenamed} />
          </div>
        ) : (
          <>
            <span data-slot="bubble-words">
              <span className="truncate text-sm text-foreground">{item.title}</span>
              <span
                className={cn(
                  'truncate text-xs',
                  state === 'needs-you'
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-muted-foreground',
                )}
              >
                {subline(row, Date.now())}
              </span>
            </span>
            {finished && (
              <span data-slot="bubble-action">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Archive ${item.title}`}
                  onClick={() => handlers.onArchive(row)}
                >
                  <ArchiveIcon aria-hidden="true" />
                </Button>
              </span>
            )}
          </>
        )}
      </LiquidGlass>
    </div>
  )
}
