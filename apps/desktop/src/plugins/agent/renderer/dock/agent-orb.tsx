/**
 * A session as an orb: a pearl body in a colour of its own inside a thin
 * metal rim, two eyes and a mouth in one ink, and a status dot at the top
 * right. The face says the state by the shape of its features alone
 * (`dock.css`): idle is neutral, working glances up and to the right, done
 * smiles, waiting on you is wide-eyed in an amber ring, and a session with
 * nothing running is a flat line. The eyes follow the pointer
 * and the orb breathes and blinks (`orb-loop.ts`).
 */
import './dock.css'
import { useEffect, useRef, type CSSProperties } from 'react'
import type { SessionRowState } from '../state/session-list'
import {
  BLINK_GAP_MS,
  BLINK_HOLD_MS,
  DOUBLE_BLINK_AFTER_MS,
  DOUBLE_BLINK_CHANCE,
  blinkingOff,
  trackOrb,
} from './orb-loop'

/** The bodies, each with the ink that reads on it: four pearls and a
 *  graphite, far enough apart that neighbours in the stack are told apart. */
const BODIES = [
  { body: 'var(--orb-sky)', ink: 'var(--orb-ink)' },
  { body: 'var(--orb-lilac)', ink: 'var(--orb-ink)' },
  { body: 'var(--orb-mint)', ink: 'var(--orb-ink)' },
  { body: 'var(--orb-graphite)', ink: 'var(--orb-ink-light)' },
  { body: 'var(--orb-peach)', ink: 'var(--orb-ink)' },
] as const

const STORE = 'holi.agent-dock.bodies'

/** Which body each session has, handed out in turn the first time it is drawn
 *  and kept on this machine, so a session keeps its colour everywhere and two
 *  started one after another are never alike (a hash would match one in five). */
const given: Map<string, number> = (() => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}')
    if (raw === null || typeof raw !== 'object') return new Map()
    return new Map(
      Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number'),
    )
  } catch {
    return new Map()
  }
})()
let nextBody = Math.max(-1, ...given.values()) + 1

function bodyOf(seed: string): (typeof BODIES)[number] {
  let n = given.get(seed)
  if (n === undefined) {
    n = nextBody++ % BODIES.length
    given.set(seed, n)
    try {
      localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(given)))
    } catch {
      // Blocked storage: the colour lasts until the app closes.
    }
  }
  return BODIES[n % BODIES.length]!
}

type Mood = 'neutral' | 'happy' | 'alert' | 'working' | 'idle'

/** The bead's colour per mood; none for a session with nothing running. */
const DOTS: Record<Mood, string | null> = {
  alert: 'var(--lm-amber)',
  working: 'var(--orb-working)',
  happy: 'var(--orb-done)',
  neutral: 'var(--orb-ready)',
  idle: null,
}

function moodOf(state: SessionRowState, live: boolean): Mood {
  if (state === 'needs-you') return 'alert'
  if (state === 'working') return 'working'
  if (state === 'done') return 'happy'
  return live ? 'neutral' : 'idle'
}

export function AgentOrb({
  seed,
  state,
  live,
  tint,
  size = 'md',
}: {
  /** What picks the colour: the row's key. */
  seed: string
  state: SessionRowState
  /** Whether a process is behind it. One that is not is dimmed, eyes shut. */
  live: boolean
  /** A colour of its own (a Holi's), mixed into a pearl. */
  tint?: string
  size?: 'sm' | 'md'
}): React.JSX.Element {
  const mood = moodOf(state, live)
  const look = bodyOf(seed)
  const dot = DOTS[mood]
  const root = useRef<HTMLSpanElement>(null)
  const head = useRef<HTMLSpanElement>(null)
  const feat = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const rootEl = root.current
    const headEl = head.current
    const featEl = feat.current
    if (rootEl === null || headEl === null || featEl === null) return
    const stop = trackOrb({
      root: rootEl,
      head: headEl,
      feat: featEl,
      pupils: Array.from(rootEl.querySelectorAll<HTMLElement>('[data-slot="orb-eye"]')),
    })

    // A blink on its own clock, a random 2.5–6 s apart, one in five doubled.
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const later = (fn: () => void, ms: number): void => {
      const id = setTimeout(() => {
        timers.delete(id)
        fn()
      }, ms)
      timers.add(id)
    }
    const shut = (): void => {
      rootEl.setAttribute('data-blink', '')
      later(() => rootEl.removeAttribute('data-blink'), BLINK_HOLD_MS)
    }
    const next = (): void => {
      const [lo, hi] = BLINK_GAP_MS
      later(
        () => {
          if (!blinkingOff()) {
            shut()
            if (Math.random() < DOUBLE_BLINK_CHANCE) later(shut, DOUBLE_BLINK_AFTER_MS)
          }
          next()
        },
        lo + Math.random() * (hi - lo),
      )
    }
    next()

    return () => {
      stop()
      for (const id of timers) clearTimeout(id)
    }
  }, [])

  const body = tint === undefined ? look.body : `color-mix(in oklab, ${tint} 38%, white)`
  const style = {
    '--body': body,
    '--ink': tint === undefined ? look.ink : 'var(--orb-ink)',
    '--dot': dot ?? 'transparent',
  } as CSSProperties
  return (
    <span
      ref={root}
      aria-hidden="true"
      data-slot="orb"
      data-mood={mood}
      data-size={size}
      style={style}
    >
      <span ref={head} data-slot="orb-head">
        <span data-slot="orb-rim" />
        <span data-slot="orb-body">
          <span ref={feat} data-slot="orb-feat">
            {(['l', 'r'] as const).map((eye) => (
              <span key={eye} data-slot="orb-lid" data-eye={eye}>
                <span data-slot="orb-eye" />
              </span>
            ))}
            <span data-slot="orb-mouth">
              <span />
            </span>
          </span>
        </span>
        {dot !== null && <span data-slot="orb-dot" />}
      </span>
    </span>
  )
}
