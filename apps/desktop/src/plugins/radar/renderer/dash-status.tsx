/**
 * What the Dash task started for an item is doing (docs/features/radar.md,
 * Work on it), in a sentence on the item itself: whether an agent is at it,
 * waits for the person (with its question), stopped, or is done, for how
 * long, and a way into Dash. Its colour is the state's: warning when Dash
 * needs the person, destructive on an error, success when done.
 */
import {
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleStop,
  MessageCircleQuestionMark,
  ShieldAlert,
} from 'lucide-react'
import { relativeAge } from '@holi/shared'
import { useNow } from '@/plugin-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { Item } from '../shared/rank'

type DashOf = NonNullable<Item['dash']>

const LOOK: Record<
  DashOf['state'],
  {
    variant: 'info' | 'warning' | 'destructive' | 'success' | 'default'
    icon: React.JSX.Element
    title: string
    hint: string
  }
> = {
  starting: {
    variant: 'info',
    icon: <Spinner />,
    title: 'Starting in Dash',
    hint: 'Radar sees it within two minutes.',
  },
  working: {
    variant: 'info',
    icon: <Spinner />,
    title: 'Agent working in Dash',
    hint: 'Nothing needed from you yet.',
  },
  waiting: {
    variant: 'warning',
    icon: <MessageCircleQuestionMark />,
    title: 'Dash needs an answer',
    hint: 'The agent asked something.',
  },
  'needs-trust': {
    variant: 'warning',
    icon: <ShieldAlert />,
    title: 'Dash needs your trust',
    hint: 'Trust the folder in Dash to let the agent in.',
  },
  error: {
    variant: 'destructive',
    icon: <CircleAlert />,
    title: 'Dash hit an error',
    hint: 'Open it in Dash to see what went wrong.',
  },
  idle: {
    variant: 'default',
    icon: <CirclePause />,
    title: 'Your turn in Dash',
    hint: 'The agent finished its turn. Read what it did, and tell it what next.',
  },
  stopped: {
    variant: 'default',
    icon: <CircleStop />,
    title: 'Dash session stopped',
    hint: 'Open it in Dash to start it again.',
  },
  finished: {
    variant: 'success',
    icon: <CircleCheck />,
    title: 'Done in Dash',
    hint: 'The task is archived in Dash, so Radar closes this.',
  },
}

export function DashStatus({
  dash,
  onOpen,
}: {
  dash: DashOf
  onOpen: () => void
}): React.JSX.Element {
  const now = useNow(60_000)
  const look = LOOK[dash.state]
  const age = dash.since === undefined ? '' : relativeAge(Date.parse(dash.since), now)
  return (
    <Alert variant={look.variant} role="status" aria-label="Dash">
      {look.icon}
      <AlertTitle>{look.title}</AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">
          {age === '' || age === 'now' ? '' : `For ${age}. `}
          {dash.question ?? look.hint}
        </p>
        {dash.state !== 'finished' && (
          <Button size="xs" variant="outline" onClick={onOpen}>
            Open in Dash
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}
