/**
 * Radar in the status tray: the focus block's time left while one runs, else
 * the one next thing, from anywhere, or a warning
 * when a source has stopped being read, so a quiet Radar is never a broken
 * one. Nothing until main has answered.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Radar, Timer, TriangleAlert } from 'lucide-react'
import { StatusBarItem, useNow } from '@/plugin-api'
import type { FocusView } from '../main/radar'
import { openRadarAtom, radarAtom } from './state'

/** The block running: its time left, or that it is up. */
function FocusStatus({ focus, open }: { focus: FocusView; open: () => void }): React.JSX.Element {
  const now = useNow(30_000)
  const left = Math.max(0, Math.ceil((Date.parse(focus.until) - now) / 60_000))
  const over = focus.over || left === 0
  return (
    <StatusBarItem
      tooltip={
        over ? `Time is up on ${focus.title}. Click to say how it went` : `Focus: ${focus.title}`
      }
      label={over ? 'Focus block over' : `Focus, ${left} minutes left`}
      onClick={open}
    >
      <Timer aria-hidden className={over ? 'text-warning-foreground' : undefined} />
      <span className="max-w-48 truncate">
        {over ? 'Time is up' : `${left} min · ${focus.title}`}
      </span>
    </StatusBarItem>
  )
}

export function RadarStatusItem(): React.JSX.Element | null {
  const radar = useAtomValue(radarAtom)
  const open = useSetAtom(openRadarAtom)
  if (radar === null) return null
  // A block running is what the person is doing: its time comes first; a
  // stopped source still shows in the window.
  if (radar.focus !== null) return <FocusStatus focus={radar.focus} open={open} />
  const broken = radar.sources.filter((s) => s.state === 'stale' || s.state === 'failing')
  if (broken.length > 0) {
    return (
      <StatusBarItem
        tooltip={`Radar is not reading ${broken.map((s) => s.label).join(', ')}. Click to see why`}
        label="Radar has a source that is not current"
        onClick={() => open()}
      >
        <TriangleAlert aria-hidden className="text-warning-foreground" />
        Radar
      </StatusBarItem>
    )
  }
  const first = radar.view.now[0]
  if (first === undefined) return null
  return (
    <StatusBarItem
      tooltip={`Next: ${first.title}. ${first.reason}`}
      label={`Next: ${first.title}`}
      onClick={() => open()}
    >
      <Radar aria-hidden />
      <span className="max-w-48 truncate">{first.title}</span>
    </StatusBarItem>
  )
}
