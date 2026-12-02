/**
 * Whether Radar can be trusted right now: one badge per source with how it
 * fared, and triage's state. A source that is off says why in its tooltip;
 * one failing or stale says what went wrong. Clicking a source sweeps it now.
 * Each carries its source's colour, so the strip is the legend of the board.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { activeRemoteAtom } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { SourceRow, SourceState } from '../main/radar'
import type { TriageStatus } from '../main/triage'
import { radarCap } from './radar-cap'
import { SourceDot } from './source-mark'
import { message, radarAtom } from './state'

const VARIANT: Readonly<Record<SourceState, 'success' | 'warning' | 'destructive' | 'secondary'>> =
  {
    ok: 'success',
    stale: 'warning',
    failing: 'destructive',
    off: 'secondary',
    pending: 'secondary',
  }

function when(iso: string | undefined): string {
  if (iso === undefined) return 'never'
  const minutes = Math.round((Date.parse(iso) - new Date().getTime()) / -60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  return `${Math.round(minutes / 60)} h ago`
}

function tooltip(s: SourceRow): string {
  if (s.sweeping) return `Reading ${s.label} now`
  switch (s.state) {
    case 'off':
      return s.health.off ?? 'Not set up'
    case 'pending':
      return 'Not read yet'
    case 'failing':
      return `${s.health.error ?? 'Failing'}. Last read ${when(s.health.ok)}`
    case 'stale':
      return `Not read since ${when(s.health.ok)}${s.health.error === undefined ? '' : `: ${s.health.error}`}`
    case 'ok':
      return `Read ${when(s.health.ok)}. Click to read again`
  }
}

/** Triage's badge: what it is doing, or what waits for the person, and
 *  whether a click reads again (after a failed run, or messages it gave up on). */
function triageWords(
  t: TriageStatus,
  unread: number,
  unreadable: number,
): {
  text: string
  variant: 'secondary' | 'warning' | 'info'
  why: string
  retry: boolean
} | null {
  if (t.state === 'running')
    return {
      text: `Reading ${t.count}`,
      variant: 'info',
      why: 'Triage is reading mail, messages and meetings',
      retry: false,
    }
  if (t.state === 'unavailable')
    return { text: 'Triage', variant: 'warning', why: t.why, retry: false }
  if (t.state === 'failed') return { text: 'Triage', variant: 'warning', why: t.why, retry: true }
  if (unreadable > 0)
    return {
      text: `${unreadable} not read`,
      variant: 'warning',
      why: `Triage could not read ${unreadable === 1 ? 'one message' : `${unreadable} messages`}. Click to read ${unreadable === 1 ? 'it' : 'them'} again`,
      retry: true,
    }
  if (unread === 0) return null
  return {
    text: `${unread} unread`,
    variant: 'secondary',
    why: 'Mail, messages and meetings waiting to be read by triage',
    retry: false,
  }
}

export function SourceStrip(): React.JSX.Element | null {
  const radar = useAtomValue(radarAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  if (radar === null) return null
  const triage = triageWords(radar.triage, radar.view.unread, radar.view.unreadable)
  const retry = () => {
    if (remote === null) return
    void radarCap.retriage(remote).then(setRadar, (e: unknown) => {
      toast(`Triage could not start: ${message(e)}`)
    })
  }
  return (
    <div className="flex flex-wrap items-center gap-1" aria-label="Sources">
      {radar.sources.map((s) => (
        <Tooltip key={s.id}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              disabled={remote === null || s.sweeping}
              onClick={() => {
                if (remote !== null) void radarCap.sweep(remote, { source: s.id }).then(setRadar)
              }}
            >
              <Badge variant={VARIANT[s.state]}>
                <SourceDot source={s.id} />
                {s.label}
              </Badge>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{tooltip(s)}</TooltipContent>
        </Tooltip>
      ))}
      {triage !== null && (
        <Tooltip>
          <TooltipTrigger asChild>
            {triage.retry ? (
              <Button variant="ghost" size="xs" disabled={remote === null} onClick={retry}>
                <Badge variant={triage.variant}>{triage.text}</Badge>
              </Button>
            ) : (
              <Badge variant={triage.variant}>{triage.text}</Badge>
            )}
          </TooltipTrigger>
          <TooltipContent>{triage.why}</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
