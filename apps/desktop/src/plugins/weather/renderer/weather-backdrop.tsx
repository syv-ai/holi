/**
 * The start page's backdrop (docs/features/weather.md): the design system's
 * painted landscape for the weather where the person is, filling what it is
 * given (core lays it behind the whole window). From sunset to sunrise it is
 * the night, whatever the sky.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import {
  activeModeAtom,
  activeRemoteAtom,
  capClient,
  cn,
  useNow,
  usePluginSetting,
} from '@/plugin-api'
import type { WeatherAnswer, WeatherCapabilities } from '../main/capabilities'
import { WEATHER_INFO } from '../info'
import { FRESH_MS, MOODS, fallbackMood, moodAt, type Mood } from '../shared/weather'
import { bindLandscape } from './landscape/landscape'
import { heldSnapshot, keepSnapshot, readSnapshot, snapshotKey } from './snapshots'

const weather = capClient<WeatherCapabilities>('weather')

/** How soon a reading that failed is tried again. */
const RETRY_MS = 5 * 60_000

interface Reading {
  /** The vault and place it was asked for. */
  key: string
  answer: WeatherAnswer | null
  /** When it was asked, epoch ms. */
  at: number
}

/** The last answer for a vault and place, kept on this machine, so a new
 *  window knows the landscape before the network answers. Best-effort. */
const STORED = 'holi.weather.reading'
function storedReading(key: string): Reading | null {
  try {
    const raw = localStorage.getItem(`${STORED}:${key}`)
    const reading = raw === null ? null : (JSON.parse(raw) as Reading)
    return reading?.key === key && reading.answer !== null ? reading : null
  } catch {
    return null
  }
}
function storeReading(reading: Reading): void {
  try {
    localStorage.setItem(`${STORED}:${reading.key}`, JSON.stringify(reading))
  } catch {
    // A full or blocked store only costs the next window a wait.
  }
}

/**
 * The landscape to draw now: the one the setting names, or the weather's,
 * read again every `FRESH_MS` and turned to the night at sunset by the
 * clock. The last answer kept on this machine stands in until the first
 * reading answers; with none, null, so the pane stays plain rather than
 * flashing a guess.
 */
function useMood(): Mood | null {
  const remote = useAtomValue(activeRemoteAtom)
  const place = String(usePluginSetting(WEATHER_INFO, 'place') ?? '')
  const show = usePluginSetting(WEATHER_INFO, 'show')
  const pinned = MOODS.find((mood) => mood === show)
  const now = useNow(30_000)
  const [fetched, setFetched] = useState<Reading | null>(null)

  const key = `${remote ?? ''}\n${place}`
  const kept = useMemo(() => storedReading(key), [key])
  const reading = fetched !== null && fetched.key === key ? fetched : kept
  const stale =
    pinned === undefined &&
    remote !== null &&
    (fetched === null ||
      fetched.key !== key ||
      now - (fetched.answer?.at ?? fetched.at) >= (fetched.answer ? FRESH_MS : RETRY_MS))

  useEffect(() => {
    if (!stale || remote === null) return
    let live = true
    weather.now(remote, { place }).then(
      (answer) => {
        const next = { key, answer, at: Date.now() }
        storeReading(next)
        if (live) setFetched(next)
      },
      () => {
        if (live) setFetched({ key, answer: null, at: Date.now() })
      },
    )
    return () => {
      live = false
    }
  }, [stale, remote, place, key])

  if (pinned !== undefined) return pinned
  if (reading === null) return null
  return reading.answer ? moodAt(reading.answer, now) : fallbackMood(new Date(now))
}

export function WeatherBackdrop({ onTone }: { onTone: (tone: 'light' | 'dark') => void }) {
  const mood = useMood()
  const theme = useAtomValue(activeModeAtom)
  // The night is dark, and on a dark theme every scene is dimmed into dusk.
  const tone = mood === 'night' || theme === 'dark' ? 'dark' : 'light'
  useEffect(() => onTone(tone), [onTone, tone])
  return mood === null ? null : <Landscape key={mood} mood={mood} />
}

/** How much wider than the fitted frame the view is. */
const ZOOM = 0.7
/** Where a scene's subject rests (a frame row, as a fraction of the window's
 *  height), in the open middle between the start page's mark at the top and
 *  its cards at the foot: the frog on its rock, the oryx's feet on the crest.
 *  The others keep the frame's foot on the bottom edge. */
const REST: Partial<Record<Mood, { row: number; at: number }>> = {
  rainy: { row: 580, at: 0.66 },
  night: { row: 446, at: 0.7 },
}

/** How long after its first frame the scene's own fade from the paper takes. */
const SETTLE_MS = 700

/**
 * One landscape on its own canvas: a new mood is a new canvas, baked afresh.
 * The last finished picture of it lies underneath while it bakes, and the
 * canvas stays hidden until its own fade from the paper is done, so neither
 * an undrawn canvas's black nor the paper ever shows over the picture.
 */
function Landscape({ mood }: { mood: Mood }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const theme = useAtomValue(activeModeAtom)
  const key = snapshotKey(mood, theme)
  const [still, setStill] = useState<{ key: string; url: string } | null>(null)
  const [shown, setShown] = useState(false)
  const stillUrl = still?.key === key ? still.url : heldSnapshot(key)

  useEffect(() => {
    let live = true
    void readSnapshot(key).then((url) => {
      if (live && url !== null) setStill({ key, url })
    })
    return () => {
      live = false
    }
  }, [key])

  useEffect(() => {
    const canvas = ref.current
    if (canvas === null) return
    setShown(false)
    let unbind: (() => void) | undefined
    // The context is never given back by hand: an effect can run again on the
    // same canvas (Strict Mode does), and a lost context cannot draw. A new
    // mood's old canvas is collected with its context.
    try {
      // Made here, before the binder asks for it, so it keeps its frame for
      // the snapshot; the binder then gets this one.
      canvas.getContext('webgl2', {
        antialias: false,
        alpha: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      })
      // Wider than the design system's footer frame: a window is taller than
      // a footer, and a full frame there reads as a close-up.
      unbind = bindLandscape(canvas, { weather: mood, zoom: ZOOM, rest: REST[mood] })
    } catch (error) {
      // A scene that will not compile leaves the pane plain; it must never
      // take the start page down with it.
      console.warn('[weather] the landscape could not be drawn', error)
      return undefined
    }
    let settle = 0
    let snap = 0
    const watch = new MutationObserver(() => {
      if (canvas.dataset.landscape !== 'ready') return
      watch.disconnect()
      settle = window.setTimeout(() => {
        setShown(true)
        snap = window.setTimeout(() => keepSnapshot(key, canvas), SETTLE_MS)
      }, SETTLE_MS)
    })
    watch.observe(canvas, { attributes: true, attributeFilter: ['data-landscape'] })
    return () => {
      watch.disconnect()
      window.clearTimeout(settle)
      window.clearTimeout(snap)
      unbind?.()
    }
  }, [mood, key])

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {stillUrl !== null ? (
        <img
          alt=""
          src={stillUrl}
          className="absolute inset-0 size-full object-cover object-bottom"
        />
      ) : null}
      <canvas
        ref={ref}
        data-weather={mood}
        // The night's sky melts into the dark theme's ground whatever the
        // theme, so it deepens upward rather than fading to a pale page.
        data-theme={mood === 'night' ? 'dark' : undefined}
        data-shown={shown || undefined}
        className={cn(
          // The paper the sky melts into is the theme's ground, read off the
          // canvas's background colour.
          'bg-background absolute inset-0 block size-full opacity-0 motion-fade',
          'data-shown:opacity-100',
        )}
      />
    </div>
  )
}
