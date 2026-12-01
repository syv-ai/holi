/**
 * The bubble a head puts up when its session finishes a turn or comes to
 * wait on you (docs/features/dock.md): its name, the first line of what it
 * said or what it waits on, over its head. A press opens its chat; it goes by
 * itself after a while, and the head keeps its state either way.
 */
import { useAtomValue } from 'jotai'
import { XIcon } from 'lucide-react'
import { useEffect, useState, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { LiquidGlass } from '@/components/ui/liquid-metal'
import { activeRemoteAtom, cn } from '@/plugin-api'
import { agentCap } from '../agent-cap'
import type { SessionRow } from '../state/session-list'
import { AgentOrb } from './agent-orb'
import { firstLine } from './heads'
import type { DockNotice } from './state'

/** How long a bubble stays up. */
const BUBBLE_MS = 8000

export function HeadBubble({
  notice,
  row,
  x,
  onOpen,
  onClose,
}: {
  notice: DockNotice
  row: SessionRow
  /** The middle of its head, from the layer's left edge; without one (its
   *  head is behind the count) it sits over the tray. */
  x?: number
  onOpen: () => void
  onClose: () => void
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const [said, setSaid] = useState<string | null>(null)

  // What it said last, for a turn that ended; what it waits on needs no read.
  useEffect(() => {
    if (notice.kind !== 'done' || remote === null) return
    let gone = false
    agentCap
      .exchange(remote, { id: notice.id })
      .then((ex) => {
        if (!gone && ex?.reply) setSaid(firstLine(ex.reply))
      })
      .catch(() => {})
    return () => {
      gone = true
    }
  }, [notice.kind, notice.id, remote])

  useEffect(() => {
    const timer = setTimeout(onClose, BUBBLE_MS)
    return () => clearTimeout(timer)
  }, [notice.at, onClose])

  const line =
    notice.kind === 'needs-you'
      ? `Needs you${row.item.waitingFor === undefined ? '' : `: ${row.item.waitingFor}`}`
      : (said ?? 'Finished')
  return (
    <LiquidGlass
      role="status"
      data-slot="head-bubble"
      data-at={x === undefined ? 'tray' : 'orb'}
      style={x === undefined ? undefined : ({ '--cx': `${x}px` } as CSSProperties)}
    >
      <Button
        variant="ghost"
        size="row"
        className="min-w-0 flex-1"
        aria-label={`${row.item.title}: ${line}. Open its chat`}
        onClick={onOpen}
      >
        <AgentOrb seed={row.item.key} state={row.state} live tint={row.item.by?.color} size="sm" />
        <span className="flex min-w-0 flex-1 flex-col text-start">
          <span className="truncate text-sm font-medium text-foreground">{row.item.title}</span>
          <span
            className={cn(
              'line-clamp-2 text-xs',
              notice.kind === 'needs-you'
                ? 'text-amber-700 dark:text-amber-300'
                : 'text-muted-foreground',
            )}
          >
            {line}
          </span>
        </span>
      </Button>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={onClose}>
        <XIcon aria-hidden="true" />
      </Button>
    </LiquidGlass>
  )
}
