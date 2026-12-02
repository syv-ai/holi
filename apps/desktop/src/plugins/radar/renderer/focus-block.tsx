/**
 * The focus block on the Overview (docs/features/radar.md, The focus
 * harness), shown only while one runs: what it is for, the time left, and
 * how it went when its time is up. Nothing starts or ends a block but a
 * click: "Focus on this" on a card starts one. A block that runs out asks:
 * done (the item too), keep going, blocked on somebody (which becomes a
 * follow-up), or stop.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useNow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ItemGroup } from '@/components/ui/item'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Progress } from '@/components/ui/progress'
import { SectionLabel } from '@/composites/section-label'
import type { FocusView, RadarPayload } from '../main/radar'
import { formatMinutes } from '../shared/review'
import type { FocusOutcome } from '../shared/signal'
import { radarCap } from './radar-cap'
import { RadarRow } from './radar-row'
import { message, radarAtom } from './state'

/** Run a verb, show what main answers, say what failed. */
function useRun(): (run: (remote: string) => Promise<RadarPayload>) => Promise<boolean> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  return async (run) => {
    if (remote === null) return false
    try {
      setRadar(await run(remote))
      return true
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
      return false
    }
  }
}

function BlockedButton({ end }: { end: (who: string) => Promise<void> }): React.JSX.Element {
  const [who, setWho] = useState('')
  const [open, setOpen] = useState(false)
  const submit = () => {
    if (who.trim() === '') return
    void end(who.trim()).then(() => setOpen(false))
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          Blocked…
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <div className="flex flex-col gap-2">
          <span className="text-sm">
            Who are you waiting on? Radar will remind you to chase them.
          </span>
          <Input
            aria-label="Who you wait on"
            placeholder="A name"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
            }}
            autoFocus
          />
          <Button size="sm" disabled={who.trim() === ''} onClick={submit}>
            Make it a follow-up
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export function FocusBlock({ focus }: { focus: FocusView }): React.JSX.Element {
  const now = useNow(15_000)
  const run = useRun()
  const until = Date.parse(focus.until)
  const started = Date.parse(focus.started)
  const left = Math.max(0, Math.ceil((until - now) / 60_000))
  const over = focus.over || left === 0
  const used = Math.min(100, Math.round(((now - started) / Math.max(1, until - started)) * 100))
  const end = (outcome: FocusOutcome, extra: { who?: string; minutes?: number } = {}) =>
    run((remote) => radarCap.focusEnd(remote, { outcome, ...extra })).then(() => undefined)
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardDescription>
            {over
              ? 'Time is up. How did it go?'
              : `${formatMinutes(left)} left, until ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
          </CardDescription>
          <CardTitle>{focus.title}</CardTitle>
          {focus.project !== undefined && (
            <CardAction>
              <Badge variant="secondary">{focus.project}</Badge>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          <Progress aria-label="Time used of the block" value={used} />
        </CardContent>
        <CardFooter>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void end('done')}>
              Done
            </Button>
            <Button variant="outline" size="sm" onClick={() => void end('continue')}>
              {over ? 'Keep going 25 min' : 'Add 25 min'}
            </Button>
            <BlockedButton end={(who) => end('blocked', { who })} />
            <Button variant="ghost" size="sm" onClick={() => void end('stopped')}>
              Stop
            </Button>
          </div>
        </CardFooter>
      </Card>
      {focus.arrived.length > 0 && (
        <section className="flex flex-col gap-1" aria-label="Arrived while you focused">
          <SectionLabel>Arrived while you focused</SectionLabel>
          <ItemGroup role="list">
            {focus.arrived.map((i) => (
              <RadarRow key={i.id} item={i} />
            ))}
          </ItemGroup>
        </section>
      )}
    </div>
  )
}
