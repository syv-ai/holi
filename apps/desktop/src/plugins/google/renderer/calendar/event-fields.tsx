/**
 * The event form's fields, from ReUI's `event-calendar-3` block: a calendar
 * date picker, a 15-minute time select and a calendar's colour dot, plus a
 * location field that offers places used before. Times and dates read in the
 * person's language, as the rest of the Agenda does.
 *
 * Dropped from the block: the guests combobox and the calendar select. Holi
 * never invites anyone (an invitation emails them, `docs/features/google.md`)
 * and writes only to the primary calendar.
 */
import { memo, useId, useRef, useState, type CSSProperties } from 'react'
import { cn } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { localDate } from '@holi/shared'
import { WEEK_STARTS_ON, clockLabel, type TimeFormat } from './calendar-format'
import { useTimeFormat } from './calendar-settings'

const pad = (n: number): string => String(n).padStart(2, '0')

// 15-minute time steps shared by the start/end selects.
const TIME_STEPS = Array.from(
  { length: 96 },
  (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`,
)
const TIME_OPTIONS = {
  '24h': TIME_STEPS.map((value) => ({ value, label: clockLabel(value, '24h') })),
  '12h': TIME_STEPS.map((value) => ({ value, label: clockLabel(value, '12h') })),
} satisfies Record<TimeFormat, { value: string; label: string }[]>

/** A calendar's color swatch (matches the round event-chip dots). The colour
 *  is Google's, not a token: there is no token for "Jane's calendar". */
export function CalendarDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-full bg-(color:--swatch)"
      style={{ '--swatch': color } as CSSProperties}
    />
  )
}

/** Start/end 15-minute time picker (96 options), plus an off-grid value an
 *  event already has. Memoised: its options are most of the form's render, so
 *  typing a title must not redraw them (pass a stable `onChange`). */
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

/** Calendar-date picker; value is a "yyyy-MM-dd" string. */
export function DateField({
  id,
  value,
  onSelect,
  disabled,
}: {
  id?: string
  value: string
  onSelect: (iso: string) => void
  disabled?: boolean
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
      <PopoverContent className="w-auto">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          weekStartsOn={WEEK_STARTS_ON}
          onSelect={(date: Date | undefined) => date && onSelect(localDate(date))}
        />
      </PopoverContent>
    </Popover>
  )
}

const MAX_PLACES = 8

/**
 * A location: free text, with the places in `suggestions` that contain what is
 * typed dropping below it (all of them, most recent first, while it is empty).
 * Nothing is highlighted until an arrow key moves into the list, so Enter
 * never swaps what was typed for a suggestion the person did not pick.
 */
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
  /** Ranked by the caller: filtered here, never re-sorted. */
  suggestions: readonly string[]
  disabled?: boolean
}) {
  const [focused, setFocused] = useState(false)
  // Escape, a click outside or a pick closes the list until the next keystroke.
  const [dismissed, setDismissed] = useState(false)
  const [highlighted, setHighlighted] = useState(-1)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()

  const query = value.trim().toLocaleLowerCase()
  const places = suggestions
    .filter((place) => {
      const key = place.toLocaleLowerCase()
      return key !== query && key.includes(query)
    })
    .slice(0, MAX_PLACES)
  const open = focused && !dismissed && !disabled && places.length > 0
  const current = highlighted < places.length ? highlighted : -1

  const choose = (place: string) => {
    onChange(place)
    setDismissed(true)
    setHighlighted(-1)
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) setDismissed(true)
      }}
    >
      <PopoverAnchor asChild>
        <Input
          ref={input}
          id={id}
          value={value}
          disabled={disabled}
          placeholder="Location"
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && current >= 0 ? `${listId}-${current}` : undefined}
          onFocus={() => {
            setFocused(true)
            setDismissed(false)
          }}
          onBlur={() => {
            setFocused(false)
            setHighlighted(-1)
          }}
          onChange={(event) => {
            onChange(event.target.value)
            setDismissed(false)
            setHighlighted(-1)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (places.length === 0) return
              event.preventDefault()
              if (!open) {
                setDismissed(false)
                return
              }
              // Past either end is back in the field, with nothing highlighted.
              const step = event.key === 'ArrowDown' ? 1 : -1
              const slots = places.length + 1
              setHighlighted(((current + 1 + step + slots) % slots) - 1)
            } else if (event.key === 'Enter' && open && current >= 0) {
              event.preventDefault()
              choose(places[current]!)
            }
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width)"
        // The field keeps focus: the keys above drive the list.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (input.current?.contains(event.target as Node)) event.preventDefault()
        }}
      >
        <ul
          id={listId}
          role="listbox"
          aria-label="Recent locations"
          className="flex flex-col gap-0.5"
        >
          {places.map((place, i) => (
            <li
              key={place}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              className={cn(
                'type-body cursor-default rounded-sm px-2 py-1.5 break-words',
                i === current && 'bg-muted',
              )}
              onMouseMove={() => setHighlighted(i)}
              onMouseDown={(event) => {
                // Keep the field's focus.
                event.preventDefault()
                choose(place)
              }}
            >
              {place}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
