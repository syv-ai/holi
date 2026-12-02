/**
 * The projects side by side (docs/features/radar.md, Projects in order):
 * one column per project, most pressing first, each with its open count
 * (marked when it holds more than the person's own limit) and what makes it
 * pressing, its cases first (`case-card.tsx`), then its items downward in
 * Radar's order, each tagged with the case it serves; a minimized case's
 * items fold into it and leave the column. Items are not dragged:
 * an item moves to another project from its menu (`radar.place`). Columns do
 * not move: ranked when the board first shows in an app session, they are
 * held there (`nextOrder`), so closing work does not shift them; Tidy up now
 * ranks them again. Dragging anywhere on the board pans it sideways, and
 * ⌘ with the scroll wheel (or a pinch) zooms it out to see every column at
 * once and back in, keeping the spot under the pointer in place. Each column's + asks an
 * agent to write a task into that project; while it writes, the column
 * shows the note. A project with nothing open is a column too, so a new one
 * can be filled.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { FolderKanban, Plus } from 'lucide-react'
import { useEffect, useMemo, useRef } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Frame, FrameDescription, FrameHeader, FrameTitle } from '@/components/ui/frame'
import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { IconButton } from '@/composites/icon-button'
import type { RadarPayload } from '../main/radar'
import type { Writing } from '../main/task-writer'
import {
  inOrder,
  nextOrder,
  NO_PROJECT,
  pressure,
  projectRows,
  withNamed,
  type ProjectRow,
} from '../shared/project-rank'
import type { CaseView } from '../shared/cases'
import type { Item } from '../shared/rank'
import { CaseCard, useExpandedCases, withoutFolded } from './case-card'
import { RadarRow } from './radar-row'
import { boardZoomAtom, newTaskAtom, projectOrderAtom } from './state'
import { WritingCard } from './writing-card'

/** Pointer handlers that scroll the board sideways while it is dragged,
 *  cards included; a press on a control is the control's. */
function usePan(): Pick<
  React.HTMLAttributes<HTMLDivElement>,
  'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'
> {
  const from = useRef<{ x: number; left: number; viewport: Element } | null>(null)
  const stop = () => {
    from.current = null
  }
  return {
    onPointerDown(e) {
      if (e.button !== 0 || !(e.target instanceof Element)) return
      if (e.target.closest('button, a, [role="menu"], [role="dialog"]') !== null) return
      const viewport = e.currentTarget.closest('[data-slot="scroll-area-viewport"]')
      if (viewport === null) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      from.current = { x: e.clientX, left: viewport.scrollLeft, viewport }
    },
    onPointerMove(e) {
      const f = from.current
      if (f !== null) f.viewport.scrollLeft = f.left - (e.clientX - f.x)
    },
    onPointerUp: stop,
    onPointerCancel: stop,
  }
}

const ZOOM_MIN = 0.3
const ZOOM_MAX = 1.5

const clampZoom = (z: number): number =>
  Number.isFinite(z) ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) : 1

/** The nearest box around `el` that scrolls up and down: the page the
 *  board sits on, since the board's own scroll area scrolls only sideways. */
function scrollerY(el: Element): Element | null {
  for (let at = el.parentElement; at !== null; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at)
    if ((overflowY === 'auto' || overflowY === 'scroll') && at.scrollHeight > at.clientHeight) {
      return at
    }
  }
  return null
}

/** ⌘ + scroll (and a trackpad pinch, which arrives as a wheel with Ctrl)
 *  zooms the board at the pointer: `ref` is the board, the zoom is its CSS
 *  `zoom`, so the scroll areas measure the zoomed size. The spot under the
 *  pointer stays put both ways: after the new zoom lays out, the board's
 *  sideways scroll and the page's scroll down move by however far that spot
 *  went, measured on what it is on. The zoom is set on the board at once, not only through React, so
 *  the next wheel event of a quick pinch starts from it. A plain scroll is
 *  left alone. */
function useZoom(): {
  ref: React.RefObject<HTMLDivElement | null>
  zoom: number
  reset: () => void
} {
  const ref = useRef<HTMLDivElement>(null)
  const [stored, setStored] = useAtom(boardZoomAtom)
  const zoom = clampZoom(stored)
  const now = useRef(zoom)
  now.current = zoom

  useEffect(() => {
    const board = ref.current
    if (board === null) return
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return
      // Not passive: the window would otherwise scroll, or zoom itself.
      e.preventDefault()
      const from = now.current
      const to = clampZoom(from * Math.exp(-e.deltaY * 0.002))
      if (to === from) return
      // The spot under the pointer, as a share of what it is on: the card
      // or line there, else the board. Text wraps a little differently at
      // each zoom, so a share of the whole board would drift.
      const on = e.target instanceof Element && board.contains(e.target) ? e.target : board
      const before = on.getBoundingClientRect()
      const fx = before.width === 0 ? 0 : (e.clientX - before.left) / before.width
      const fy = before.height === 0 ? 0 : (e.clientY - before.top) / before.height
      board.style.zoom = String(to)
      now.current = to
      // Where that spot is now, and how far it went.
      const after = on.getBoundingClientRect()
      const dx = after.left + fx * after.width - e.clientX
      const dy = after.top + fy * after.height - e.clientY
      const sideways = board.closest('[data-slot="scroll-area-viewport"]')
      if (sideways !== null) sideways.scrollLeft += dx
      const down = scrollerY(board)
      if (down !== null) down.scrollTop += dy
      setStored(to)
    }
    board.addEventListener('wheel', onWheel, { passive: false })
    return () => board.removeEventListener('wheel', onWheel)
  }, [setStored])

  return { ref, zoom, reset: () => setStored(1) }
}

/** The rows in the order held for this session (`nextOrder`), the order
 *  kept up to date as projects come and Tidy up now ranks them again. */
function useHeldOrder(rows: readonly ProjectRow[], curatedAt: string): ProjectRow[] {
  const remote = useAtomValue(activeRemoteAtom)
  const [held, setHeld] = useAtom(projectOrderAtom)
  const mine = held !== null && held.remote === remote ? held : null
  const next = nextOrder(
    mine,
    rows.map((r) => r.name),
    curatedAt,
  )
  const changed =
    mine === null ||
    next.after !== mine.after ||
    next.names.length !== mine.names.length ||
    next.names.some((n, i) => n !== mine.names[i])
  useEffect(() => {
    if (remote !== null && changed) setHeld({ remote, ...next })
  })
  const key = next.names.join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the names, by value
  return useMemo(() => inOrder(rows, next.names), [rows, key])
}

function Column({
  row,
  cases,
  items,
  writing,
  limit,
}: {
  row: ProjectRow
  cases: readonly CaseView[]
  items: readonly Item[]
  writing: readonly Writing[]
  limit: number
}): React.JSX.Element {
  const over = limit > 0 && row.open > limit
  const why = pressure(row)
  const newTask = useSetAtom(newTaskAtom)
  const ask = () => newTask(row.name === NO_PROJECT ? {} : { project: row.name })
  return (
    <div className="w-72 shrink-0">
      <Frame spacing="sm" role="region" aria-label={row.name}>
        <FrameHeader>
          <div className="flex min-w-0 items-center gap-2">
            <FolderKanban aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <FrameTitle className="min-w-0">
              <span className="block truncate">{row.name}</span>
            </FrameTitle>
            <Badge
              variant={over ? 'warning' : 'secondary'}
              aria-label={`${row.open} open${over ? `, more than your ${limit}` : ''}`}
            >
              {row.open}
            </Badge>
            <div className="ml-auto">
              <IconButton label={`New task in ${row.name}`} onClick={ask}>
                <Plus aria-hidden />
              </IconButton>
            </div>
          </div>
          {why !== '' && <FrameDescription>{why}</FrameDescription>}
        </FrameHeader>
        {writing.map((w) => (
          <WritingCard key={w.key} writing={w} />
        ))}
        {cases.length > 0 && (
          <div role="list" aria-label="Cases" className="flex flex-col gap-2">
            {cases.map((c) => (
              <CaseCard key={c.path} c={c} />
            ))}
          </div>
        )}
        {items.length === 0 && writing.length === 0 && cases.length === 0 && (
          <div className="flex flex-col items-start gap-2 px-1 py-2">
            <span className="text-sm text-muted-foreground">Nothing open here.</span>
            <Button size="sm" variant="outline" onClick={ask}>
              <Plus aria-hidden />
              New task
            </Button>
          </div>
        )}
        <div role="list" className="flex flex-col gap-2">
          {items.map((i) => (
            <RadarRow key={i.id} item={i} card />
          ))}
        </div>
      </Frame>
    </div>
  )
}

export function ProjectsBoard({ radar }: { radar: RadarPayload }): React.JSX.Element {
  const open = useMemo(() => radar.cases.filter((c) => !c.done), [radar.cases])
  const ranked = useMemo(
    // A note being written shows in its column, even one with nothing open yet.
    () =>
      withNamed(projectRows(radar.view), [
        ...radar.projectNames,
        ...radar.writing.map((w) => w.project ?? NO_PROJECT),
        ...open.map((c) => c.project ?? NO_PROJECT),
      ]),
    [radar.view, radar.projectNames, radar.writing, open],
  )
  const rows = useHeldOrder(ranked, radar.curator.at ?? '')
  const pan = usePan()
  const { expanded } = useExpandedCases()
  const { ref, zoom, reset } = useZoom()

  return (
    // The page around it is a scroll area too, which grows to fit its widest
    // child: without a width of its own the board would widen the page and
    // its last columns fall off the window, out of reach.
    <div>
      <ScrollArea className="w-full min-w-0 contain-inline-size">
        <div
          ref={ref}
          role="group"
          aria-label="Projects"
          className="flex min-w-full cursor-grab items-start gap-3 p-1 active:cursor-grabbing"
          style={{ zoom }}
          {...pan}
        >
          {rows.map((row) => (
            <Column
              key={row.name}
              row={row}
              cases={open.filter((c) => (c.project ?? NO_PROJECT) === row.name)}
              items={withoutFolded(row.items, open, expanded)}
              writing={radar.writing.filter((w) => (w.project ?? NO_PROJECT) === row.name)}
              limit={radar.projectItems}
            />
          ))}
        </div>
        <ScrollBar orientation="horizontal" />
      </ScrollArea>
      {zoom !== 1 && (
        <div className="sticky bottom-4 z-10 flex justify-end pt-2 pr-2">
          {/* The zoom as a number, which is also how to undo it. */}
          <IconButton label="Reset zoom to 100%" variant="secondary" size="xs" onClick={reset}>
            <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
          </IconButton>
        </div>
      )}
    </div>
  )
}
