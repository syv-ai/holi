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
import { Field, FieldLabel } from '@/components/ui/field'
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
  initial,
  onSchedule,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  initial?: number
  onSchedule: (sendAt: number) => Promise<boolean>
}): React.JSX.Element {
  const dateId = useId()
  const timeId = useId()
  const [shown, setShown] = useState(false)
  const [date, setDate] = useState('')
  const [time, setTime] = useState('')
  const [busy, setBusy] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) {
      const start = new Date(
        initial !== undefined && initial > Date.now() ? initial : tomorrowMorning(),
      )
      setDate(localDate(start))
      setTime(hhmm(start))
      setBusy(false)
    }
  }
  const sendAt = new Date(`${date}T${time}:00`).getTime()
  const valid = Number.isFinite(sendAt) && sendAt > Date.now()
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

  const submit = () => {
    if (!valid || busy) return
    setBusy(true)
    void onSchedule(sendAt)
      .then((done) => {
        if (done) onOpenChange(false)
      })
      .finally(() => setBusy(false))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Holi sends it from this computer at that time, only while Holi is running and online. A
            missed time is held for you and never sent late.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex gap-3">
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor={dateId}>Date</FieldLabel>
              <DateField id={dateId} value={date} onSelect={setDate} disabled={busy} />
            </Field>
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor={timeId}>Time</FieldLabel>
              <TimeSelect id={timeId} value={time} onChange={setTime} disabled={busy} />
            </Field>
          </div>
          <p className="type-caption" aria-live="polite">
            {valid ? `${zone} time` : 'Pick a time in the future.'}
          </p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!valid || busy} onClick={submit}>
            Schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
