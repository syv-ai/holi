import { useEffect, useState, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ChevronDownIcon } from 'lucide-react'
import { FALLBACK_COLOR, type CalendarChoice } from '../calendar-data'

export function CalendarsMenu({
  calendars,
  onToggle,
  displayed = true,
}: {
  calendars: CalendarChoice[]
  onToggle: (id: string, enabled: boolean) => void
  displayed?: boolean
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!displayed) setOpen(false)
  }, [displayed])
  const visible = calendars.filter((calendar) => calendar.enabled)
  const mine = calendars.filter((calendar) => calendar.mine)
  const others = calendars.filter((calendar) => !calendar.mine)

  const row = (calendar: CalendarChoice) => {
    const color = calendar.color ?? FALLBACK_COLOR
    return (
      <DropdownMenuCheckboxItem
        key={calendar.id}
        checked={calendar.enabled}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => onToggle(calendar.id, checked)}
        className="min-w-0 [&_[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden"
      >
        {}
        <Checkbox
          checked={calendar.enabled}
          aria-hidden="true"
          tabIndex={-1}
          className="pointer-events-none data-checked:border-(color:--swatch) data-checked:bg-(color:--swatch) dark:data-checked:bg-(color:--swatch) **:text-white!"
          style={{ '--swatch': color } as CSSProperties}
        />
        <span className="min-w-0 flex-1 truncate">{calendar.name}</span>
      </DropdownMenuCheckboxItem>
    )
  }

  return (
    <DropdownMenu open={displayed && open} onOpenChange={(next) => displayed && setOpen(next)}>
      <DropdownMenuTrigger aria-label="Calendars" asChild>
        <Button type="button" variant="ghost" disabled={calendars.length === 0}>
          {visible.length > 0 && (
            <span className="flex -space-x-1" aria-hidden="true">
              {visible.map((calendar) => (
                <span
                  key={calendar.id}
                  className="ring-background size-2.5 rounded-full bg-(color:--swatch) ring-2"
                  style={{ '--swatch': calendar.color ?? FALLBACK_COLOR } as CSSProperties}
                />
              ))}
            </span>
          )}
          <ChevronDownIcon className="size-4 opacity-50" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Your calendars</DropdownMenuLabel>
          {mine.map(row)}
        </DropdownMenuGroup>
        {others.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {}
              <DropdownMenuLabel>Subscribed</DropdownMenuLabel>
              {others.map(row)}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
