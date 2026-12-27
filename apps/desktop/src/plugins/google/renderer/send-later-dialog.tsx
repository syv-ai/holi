import { useId, useState } from 'react'
import { localDate } from '@holi/shared'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { localInstant, localInstantProblem } from '../shared/scheduled-send'
import { hhmm } from './calendar/calendar-format'
import { DateField, TimeSelect } from './calendar/event-fields'

function tomorrowMorning(): number {
  const date = new Date()
  date.setDate(date.getDate() + 1)
  date.setHours(8, 0, 0, 0)
  return date.getTime()
}

export function SendLaterDialog({
  open,
  onOpenChange,
  title,
  confirmLabel,
  initial,
  onSchedule,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  confirmLabel: string
  initial?: number
  onSchedule: (sendAt: number) => Promise<string | null>
}): React.JSX.Element {
  const dateId = useId()
  const timeId = useId()
  const [shown, setShown] = useState(false)
  const [date, setDate] = useState('')
  const [validTime, setValidTime] = useState(true)
  const [time, setTime] = useState('')
  const [today, setToday] = useState<Date | undefined>(undefined)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (open !== shown) {
    setShown(open)
    if (open) {
      const now = new Date()
      const start = new Date(
        initial !== undefined && initial > now.getTime() ? initial : tomorrowMorning(),
      )
      setDate(localDate(start))
      setTime(hhmm(start))
      setValidTime(true)
      setToday(now)
      setProblem(null)
      setBusy(false)
    }
  }

  const submit = () => {
    if (busy) return
    if (!validTime) {
      setProblem('Enter a valid time.')
      return
    }
    const local = localInstant(`${date}T${time}`, zone)
    if (!local.ok) {
      setProblem(localInstantProblem(local.reason, zone))
      return
    }
    if (local.instant <= new Date().getTime()) {
      setProblem('That time has passed. Choose a time in the future.')
      return
    }
    setProblem(null)
    setBusy(true)
    void onSchedule(local.instant)
      .then((refusal) => {
        if (refusal === null) onOpenChange(false)
        else setProblem(refusal)
      })
      .finally(() => setBusy(false))
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Keep this computer awake and online with Holi running. Missed sends are held for review.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex gap-3">
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor={dateId}>Date</FieldLabel>
              <DateField
                id={dateId}
                value={date}
                from={today}
                disabled={busy}
                onSelect={(next) => {
                  setDate(next)
                  setProblem(null)
                }}
              />
            </Field>
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor={timeId}>Time</FieldLabel>
              <TimeSelect
                id={timeId}
                value={time}
                onValidityChange={setValidTime}
                disabled={busy}
                onChange={(next) => {
                  setTime(next)
                  setProblem(null)
                }}
              />
            </Field>
          </div>
          <p className="type-caption">{zone} time</p>
          {problem !== null && <FieldError>{problem}</FieldError>}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={submit}>
            {busy && <Spinner aria-hidden="true" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
