/**
 * The empty view's arcade: a dot grid that melts into the pane behind its
 * content, where the vault's Holis play Paper run (`paper-run.ts`) by
 * themselves; and, once someone takes control (`ArcadeTakeControl`), the
 * same board over the whole pane at full brightness, with a thin HUD along
 * its top.
 *
 * Ported from MonoCode's `features/terminal/ui/TerminalGridBackground.tsx`
 * (https://github.com/hardbeat920/monocode), MIT License, Copyright (c) 2026
 * Nick; see license in this folder. The canvas renderer is theirs: the stamped
 * cells, the cell outlines blitted from a canvas of their own, the sprites,
 * the eased speech bubble, the frame-capped loop, take-control and Escape.
 * Holi's changes: one game, so no slider; its own cast drawn as the Holis'
 * pixel personas (normal in the light theme, the superhero in the dark); colours read off the theme's tokens; a keep-out the content
 * marks (`data-arcade-keepout`); no autoplay under reduced motion; the loop
 * parks while the view is hidden or off screen; the take-control pill lives
 * in the content's flow rather than over it; and the HUD and the pill are
 * Holi's own components.
 */
import { forwardRef, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'

import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { heroModeNow } from '@/composites/pixel-persona/hero-mode'
import { cropBox, personaRuns, type Frame } from '@/composites/pixel-persona/personas'
import { cn } from '@/lib/cn'

import {
  ARCADE_MODES,
  type ArcadeCastMember,
  type ArcadeMode,
  type ArcadeSprite,
  type CellRect,
  type GridArcade,
} from './grid-arcade'
import { createPaperRun, stackScore } from './paper-run'
import { ArcadeScoreboard } from './arcade-scoreboard'
import { slowerMode } from './scoreboard'
import { drawSpeechBubble } from './speech-bubble'
import { useScoreboard } from './use-scoreboard'

const CELL = 6
const GAP = 1
const PITCH = CELL + GAP
/** The cell outlines: there, and no more. */
const BORDER_OPACITY = 0.04
const PEAK_OPACITY = 0.72
/** Idle, the board sits behind what you read: this much of a game's light. */
const IDLE_DIM = 0.3
/** The Holis themselves are paint, so they dim harder than the cells. */
const IDLE_SPRITE_DIM = 0.4
const BUBBLE_OPACITY = 0.95
const IDLE_BUBBLE_OPACITY = 0.7

/**
 * Idle, the board melts into the pane rather than reading as a layer: it
 * holds the top two-fifths, fading out at their foot the way the files
 * sidebar's rows do, so the rest of the pane is the content's alone; and it
 * is softened at the sides.
 */
const IDLE_STYLE = {
  '--idle-mask':
    'linear-gradient(to bottom, #000 calc(40% - 6rem), transparent 40%), linear-gradient(to right, transparent, #000 10%, #000 90%, transparent)',
  '--idle-blur': '0.6px',
} as CSSProperties
/** Under the logo (the keep-out): a whisper of the board. */
const KEEP_DIM = 0.12
/** Cells over which the keep-out's dimming eases back to the open board. */
const KEEP_FEATHER = 6
/** How hard the bubble chases its speaker; sprites move cell by cell. */
const BUBBLE_EASE = 0.2
const FRAME_MS = 33

const HEADING: Record<string, { x: number; y: number }> = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  w: { x: 0, y: -1 },
  a: { x: -1, y: 0 },
  s: { x: 0, y: 1 },
  d: { x: 1, y: 0 },
}

/** A conflict, in pixels of a 5×5 box: a cross, the shape of "these disagree". */
const CONFLICT_ART = ['#...#', '.#.#.', '..#..', '.#.#.', '#...#']

const MODE_LABEL: Record<ArcadeMode, string> = {
  low: 'Slow',
  mid: 'Steady',
  hard: 'Fast',
}

/** The theme's colours, as CSS colour strings the canvas takes directly.
 *  The tokens are oklch(), so they are never parsed into numbers: the canvas
 *  is handed the string, and opacity goes through `globalAlpha`. */
type Ink = { fg: string; surface: string; alert: string }

function readInk(probe: HTMLElement | null): Ink {
  if (!probe) {
    return { fg: 'CanvasText', surface: 'Canvas', alert: 'CanvasText' }
  }
  const style = getComputedStyle(probe)
  return {
    fg: style.color,
    surface: style.backgroundColor,
    alert: style.borderTopColor,
  }
}

/**
 * The personas, pre-drawn: one small canvas per character, frame and theme,
 * painted once from its runs the first time the board meets it, so a frame
 * only blits. A sprite pixel is one CSS pixel (whole device pixels at any
 * whole devicePixelRatio), which keeps the figure sharp and about a tile wide.
 */
const FIGURE = cropBox('full')
type Frames = Record<'rest' | 'walk' | 'talkA' | 'talkB', HTMLCanvasElement>
const FRAMES: Record<keyof Frames, Frame> = {
  rest: { pose: 'rest', mouth: 'smile', blink: false },
  walk: { pose: 'rest', mouth: 'closed', blink: false },
  talkA: { pose: 'waveA', mouth: 'open', blink: false },
  talkB: { pose: 'waveB', mouth: 'smile', blink: false },
}
/** ms a waving frame holds while a Holi talks. */
const WAVE_MS = 200
const atlas = [new Map<string, Frames>(), new Map<string, Frames>()] as const

function figure(mascot: string, hero: boolean): Frames {
  const sheet = atlas[hero ? 1 : 0]
  const hit = sheet.get(mascot)
  if (hit) return hit
  const paint = (frame: Frame) => {
    const canvas = document.createElement('canvas')
    canvas.width = FIGURE.w
    canvas.height = FIGURE.h
    const ctx = canvas.getContext('2d')
    if (!ctx) return canvas
    for (const run of personaRuns(mascot, frame, hero, 'full')) {
      ctx.fillStyle = run.fill
      ctx.fillRect(run.x - FIGURE.x, run.y - FIGURE.y, run.w, 1)
    }
    return canvas
  }
  const frames: Frames = {
    rest: paint(FRAMES.rest),
    walk: paint(FRAMES.walk),
    talkA: paint(FRAMES.talkA),
    talkB: paint(FRAMES.talkB),
  }
  sheet.set(mascot, frames)
  return frames
}

/** A Holi's persona, centred on its tile: facing the way it walks, a pixel
 *  up mid-step, waving while it talks. */
function drawHoli(
  ctx: CanvasRenderingContext2D,
  sprite: Extract<ArcadeSprite, { kind: 'holi' }>,
  hero: boolean,
  now: number,
) {
  const frames = figure(sprite.mascot, hero)
  const image =
    sprite.frame === 'talk'
      ? Math.floor(now / WAVE_MS) % 2 === 0
        ? frames.talkA
        : frames.talkB
      : sprite.frame === 'walk'
        ? frames.walk
        : frames.rest
  // Whole CSS pixels, so a sprite pixel never straddles two device pixels.
  const left = Math.round(sprite.cx * PITCH + CELL / 2 - 16)
  const top =
    Math.round(sprite.cy * PITCH + CELL / 2 - 16) + FIGURE.y - (sprite.frame === 'walk' ? 1 : 0)
  if (sprite.dx < 0) {
    ctx.save()
    ctx.translate(left + FIGURE.w, 0)
    ctx.scale(-1, 1)
    ctx.drawImage(image, 0, top, FIGURE.w, FIGURE.h)
    ctx.restore()
  } else {
    ctx.drawImage(image, left, top, FIGURE.w, FIGURE.h)
  }
}

/** A carried paper, in its Holi's colour: a page with its corner turned, or
 *  a checkbox. */
function drawPaper(
  ctx: CanvasRenderingContext2D,
  sprite: Extract<ArcadeSprite, { kind: 'paper' }>,
) {
  const side = sprite.size * PITCH
  const px = sprite.cx * PITCH + CELL / 2
  const py = sprite.cy * PITCH + CELL / 2
  ctx.fillStyle = sprite.color
  ctx.strokeStyle = sprite.color
  if (sprite.paper === 'task') {
    const s = side * 0.7
    ctx.lineWidth = 2
    ctx.strokeRect(px - s / 2 + 1, py - s / 2 + 1, s - 2, s - 2)
    return
  }
  const w = side * 0.7
  const h = side * 0.9
  const fold = w * 0.35
  const x = px - w / 2
  const y = py - h / 2
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x + w - fold, y)
  ctx.lineTo(x + w, y + fold)
  ctx.lineTo(x + w, y + h)
  ctx.lineTo(x, y + h)
  ctx.closePath()
  ctx.fill()
}

function drawConflict(
  ctx: CanvasRenderingContext2D,
  sprite: Extract<ArcadeSprite, { kind: 'conflict' }>,
  fill: string,
) {
  const span = sprite.size * PITCH * 0.7
  const unit = span / 5
  const left = sprite.cx * PITCH + CELL / 2 - span / 2
  const top = sprite.cy * PITCH + CELL / 2 - span / 2
  ctx.fillStyle = fill
  CONFLICT_ART.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === '#') {
        ctx.fillRect(left + x * unit, top + y * unit, unit, unit)
      }
    }
  })
}

export function HoliArcade({
  cast,
  playing,
  displayed = true,
  onRelease,
  className,
}: {
  /** The vault's Holis; empty brings the board's default cast. */
  cast: readonly ArcadeCastMember[]
  /** Someone has taken control (`ArcadeTakeControl`): the board covers the
   *  pane at full brightness and takes the keys. */
  playing: boolean
  /** Whether the owning launcher is displayed rather than parked. */
  displayed?: boolean
  /** Escape or Release: the only ways out. */
  onRelease: () => void
  className?: string
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const probeRef = useRef<HTMLSpanElement>(null)
  const arcadeRef = useRef<GridArcade | null>(null)
  const playingRef = useRef(false)
  const displayedRef = useRef(displayed)
  displayedRef.current = displayed
  const scoreRef = useRef(0)
  const carryRef = useRef(0)
  /** Wakes the loop from outside the effect (take control, say). */
  const kickRef = useRef<() => void>(() => undefined)
  const pauseRef = useRef<() => void>(() => undefined)
  /** Measures the keep-out again: a game in play has none, since the
   *  board covers the logo then. */
  const refreshRef = useRef<() => void>(() => undefined)
  const [score, setScore] = useState(0)
  const [carrying, setCarrying] = useState(0)
  const [mode, setMode] = useState<ArcadeMode>('mid')
  const modeRef = useRef(mode)
  modeRef.current = mode
  /** The slowest speed this run has been played at: what it counts as on
   *  the scoreboard (`slowerMode`). */
  const runModeRef = useRef<ArcadeMode>(mode)
  const board = useScoreboard()
  const recordRef = useRef(board.record)
  recordRef.current = board.record
  const onReleaseRef = useRef(onRelease)
  onReleaseRef.current = onRelease

  // The cast follows the vault without restarting the loop.
  useEffect(() => {
    arcadeRef.current?.setCast(cast)
  }, [cast])

  /** Hand the board over, or take it back: on the arcade, then wake the
   *  loop. The keep-out goes while a game is on, since it covers the logo. */
  useEffect(() => {
    const arcade = arcadeRef.current
    if (playing === playingRef.current) return
    playingRef.current = playing
    refreshRef.current()
    // A run ends on release: a new best goes on the vault's scoreboard.
    if (!playing) {
      const finished = scoreRef.current
      const runMode = runModeRef.current
      void recordRef.current(runMode, finished).then(
        (best) => {
          if (best !== null) toast.success(`New best at ${MODE_LABEL[runMode]}: ${best}`)
        },
        () => toast.error('Couldn’t save your score to the vault.'),
      )
    }
    runModeRef.current = modeRef.current
    scoreRef.current = 0
    carryRef.current = 0
    setScore(0)
    setCarrying(0)
    if (playing) {
      arcade?.setMode(modeRef.current)
      arcade?.takeControl()
      if (displayed) rootRef.current?.focus()
    } else {
      arcade?.releaseControl()
    }
    kickRef.current()
  }, [displayed, playing])

  const release = useCallback(() => onReleaseRef.current(), [])

  useEffect(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!root || !canvas || !ctx) return

    const arcade = createPaperRun()
    arcade.setCast(cast)
    arcadeRef.current = arcade

    // The cell outlines never move, so they're stroked once here and
    // blitted each frame instead of thousands of strokeRects per paint.
    const gridCanvas = document.createElement('canvas')
    const gridCtx = gridCanvas.getContext('2d')
    const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const schemeQuery = window.matchMedia('(prefers-color-scheme: dark)')

    let raf = 0
    let cols = 0
    let rows = 0
    let width = 0
    let height = 0
    let stamp = new Float32Array(0)
    /** 1 for a cell in the open, `KEEP_DIM` under the logo. */
    let shade = new Float32Array(0)
    let ink = readInk(probeRef.current)
    let lastFrame = 0
    let onScreen = true
    let bubbleAt: { x: number; y: number } | null = null
    let hero = heroModeNow()

    const drawGrid = () => {
      if (!gridCtx || width <= 0 || height <= 0) return
      const dpr = window.devicePixelRatio || 1
      gridCanvas.width = Math.floor(width * dpr)
      gridCanvas.height = Math.floor(height * dpr)
      gridCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
      gridCtx.clearRect(0, 0, width, height)
      gridCtx.lineWidth = 1
      gridCtx.strokeStyle = ink.fg
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          // Faded out under the logo, so it keeps its own dots and the
          // board has no hard edge around it.
          const under = shade[y * cols + x] ?? 1
          if (under <= KEEP_DIM) continue
          gridCtx.globalAlpha = BORDER_OPACITY * under
          gridCtx.strokeRect(x * PITCH + 0.5, y * PITCH + 0.5, CELL - 1, CELL - 1)
        }
      }
      gridCtx.globalAlpha = 1
    }

    /** The cells under what the content marks `data-arcade-keepout`, with
     *  a cell of margin: the board dims there and puts nothing in it. */
    const measureKeepOut = () => {
      const host = root.parentElement
      const box = root.getBoundingClientRect()
      const rects: CellRect[] = []
      shade = new Float32Array(cols * rows).fill(1)
      if (playingRef.current) {
        arcade.setKeepOut(rects)
        return
      }
      host?.querySelectorAll('[data-arcade-keepout]').forEach((el) => {
        const r = el.getBoundingClientRect()
        if (r.width <= 0 || r.height <= 0) return
        const x0 = Math.max(0, Math.floor((r.left - box.left) / PITCH) - 1)
        const y0 = Math.max(0, Math.floor((r.top - box.top) / PITCH) - 1)
        const x1 = Math.min(cols, Math.ceil((r.right - box.left) / PITCH) + 1)
        const y1 = Math.min(rows, Math.ceil((r.bottom - box.top) / PITCH) + 1)
        if (x1 <= x0 || y1 <= y0) return
        rects.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
        // Dim inside, easing back to full over `KEEP_FEATHER` cells out.
        const fx0 = Math.max(0, x0 - KEEP_FEATHER)
        const fy0 = Math.max(0, y0 - KEEP_FEATHER)
        const fx1 = Math.min(cols, x1 + KEEP_FEATHER)
        const fy1 = Math.min(rows, y1 + KEEP_FEATHER)
        for (let y = fy0; y < fy1; y++) {
          for (let x = fx0; x < fx1; x++) {
            const out = Math.max(x0 - x, x - (x1 - 1), y0 - y, y - (y1 - 1), 0)
            const t = Math.min(1, out / KEEP_FEATHER)
            const value = KEEP_DIM + (1 - KEEP_DIM) * t * t
            const at = y * cols + x
            shade[at] = Math.min(shade[at] ?? 1, value)
          }
        }
      })
      arcade.setKeepOut(rects)
    }

    const still = () => reducedQuery.matches && !playingRef.current

    // Hidden views collapse to zero size, so the loop parks itself there and
    // the resize observer wakes it once the pane shows again.
    const start = () => {
      if (raf || document.hidden || !onScreen || !displayedRef.current) return
      if (width <= 0 || height <= 0) return
      if (still()) {
        paintStill()
        return
      }
      lastFrame = 0
      raf = requestAnimationFrame(draw)
    }
    kickRef.current = start
    pauseRef.current = () => {
      cancelAnimationFrame(raf)
      raf = 0
      lastFrame = 0
    }

    const layout = () => {
      if (!displayedRef.current) return
      const rect = root.getBoundingClientRect()
      width = rect.width
      height = rect.height
      if (width <= 0 || height <= 0) {
        // Narrowed out of sight mid-game: give the view back.
        if (playingRef.current) onReleaseRef.current()
        return
      }

      const dpr = window.devicePixelRatio || 1
      const nextCols = Math.ceil(width / PITCH)
      const nextRows = Math.ceil(height / PITCH)
      canvas.width = Math.floor(width * dpr)
      canvas.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      cols = nextCols
      rows = nextRows
      measureKeepOut()
      arcade.resize(nextCols, nextRows)
      drawGrid()
      start()
    }

    /** Reduced motion and nobody playing: the grid, standing still. */
    const paintStill = () => {
      ctx.clearRect(0, 0, width, height)
      if (gridCanvas.width > 0) ctx.drawImage(gridCanvas, 0, 0, width, height)
    }

    const paint = () => {
      const controlled = arcade.controlled()
      const dim = controlled ? 1 : IDLE_DIM
      if (stamp.length === cols * rows) stamp.fill(0)
      else stamp = new Float32Array(cols * rows)
      arcade.stamp(stamp, cols, rows)

      const fade = arcade.fade()
      ctx.clearRect(0, 0, width, height)

      const peak = PEAK_OPACITY * dim
      ctx.fillStyle = ink.fg
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const at = y * cols + x
          const opacity = (stamp[at] ?? 0) * peak * (controlled ? 1 : (shade[at] ?? 1))
          if (opacity > 0.02) {
            ctx.globalAlpha = opacity
            ctx.fillRect(x * PITCH, y * PITCH, CELL, CELL)
          }
        }
      }
      ctx.globalAlpha = 1
      if (fade > 0 && gridCanvas.width > 0) {
        ctx.globalAlpha = fade
        ctx.drawImage(gridCanvas, 0, 0, width, height)
        ctx.globalAlpha = 1
      }

      const spriteDim = controlled ? 1 : IDLE_SPRITE_DIM
      const now = performance.now()
      ctx.imageSmoothingEnabled = false
      for (const sprite of arcade.sprites()) {
        const cell = Math.round(sprite.cy) * cols + Math.round(sprite.cx)
        const under = controlled ? 1 : (shade[cell] ?? 1)
        const opacity = sprite.alpha * spriteDim * under
        if (opacity <= 0.02) continue
        ctx.globalAlpha = opacity
        if (sprite.kind === 'holi') drawHoli(ctx, sprite, hero, now)
        else if (sprite.kind === 'paper') drawPaper(ctx, sprite)
        else drawConflict(ctx, sprite, ink.alert)
      }
      ctx.globalAlpha = 1

      const bubble = arcade.speechBubble()
      if (!bubble) {
        bubbleAt = null
        return
      }

      const target = { x: bubble.x * PITCH, y: bubble.y * PITCH }
      // Ease towards the speaker, but snap when they wrap round the edge
      // so the bubble doesn't sail across the whole canvas to catch up.
      const wrapped =
        bubbleAt &&
        (Math.abs(target.x - bubbleAt.x) > width / 3 ||
          Math.abs(target.y - bubbleAt.y) > height / 3)
      bubbleAt =
        !bubbleAt || wrapped
          ? target
          : {
              x: bubbleAt.x + (target.x - bubbleAt.x) * BUBBLE_EASE,
              y: bubbleAt.y + (target.y - bubbleAt.y) * BUBBLE_EASE,
            }

      drawSpeechBubble(
        ctx,
        bubble.text,
        bubbleAt.x,
        bubbleAt.y,
        CELL,
        { width, height },
        bubble.alpha * (controlled ? BUBBLE_OPACITY : IDLE_BUBBLE_OPACITY),
        { fg: ink.fg, bg: ink.surface, accent: bubble.accent },
      )
    }

    function draw(time: number) {
      if (document.hidden || !onScreen || !displayedRef.current || width <= 0 || height <= 0) {
        raf = 0
        return
      }
      if (still()) {
        raf = 0
        paintStill()
        return
      }
      raf = requestAnimationFrame(draw)
      if (time - lastFrame < FRAME_MS) return
      // A long gap (a parked loop waking) counts as one frame, not a burst.
      const dt = lastFrame ? Math.min(time - lastFrame, 100) : FRAME_MS
      lastFrame = time

      arcade.step(dt)
      paint()

      if (!playingRef.current) return
      const nextScore = arcade.score()
      if (nextScore !== scoreRef.current) {
        scoreRef.current = nextScore
        setScore(nextScore)
      }
      const nextCarry = arcade.carrying()
      if (nextCarry !== carryRef.current) {
        carryRef.current = nextCarry
        setCarrying(nextCarry)
      }
    }

    refreshRef.current = () => {
      if (width <= 0 || height <= 0) return
      measureKeepOut()
      drawGrid()
    }

    const recolour = () => {
      ink = readInk(probeRef.current)
      hero = heroModeNow()
      drawGrid()
      if (still()) paintStill()
    }

    layout()

    document.addEventListener('visibilitychange', start)
    reducedQuery.addEventListener('change', start)
    schemeQuery.addEventListener('change', recolour)

    const resizeObserver = new ResizeObserver(layout)
    resizeObserver.observe(root)
    root.parentElement
      ?.querySelectorAll('[data-arcade-keepout]')
      .forEach((el) => resizeObserver.observe(el))

    // The content scrolls over a board that stays put, so the logo moves.
    const host = root.parentElement
    const onScroll = () => {
      measureKeepOut()
      drawGrid()
      if (still()) paintStill()
    }
    host?.addEventListener('scroll', onScroll, { capture: true, passive: true })

    const visibility = new IntersectionObserver((entries) => {
      onScreen = entries.some((entry) => entry.isIntersecting)
      start()
    })
    visibility.observe(root)

    // The theme is a class and a `data-theme` on <html>; the glass is a
    // `data-glass`. Any of them can change the tokens.
    const themeObserver = new MutationObserver(recolour)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-glass'],
    })

    return () => {
      cancelAnimationFrame(raf)
      kickRef.current = () => undefined
      pauseRef.current = () => undefined
      refreshRef.current = () => undefined
      document.removeEventListener('visibilitychange', start)
      reducedQuery.removeEventListener('change', start)
      schemeQuery.removeEventListener('change', recolour)
      host?.removeEventListener('scroll', onScroll, { capture: true })
      resizeObserver.disconnect()
      visibility.disconnect()
      themeObserver.disconnect()
      arcadeRef.current = null
    }
    // The cast is handed over by its own effect; this one runs once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (displayed) {
      kickRef.current()
      return
    }
    // Park the loop immediately; a later display starts with a fresh frame
    // timestamp, so time spent hidden is never simulated as a burst.
    pauseRef.current()
  }, [displayed])

  const pickMode = useCallback((next: ArcadeMode) => {
    arcadeRef.current?.setMode(next)
    runModeRef.current = slowerMode(runModeRef.current, next)
    setMode(next)
    rootRef.current?.focus()
  }, [])

  // Playing: the board takes the keys while it has the focus. Focus going
  // elsewhere (the sidebar, say) leaves the game running and the keys alone;
  // only Escape or Release ends it.
  useEffect(() => {
    if (!playing || !displayed) return
    const root = rootRef.current

    const onKey = (event: KeyboardEvent) => {
      if (!displayedRef.current) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
        return
      }
      const active = document.activeElement
      if (active !== root && !(active instanceof Node && root?.contains(active))) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        release()
        return
      }
      const heading = HEADING[event.key] ?? HEADING[event.key.toLowerCase()]
      if (!heading) return
      event.preventDefault()
      event.stopPropagation()
      arcadeRef.current?.steer(heading.x, heading.y)
    }

    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [displayed, playing, release])

  return (
    <div
      ref={rootRef}
      data-slot="arcade"
      data-playing={playing}
      tabIndex={playing ? 0 : -1}
      role={playing ? 'application' : undefined}
      aria-label={playing ? 'Paper run. Arrow keys or WASD to move, Escape to release.' : undefined}
      aria-hidden={playing ? undefined : true}
      className={cn(
        'absolute inset-0 overflow-hidden outline-none',
        playing ? 'z-20' : 'pointer-events-none',
        className,
      )}
    >
      {/* The theme's ink, read by the canvas: foreground, the bubble's
          surface, and the conflicts' colour. */}
      <span
        ref={probeRef}
        aria-hidden="true"
        className="text-foreground bg-popover border-destructive hidden"
      />
      {/* The pane's own ground under a game: opaque on the glass, fading in
          and out with taking control. */}
      <div
        aria-hidden="true"
        className={cn(
          'bg-background absolute inset-0 motion-respond',
          playing ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        className={cn('absolute inset-0', !playing && 'mask-(--idle-mask) mask-intersect')}
        style={IDLE_STYLE}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className={cn('absolute inset-0 size-full', !playing && 'blur-(--idle-blur)')}
        />
      </div>

      {playing ? (
        // MonoCode's thin row: the score, the speed, the way out.
        <div className="motion-in-fade absolute inset-x-0 top-0 z-10 grid grid-cols-3 items-center gap-4 px-4 py-3">
          <p className="text-muted-foreground flex gap-3 text-xs tabular-nums">
            <span>
              Score <span className="text-foreground font-medium">{score}</span>
            </span>
            {carrying > 0 ? (
              <span>
                Carrying {carrying}, files for {stackScore(carrying)}
              </span>
            ) : null}
          </p>
          <ToggleGroup
            type="single"
            value={mode}
            onValueChange={(next) => next && pickMode(next as ArcadeMode)}
            variant="outline"
            spacing={0}
            size="sm"
            aria-label="Speed"
            className="justify-self-center"
          >
            {ARCADE_MODES.map((id) => (
              <ToggleGroupItem key={id} value={id}>
                {MODE_LABEL[id]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button variant="outline" size="sm" onClick={release} className="justify-self-end">
            Release
            <Kbd>Esc</Kbd>
          </Button>
        </div>
      ) : null}
      {playing ? (
        // The vault's best runs at this speed, the run in play ranked live.
        <ArcadeScoreboard
          players={board.players}
          me={board.me}
          mode={mode}
          modeLabel={MODE_LABEL[mode]}
          score={score}
          className="motion-in-fade absolute top-14 right-4 z-10"
        />
      ) : null}
    </div>
  )
}

/**
 * MonoCode's `[ take control · pac-man ]`, as a Button: shown while the
 * pointer is over the board's free ground (`show`) or the button has the
 * keyboard's focus, and in the content's flow, so it never sits on a row.
 * It carries no cursor block and no Enter hint: the game starts when the
 * button is activated, not on Enter anywhere on the page. A filled button,
 * not an outline; once pressed (`taking`) it holds pressed with a spinner
 * while the board fades in over it, so the click is answered at once.
 */
export const ArcadeTakeControl = forwardRef<
  HTMLButtonElement,
  {
    show: boolean
    /** Control has been taken: the hand-over is under way or the game is on. */
    taking?: boolean
    onClick: () => void
    className?: string
  }
>(function ArcadeTakeControl({ show, taking = false, onClick, className }, ref) {
  return (
    <div
      data-show={show}
      className={cn(
        'motion-respond pointer-events-none w-fit opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 data-[show=true]:pointer-events-auto data-[show=true]:opacity-100',
        className,
      )}
    >
      <Button
        ref={ref}
        variant="secondary"
        size="sm"
        data-show={show}
        aria-pressed={taking}
        aria-busy={taking || undefined}
        onClick={taking ? undefined : onClick}
        className="font-mono"
      >
        {taking ? <Spinner aria-hidden="true" /> : null}
        {taking ? 'Taking control…' : 'Take control · Paper run'}
      </Button>
    </div>
  )
})
