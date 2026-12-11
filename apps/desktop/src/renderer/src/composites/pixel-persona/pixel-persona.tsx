import type { CSSProperties } from 'react'
import { cn } from '@/lib/cn'
import { useHeroMode } from './hero-mode'
import { cropBox, personaRuns, type Frame, type PersonaCrop, type Run } from './personas'
import './pixel-persona.css'

export type MascotStatus = 'idle' | 'working' | 'needs-you'

const REST: Frame = { pose: 'rest', mouth: 'smile', blink: false }
const BLINK: Frame = { pose: 'rest', mouth: 'smile', blink: true }
const SHUT: Frame = { pose: 'rest', mouth: 'closed', blink: false }
const OPEN: Frame = { pose: 'rest', mouth: 'open', blink: false }
const WAVE_A: Frame = { pose: 'waveA', mouth: 'open', blink: false }
const WAVE_B: Frame = { pose: 'waveB', mouth: 'smile', blink: false }

function framesFor(status: MascotStatus, crop: PersonaCrop, still: boolean): readonly Frame[] {
  if (still) return [REST]
  if (status === 'working') return [SHUT, OPEN]
  if (status === 'needs-you') return crop === 'full' ? [WAVE_A, WAVE_B] : [OPEN, REST]
  return [REST, BLINK]
}

function phase(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return `-${(hash % 5200) / 1000}s`
}

function Runs({ runs }: { runs: readonly Run[] }): React.JSX.Element {
  return (
    <>
      {runs.map(({ x, y, w, fill }) => (
        <rect key={`${x},${y}`} x={x} y={y} width={w} height={1} fill={fill} />
      ))}
    </>
  )
}

export function PixelPersona({
  name,
  color,
  status = 'idle',
  still = false,
  crop = 'head',
  scale = 1,
  muted = false,
  className,
}: {
  name: string
  color: string
  status?: MascotStatus
  still?: boolean
  crop?: PersonaCrop
  scale?: number
  muted?: boolean
  className?: string
}): React.JSX.Element {
  const hero = useHeroMode()
  const box = cropBox(crop)
  const k = Math.max(1, Math.round(scale))
  const frames = framesFor(status, crop, still)
  const offset: CSSProperties = { animationDelay: phase(name + color) }
  const plate = crop === 'head' ? { cx: 16, cy: 12, r: 10 } : { cx: 16, cy: 16, r: 15 }
  return (
    <svg
      aria-hidden="true"
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      width={box.w * k}
      height={box.h * k}
      overflow="visible"
      shapeRendering="crispEdges"
      className={cn('pixel-persona-root shrink-0', muted && 'grayscale opacity-60', className)}
      data-persona-status={still ? 'still' : status}
    >
      <circle {...plate} fill={color} className="pixel-persona-plate" shapeRendering="auto" />
      {frames.map((frame, i) => (
        <g
          key={i}
          className={
            frames.length > 1 ? (i === 0 ? 'pixel-persona-a' : 'pixel-persona-b') : undefined
          }
          style={frames.length > 1 ? offset : undefined}
        >
          <Runs runs={personaRuns(name, frame, hero, crop)} />
        </g>
      ))}
    </svg>
  )
}
