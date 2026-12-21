import { memo, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SuggestionField } from '@/composites/suggestion-field'
import { localDate } from '@holi/shared'
import { WEEK_STARTS_ON, clockLabel, type TimeFormat } from './calendar-format'
import { useTimeFormat } from './calendar-settings'

const pad = (n: number): string => String(n).padStart(2, '0')

const TIME_STEPS = Array.from(
  { length: 96 },
  (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`,
)
const TIME_OPTIONS = {
  '24h': TIME_STEPS.map((value) => ({ value, label: clockLabel(value, '24h') })),
  '12h': TIME_STEPS.map((value) => ({ value, label: clockLabel(value, '12h') })),
} satisfies Record<TimeFormat, { value: string; label: string }[]>

export function CalendarDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-full bg-(color:--swatch)"
      style={{ '--swatch': color } as CSSProperties}
    />
  )
}

export const TimeSelect = memo(function TimeSelect({
  id,
  value,
  onChange,
  disabled,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const clock = useTimeFormat()
  const steps = TIME_OPTIONS[clock]
  const options = steps.some((option) => option.value === value)
    ? steps
    : [...steps, { value, label: clockLabel(value, clock) }].sort((a, b) =>
        a.value.localeCompare(b.value),
      )
  return (
    <Select
      value={value}
      onValueChange={(next: string) => next && onChange(next)}
      disabled={disabled}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue>{value ? clockLabel(value, clock) : null}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
})

export function DateField({
  id,
  value,
  onSelect,
  disabled,
  from,
}: {
  id?: string
  value: string
  onSelect: (iso: string) => void
  disabled?: boolean
  from?: Date
}) {
  const selected = new Date(`${value}T00:00:00`)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          className="w-full justify-start font-normal"
        >
          {selected.toLocaleDateString(undefined, { dateStyle: 'medium' })}
        </Button>
      </PopoverTrigger>
      <PopoverContent size="fit">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          weekStartsOn={WEEK_STARTS_ON}
          disabled={from === undefined ? undefined : { before: from }}
          onSelect={(date: Date | undefined) => date && onSelect(localDate(date))}
        />
      </PopoverContent>
    </Popover>
  )
}

const MAX_PLACES = 8

export function LocationField({
  id,
  value,
  onChange,
  suggestions,
  disabled,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  suggestions: readonly string[]
  disabled?: boolean
}) {
  const query = value.trim().toLocaleLowerCase()
  const places = disabled
    ? []
    : suggestions
        .filter((place) => {
          const key = place.toLocaleLowerCase()
          return key !== query && key.includes(query)
        })
        .slice(0, MAX_PLACES)

  return (
    <SuggestionField
      label="Recent locations"
      suggestions={places}
      getKey={(place) => place}
      renderSuggestion={(place) => place}
      onPick={onChange}
      highlight="none"
    >
      <Input
        id={id}
        value={value}
        disabled={disabled}
        placeholder="Location"
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </SuggestionField>
  )
}
