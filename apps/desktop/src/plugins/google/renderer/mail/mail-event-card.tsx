import { useId, useState } from 'react'
import { toast } from 'sonner'
import { CalendarPlusIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/plugin-api'
import type { TimeFormat } from '../calendar/calendar-format'
import { messageOf } from '../google-errors'
import { EventFacts, eventDate } from './event-facts'
import type { MailEvent } from './use-mail-events'

/**
 * An event a mail's calendar file carries that is not an invitation to the
 * person: **Add to calendar** puts it on their primary calendar, after which
 * the card says it is there and opens their copy. A failure is a toast, and
 * the Add icon stays destructive until it next works (docs/ui-system.md, States).
 */
export function MailEventCard({
  event,
  clock,
  add,
  open,
}: {
  event: MailEvent
  clock: TimeFormat
  add: (uid: string) => Promise<void>
  open: (url: string) => Promise<void>
}) {
  const headingId = useId()
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const { title, organizer, location, recurring, refusal, inCalendar } = event
  const run = (work: () => Promise<void>, failure: string) => {
    setState('busy')
    work().then(
      () => setState('idle'),
      (error: unknown) => {
        setState('failed')
        toast.error(failure, { description: messageOf(error, 'Try again in a moment.') })
      },
    )
  }
  const openCopy = (url: string) => run(() => open(url), 'Couldn’t open the event.')

  return (
    <article aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="type-title min-w-0 wrap-anywhere">
          {title}
        </h4>
        {recurring && <Badge variant="secondary">Repeats</Badge>}
        {inCalendar && <Badge variant="success">In your calendar</Badge>}
      </div>
      <EventFacts when={eventDate(event, clock)} organizer={organizer} location={location} />
      <div className="flex flex-wrap items-center gap-2">
        {inCalendar ? (
          <>
            {inCalendar.conferenceUrl && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={state === 'busy'}
                onClick={() => openCopy(inCalendar.conferenceUrl!)}
              >
                Join meeting
              </Button>
            )}
            {inCalendar.htmlLink && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={state === 'busy'}
                onClick={() => openCopy(inCalendar.htmlLink!)}
              >
                Open in Google Calendar
              </Button>
            )}
          </>
        ) : (
          refusal === null && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={state === 'busy'}
              onClick={() => run(() => add(event.uid), `Couldn’t add “${title}” to your calendar.`)}
            >
              {state === 'busy' ? (
                <Spinner />
              ) : (
                <CalendarPlusIcon
                  aria-hidden="true"
                  className={cn(state === 'failed' && 'text-destructive')}
                />
              )}
              Add to calendar
            </Button>
          )
        )}
      </div>
      {!inCalendar && refusal !== null && (
        <p role="status" className="text-muted-foreground text-sm">
          {refusal}
        </p>
      )}
    </article>
  )
}
