import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { MotionConfig } from 'motion/react'

import { Panel, PanelGroup, PanelSeparator } from '@/components/ui/motion-panels'
import { cn } from '@/lib/cn'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import {
  activeSplit,
  dropTab,
  entryOf,
  insertIntoActive,
  isSplit,
  MAX_SPLIT,
  openTab,
  type ShellWorkspace,
} from '@/state/shell-workspace'

import { isDestinationKey } from '@/state/tab-descriptor'

import { TabMark } from './tab-strip'
import { useTabLook } from './tab-look'
import {
  insertPreview,
  notePlaced,
  slotAt,
  TAB_MIME,
  tabDragAtom,
  type DropSlot,
} from './use-tab-drag'

const MIN_MEMBER = 240

type Role = 'start' | 'fill' | 'end' | 'end2'

function roles(count: number): Role[] {
  if (count <= 1) return ['fill']
  if (count === 2) return ['fill', 'end']
  if (count === 3) return ['start', 'fill', 'end']
  return ['start', 'fill', 'end', 'end2']
}

export interface MemberSlot {
  key: string
  share: number
}

type Slot = { member: MemberSlot; ghost: boolean }

function percent(share: number): `${number}%` {
  return `${Math.round(share * 10000) / 100}%`
}

interface Geometry {
  keys: string[]
  edges: number[]
}

type Preview =
  | {
      kind: 'insert'
      index: number
      gapStart: number
      gapWidth: number
      spans: { offset: number; width: number }[]
      boundaries: number[]
      fills: string | null
    }
  | { kind: 'move'; index: number; from: number }
  | { kind: 'replace'; index: number }

const SLIDE = 'motion-slide motion-reduce:transition-none'

export function SplitView({
  entryId,
  members,
  renderMember,
  onShareChange,
}: {
  entryId: string | null
  members: readonly MemberSlot[]
  renderMember: (key: string) => ReactNode
  onShareChange: (key: string, share: number) => void
}) {
  const [ws, setWs] = useAtom(shellWorkspaceAtom)
  const drag = useAtomValue(tabDragAtom)
  const dragging =
    ws.destination === null && drag !== null && !isDestinationKey(drag.key) ? drag.key : null
  const setDrag = useSetAtom(tabDragAtom)
  const look = useTabLook()

  const [landing, setLanding] = useState(false)
  const [landings, setLandings] = useState(0)

  const [before, setBefore] = useState({ entryId, members })
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  const [ghosts, setGhosts] = useState<{ member: MemberSlot; at: number }[]>([])

  if (before.members !== members || before.entryId !== entryId) {
    setBefore({ entryId, members })
    if (before.entryId !== entryId || landing) {
      if (ghosts.length > 0) setGhosts([])
      if (entering.size > 0) setEntering(new Set())
    } else {
      const keys = new Set(members.map((m) => m.key))
      const old = new Set(before.members.map((m) => m.key))
      const layoutBefore = roles(before.members.length)
      const leaving = before.members
        .map((member, at) => ({ member, at }))
        .filter(({ member, at }) => !keys.has(member.key) && layoutBefore[at] !== 'fill')
      const layoutNow = roles(members.length + leaving.length)
      const arriving = members.filter(
        (member, at) => !old.has(member.key) && layoutNow[at] !== 'fill',
      )
      if (leaving.length > 0) setGhosts((g) => [...g, ...leaving])
      if (arriving.length > 0) {
        setEntering((e) => new Set([...e, ...arriving.map((m) => m.key)]))
      }
    }
  }

  useEffect(() => {
    if (entering.size === 0) return
    const frame = requestAnimationFrame(() => setEntering(new Set()))
    return () => cancelAnimationFrame(frame)
  }, [entering])

  useEffect(() => {
    if (!landing) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setLanding(false))
    })
    return () => cancelAnimationFrame(frame)
  }, [landing])

  function bury(key: string) {
    setGhosts((g) => g.filter((ghost) => ghost.member.key !== key))
  }
  useEffect(() => {
    if (ghosts.length === 0) return
    const timer = window.setTimeout(() => setGhosts([]), 600)
    return () => window.clearTimeout(timer)
  }, [ghosts])

  const area = useRef<HTMLDivElement>(null)
  const geometry = useRef<Geometry | null>(null)
  const under = useRef<{ id: string | null; next: ShellWorkspace | null }>({
    id: null,
    next: null,
  })
  const [preview, setPreview] = useState<Preview | null>(null)

  useEffect(() => {
    if (dragging === null) {
      geometry.current = null
      under.current = { id: null, next: null }
      setPreview(null)
      return
    }
    const over = () => setDrag(null)
    window.addEventListener('pointermove', over)
    return () => window.removeEventListener('pointermove', over)
  }, [dragging, setDrag])

  function measure(): Geometry | null {
    const root = area.current
    if (root === null) return null
    const left = root.getBoundingClientRect().left
    const bodies = [...root.querySelectorAll<HTMLElement>('[data-preview-member]')]
    if (bodies.length === 0) return null
    const rects = bodies.map((body) => body.getBoundingClientRect())
    return {
      keys: bodies.map((body) => body.dataset.previewMember!),
      edges: [...rects.map((rect) => rect.left - left), rects[rects.length - 1]!.right - left],
    }
  }

  function plan(
    key: string,
    slot: DropSlot,
    at: Geometry,
  ): { next: ShellWorkspace; show: Preview } | null {
    if (ws.active === null) {
      const next = openTab(ws, key)
      return next === ws ? null : { next, show: { kind: 'replace', index: 0 } }
    }
    const split = activeSplit(ws)
    if (slot.kind === 'replace') {
      const target = at.keys[slot.index]
      if (target === undefined) return null
      const next = dropTab(ws, key, target, 'center')
      return next === ws ? null : { next, show: slot }
    }
    const next = insertIntoActive(ws, key, slot.index)
    if (next === ws) return null
    const from = split === null ? -1 : split.views.indexOf(key)
    if (from !== -1) {
      return { next, show: { kind: 'move', index: slot.index, from } }
    }
    const landed = entryOf(next, key)
    const fills =
      split === null && isSplit(landed) ? (landed.views.find((v) => v !== key) ?? null) : null
    return {
      next,
      show: {
        kind: 'insert',
        index: slot.index,
        ...insertPreview(at.edges, slot.index),
        fills: fills !== null && !at.keys.includes(fills) ? fills : null,
      },
    }
  }

  function track(event: DragEvent<HTMLDivElement>): boolean {
    if (dragging === null || !event.dataTransfer.types.includes(TAB_MIME)) {
      return false
    }
    geometry.current ??= measure()
    const at = geometry.current
    if (at === null) return false
    const left = area.current?.getBoundingClientRect().left ?? 0
    const full = (activeSplit(ws)?.views.length ?? 0) >= MAX_SPLIT
    const slot = slotAt(event.clientX - left, at.edges, full)
    const id = slot === null ? null : `${slot.kind}:${slot.index}`
    if (id !== under.current.id) {
      const planned = slot === null ? null : plan(dragging, slot, at)
      under.current = { id, next: planned?.next ?? null }
      setPreview(planned?.show ?? null)
    }
    return under.current.next !== null
  }

  function leave() {
    under.current = { id: null, next: null }
    setPreview(null)
  }

  const catcher =
    dragging === null ? null : (
      <div
        data-drop-target=""
        data-drop-slot={preview === null ? undefined : `${preview.kind}:${preview.index}`}
        className="absolute inset-0 z-40"
        onDragOver={(event) => {
          if (!track(event)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
        }}
        onDragLeave={(event) => {
          const to = event.relatedTarget
          if (!(to instanceof Node) || !event.currentTarget.contains(to)) {
            leave()
          }
        }}
        onDrop={(event) => {
          const ok = track(event)
          const next = under.current.next
          leave()
          setDrag(null)
          if (!ok || next === null) return
          event.preventDefault()
          setLanding(true)
          setLandings((n) => n + 1)
          notePlaced(next)
          setWs(next)
        }}
      />
    )

  const spans = new Map<string, { offset: number; width: number }>()
  if (preview?.kind === 'insert' && geometry.current !== null) {
    geometry.current.keys.forEach((key, i) => {
      const span = preview.spans[i]
      if (span !== undefined) spans.set(key, span)
    })
  }

  const slots: Slot[] = members.map((member) => ({ member, ghost: false }))
  for (const { member, at } of [...ghosts].sort((a, b) => a.at - b.at)) {
    if (members.some((m) => m.key === member.key)) continue
    slots.splice(Math.min(at, slots.length), 0, { member, ghost: true })
  }
  const layout = roles(slots.length)
  const count = slots.length
  const maxSize = count === 2 ? '75%' : count === 3 ? '45%' : '35%'

  function separatorShift(at: number): number | 'hidden' | undefined {
    if (preview?.kind !== 'insert') return undefined
    if (at === preview.index) return 'hidden'
    return preview.boundaries[at]
  }

  const children: ReactNode[] = []
  slots.forEach(({ member, ghost }, index) => {
    const role = layout[index]!
    if (role === 'fill' && index > 0) {
      children.push(
        <LineSeparator key="sep-start" shift={separatorShift(index)} landing={landing} />,
      )
    }
    if (role === 'end' || role === 'end2') {
      children.push(
        <LineSeparator key={`sep-${role}`} shift={separatorShift(index)} landing={landing} />,
      )
    }
    const span = ghost ? undefined : spans.get(member.key)
    const body = (
      <div
        data-preview-member={ghost ? undefined : member.key}
        data-tab={ghost ? undefined : member.key}
        style={
          span === undefined
            ? undefined
            : ({
                '--span-left': `${span.offset}px`,
                '--span-width': `${span.width}px`,
              } as CSSProperties)
        }
        className={cn(
          'flex h-full min-h-0 min-w-0',
          dragging !== null ? 'absolute inset-y-0 left-0 w-full' : 'relative w-full',
          span !== undefined && 'left-(--span-left) w-(--span-width)',
          landing ? 'transition-none' : SLIDE,
        )}
      >
        {ghost ? null : renderMember(member.key)}
      </div>
    )
    if (role === 'fill') {
      children.push(
        <Panel
          key="fill"
          className={
            dragging !== null ? 'relative min-h-0 min-w-0 overflow-visible!' : 'min-h-0 min-w-0'
          }
        >
          {body}
        </Panel>,
      )
    } else {
      children.push(
        <Panel
          key={role}
          size={percent(member.share)}
          minSize={MIN_MEMBER}
          maxSize={maxSize}
          collapsed={ghost || entering.has(member.key)}
          onFoldEnd={ghost ? () => bury(member.key) : undefined}
          onSizeChange={(size) => {
            if (!ghost) {
              onShareChange(member.key, Number.parseFloat(size) / 100)
            }
          }}
          className={dragging !== null ? 'relative min-h-0 overflow-visible!' : 'min-h-0'}
        >
          {body}
        </Panel>,
      )
    }
  })

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={area}
        data-split={members.length > 1 || undefined}
        className="relative flex min-h-0 min-w-0 flex-1"
      >
        <PanelGroup
          key={landings}
          orientation="horizontal"
          reorder={false}
          className="min-h-0 min-w-0 flex-1"
          data-pane-count={members.length}
        >
          {children}
        </PanelGroup>
        {dragging === null ? null : (
          <DropPreview
            preview={preview}
            geometry={geometry.current}
            dragged={look(dragging)}
            fills={
              preview?.kind === 'insert' && preview.fills !== null ? look(preview.fills) : null
            }
          />
        )}
        {catcher}
      </div>
    </MotionConfig>
  )
}

function DropPreview({
  preview,
  geometry,
  dragged,
  fills,
}: {
  preview: Preview | null
  geometry: Geometry | null
  dragged: ReturnType<ReturnType<typeof useTabLook>>
  fills: ReturnType<ReturnType<typeof useTabLook>> | null
}) {
  const open = preview?.kind === 'insert'
  const [last, setLast] = useState<{ start: number; width: number } | null>(null)
  const [wasOpen, setWasOpen] = useState(false)
  if (open && (last?.start !== preview.gapStart || last.width !== preview.gapWidth)) {
    setLast({ start: preview.gapStart, width: preview.gapWidth })
  }
  if (open !== wasOpen) setWasOpen(open)
  const gap = open ? { start: preview.gapStart, width: preview.gapWidth } : last
  const total = geometry === null ? 0 : geometry.edges[geometry.edges.length - 1]!
  const span = (index: number) =>
    geometry === null
      ? null
      : {
          left: geometry.edges[index]!,
          width: geometry.edges[index + 1]! - geometry.edges[index]!,
        }
  const replaced = preview?.kind === 'replace' ? span(preview.index) : null
  const moving = preview?.kind === 'move' ? span(preview.from) : null
  const rest =
    open && fills !== null
      ? preview.index === 0
        ? { left: preview.gapWidth, width: total - preview.gapWidth }
        : { left: 0, width: total - preview.gapWidth }
      : null

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-30">
      {gap === null ? null : (
        <div
          data-drop-gap=""
          style={
            {
              '--gap-width': `${gap.width}px`,
              '--gap-start': `${gap.start}px`,
            } as CSSProperties
          }
          className={cn(
            'absolute inset-y-0 left-0 w-(--gap-width) translate-x-(--gap-start) p-1.5',
            open ? 'opacity-100' : 'opacity-0',
            open && wasOpen ? 'motion-slide' : 'motion-fade',
            'motion-reduce:transition-none',
          )}
        >
          <DropLabel tab={dragged} className="bg-muted/40 border-border border border-dashed" />
        </div>
      )}
      {rest === null ? null : (
        <Box at={rest}>
          <DropLabel tab={fills!} className="bg-muted ring-border ring-1" />
        </Box>
      )}
      {replaced === null ? null : (
        <Box at={replaced} key={`replace-${preview!.index}`}>
          <DropLabel tab={dragged} className="bg-muted ring-primary/50 ring-2" />
        </Box>
      )}
      {moving === null || preview?.kind !== 'move' || geometry === null ? null : (
        <>
          <Box at={moving}>
            <div className="bg-background/50 size-full" />
          </Box>
          <div
            data-drop-line=""
            style={
              {
                '--line-left': `${geometry.edges[preview.index]! - 1}px`,
              } as CSSProperties
            }
            className="bg-primary absolute inset-y-1.5 left-(--line-left) w-0.5 rounded-full"
          />
        </>
      )}
    </div>
  )
}

function Box({ at, children }: { at: { left: number; width: number }; children: ReactNode }) {
  return (
    <div
      style={
        {
          '--box-left': `${at.left}px`,
          '--box-width': `${at.width}px`,
        } as CSSProperties
      }
      className="motion-in-fade absolute inset-y-0 left-(--box-left) w-(--box-width) p-1.5"
    >
      {children}
    </div>
  )
}

function DropLabel({
  tab,
  className,
}: {
  tab: ReturnType<ReturnType<typeof useTabLook>>
  className?: string
}) {
  return (
    <div
      className={cn(
        'type-label flex size-full items-center justify-center gap-2 overflow-hidden px-4',
        className,
      )}
    >
      <TabMark tab={tab} />
      <span className="truncate">{tab.title}</span>
    </div>
  )
}

function LineSeparator({ shift, landing }: { shift?: number | 'hidden'; landing: boolean }) {
  return <PanelSeparator variant="line" aria-label="Resize view" shift={shift} landing={landing} />
}
