/**
 * Bubbles that step aside. A stack keeps the spot the person gave it, but
 * where the page under that spot has something to use (a button, a tab, a
 * field, words), it is drawn at the nearest clear spot instead, and goes back
 * when its own spot is clear again. Nothing here is stored: the page decides
 * afresh each time it changes.
 */
import { useEffect, useRef, useState } from 'react'

export interface Point {
  x: number
  y: number
}

/** Where to draw a stack: `pref` when it is free, else the nearest free
 *  point on rings around it, kept `margin` inside the bounds. Falls back to
 *  `pref` when nothing near is free, so a busy page never sends a stack
 *  across the window. Pure: `free` says what is free. */
export function nearestFree(
  pref: Point,
  bounds: { width: number; height: number },
  free: (p: Point) => boolean,
  { step = 16, reach = 240, margin = 26 }: { step?: number; reach?: number; margin?: number } = {},
): Point {
  if (free(pref)) return pref
  const clampX = (x: number) => Math.min(bounds.width - margin, Math.max(margin, x))
  const clampY = (y: number) => Math.min(bounds.height - margin, Math.max(margin, y))
  for (let r = step; r <= reach; r += step) {
    const n = Math.max(8, Math.round((2 * Math.PI * r) / step))
    for (let k = 0; k < n; k++) {
      const a = (k / n) * 2 * Math.PI
      const p = { x: clampX(pref.x + r * Math.cos(a)), y: clampY(pref.y + r * Math.sin(a)) }
      if (free(p)) return p
    }
  }
  return pref
}

/** What a bubble must not sit on: what is pressed or typed in. An editor's
 *  whole area is not (its words are, below), nor is anything so large it is
 *  the page itself. */
const IN_USE = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="button"]',
  '[role="tab"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="option"]',
  '[role="slider"]',
  '[role="combobox"]',
  '[role="searchbox"]',
].join(', ')

/** Whether the page at a point (client px) holds something to use: a
 *  control, or words. */
function inUseAt(x: number, y: number, ours: Element, pageArea: number): boolean {
  const el = document.elementsFromPoint?.(x, y).find((e) => !ours.contains(e))
  if (el === undefined) return false
  const control = el.closest(IN_USE)
  if (control !== null && !ours.contains(control)) {
    const box = control.getBoundingClientRect()
    if (box.width * box.height < pageArea / 4) return true
  }
  for (const node of el.childNodes) {
    if (node.nodeType !== Node.TEXT_NODE || node.textContent?.trim() === '') continue
    const range = document.createRange()
    range.selectNodeContents(node)
    for (const r of range.getClientRects()) {
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true
    }
  }
  return false
}

/** How long the page must be still before the stacks are placed again. */
const SETTLE_MS = 140
/** The side of a cell the page is read in, px. */
const CELL = 12

export type Nudges = Record<string, Point>

/**
 * The offset each stack is drawn at, by id, from where it would be (`spots`,
 * its first bubble's centre in the layer, px). Read again whenever the page
 * changes; a stack that is open (under the pointer) or `held` keeps its
 * offset, so nothing moves while it is used.
 */
export function useNudges(
  layer: React.RefObject<HTMLElement | null>,
  spots: Record<string, Point>,
  size: number,
  held: boolean,
): Nudges {
  const [nudges, setNudges] = useState<Nudges>({})
  const latest = useRef({ spots, held, nudges })
  latest.current = { spots, held, nudges }
  const key = Object.entries(spots)
    .map(([id, p]) => `${id}:${Math.round(p.x)},${Math.round(p.y)}`)
    .join('|')

  useEffect(() => {
    const root = layer.current
    if (root === null) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const place = () => {
      const { spots, held, nudges } = latest.current
      if (held) return
      const box = root.getBoundingClientRect()
      if (box.width === 0) return
      const area = box.width * box.height
      // Each cell is read once per pass, however many spots ask about it.
      const cells = new Map<string, boolean>()
      const cellInUse = (cx: number, cy: number) => {
        const k = `${cx},${cy}`
        let v = cells.get(k)
        if (v === undefined) {
          v = inUseAt(box.left + (cx + 0.5) * CELL, box.top + (cy + 0.5) * CELL, root, area)
          cells.set(k, v)
        }
        return v
      }
      const half = size / 2 + 6
      const taken: Point[] = []
      const next: Nudges = {}
      for (const [id, pref] of Object.entries(spots)) {
        const open = root.querySelector(`[data-slot="stack"][data-stack="${id}"][data-open]`)
        if (open !== null) {
          next[id] = nudges[id] ?? { x: 0, y: 0 }
          taken.push({ x: pref.x + next[id].x, y: pref.y + next[id].y })
          continue
        }
        const free = (p: Point) => {
          if (taken.some((t) => Math.hypot(t.x - p.x, t.y - p.y) < size + 8)) return false
          for (
            let cy = Math.floor((p.y - half) / CELL);
            cy <= Math.floor((p.y + half) / CELL);
            cy++
          )
            for (
              let cx = Math.floor((p.x - half) / CELL);
              cx <= Math.floor((p.x + half) / CELL);
              cx++
            )
              if (cellInUse(cx, cy)) return false
          return true
        }
        const at = nearestFree(pref, box, free)
        taken.push(at)
        next[id] = { x: Math.round(at.x - pref.x), y: Math.round(at.y - pref.y) }
      }
      const same =
        Object.keys(next).length === Object.keys(nudges).length &&
        Object.entries(next).every(([id, p]) => nudges[id]?.x === p.x && nudges[id]?.y === p.y)
      if (!same) setNudges(next)
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(place, SETTLE_MS)
    }

    // The page changed (another tab, a panel opened, content loaded), or a
    // stack closed and may move again. The rest of what the dock draws is not
    // the page.
    const observer = new MutationObserver((records) => {
      if (records.some((r) => !root.contains(r.target) || r.attributeName === 'data-open'))
        schedule()
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-open'],
    })
    window.addEventListener('resize', schedule)
    document.addEventListener('scroll', schedule, true)
    schedule()
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      document.removeEventListener('scroll', schedule, true)
    }
  }, [layer, key, size, held])

  return nudges
}
