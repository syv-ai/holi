import { memo, useState, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { SuggestionField } from '@/composites/suggestion-field'
import { localDate } from '@holi/shared'
import { WEEK_STARTS_ON, clockLabel, type TimeFormat } from './calendar-format'
import { useTimeFormat } from './calendar-settings'

const pad = (n: number): string => String(n).padStart(2, '0')

const parseTime = (input: string): string | null => {
  const match = input.trim().match(/^(\d{1,2})[:.](\d{2})(?:\s*([ap])\.?m\.?)?$/i)
  if (!match) return null
  let hour = Number(match[1])
  const minute = Number(match[2])
  const meridiem = match[3]?.toLowerCase()
  if (minute > 59 || hour > (meridiem ? 12 : 23) || (meridiem && hour < 1)) return null
  if (meridiem) hour = (hour % 12) + (meridiem === 'p' ? 12 : 0)
  return `${pad(hour)}:${pad(minute)}`
}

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
  onValidityChange,
  disabled,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  onValidityChange?: (valid: boolean) => void
  disabled?: boolean
}) {
  const clock = useTimeFormat()
  const steps = TIME_OPTIONS[clock]
  const options = steps.some((option) => option.value === value)
    ? steps
    : [...steps, { value, label: clockLabel(value, clock) }].sort((a, b) =>
        a.value.localeCompare(b.value),
      )
  const [text, setText] = useState<string | null>(null)
  const invalid = text !== null && parseTime(text) === null
  const matches =
    text === null
      ? options
      : options.filter((option) => option.label.toLowerCase().startsWith(text.toLowerCase()))
  return (
    <SuggestionField
      suggestions={matches}
      getKey={(option) => option.value}
      renderSuggestion={(option) => option.label}
      label="Times"
      highlight={text === null ? options.findIndex((option) => option.value === value) : 'none'}
      onPick={(option) => {
        setText(null)
        onValidityChange?.(true)
        onChange(option.value)
      }}
    >
      <Input
        id={id}
        disabled={disabled}
        value={text ?? clockLabel(value, clock)}
        aria-invalid={invalid}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          const parsed = parseTime(next)
          onValidityChange?.(parsed !== null)
          if (parsed) onChange(parsed)
        }}
        onBlur={() => {
          if (!invalid) setText(null)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            if (!invalid) event.currentTarget.blur()
          }
        }}
      />
    </SuggestionField>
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
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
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
          required
          selected={selected}
          defaultMonth={selected}
          weekStartsOn={WEEK_STARTS_ON}
          disabled={from === undefined ? undefined : { before: from }}
          onSelect={(date: Date | undefined) => {
            if (date) {
              onSelect(localDate(date))
              setOpen(false)
            }
          }}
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
