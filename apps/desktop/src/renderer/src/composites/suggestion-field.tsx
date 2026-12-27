import {
  useEffect,
  useId,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'

import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/cn'

const PICK_ON_ENTER = ['Enter'] as const

export function SuggestionField<T>({
  suggestions,
  getKey,
  renderSuggestion,
  onPick,
  label,
  highlight,
  pickKeys = PICK_ON_ENTER,
  children,
}: {
  suggestions: readonly T[]
  getKey: (suggestion: T) => string
  renderSuggestion: (suggestion: T) => ReactNode
  onPick: (suggestion: T) => void
  label: string
  highlight: 'first' | 'none' | number
  pickKeys?: readonly string[]
  children: ReactElement
}) {
  const start = highlight === 'none' ? -1 : 0
  const initial = typeof highlight === 'number' ? highlight : start
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [highlighted, setHighlighted] = useState(initial)
  const listId = useId()

  const open = focused && !dismissed && suggestions.length > 0
  const current = highlighted < suggestions.length ? highlighted : start

  useEffect(() => {
    if (open && current >= 0)
      document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, current, listId])

  const pick = (suggestion: T) => {
    onPick(suggestion)
    setDismissed(true)
    setHighlighted(initial)
  }

  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || suggestions.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setDismissed(false)
        return
      }
      const step = event.key === 'ArrowDown' ? 1 : -1
      const stops = suggestions.length - start
      setHighlighted(((current - start + step + stops) % stops) + start)
    } else if (open && current >= 0 && pickKeys.includes(event.key)) {
      event.preventDefault()
      pick(suggestions[current]!)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) setDismissed(true)
      }}
    >
      <PopoverAnchor
        asChild
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && current >= 0 ? `${listId}-${current}` : undefined}
        onFocus={() => {
          setFocused(true)
          setHighlighted(initial)
          setDismissed(false)
        }}
        onBlur={() => {
          setFocused(false)
          setHighlighted(start)
        }}
        onInput={() => {
          setDismissed(false)
          setHighlighted(start)
        }}
        onKeyDownCapture={onKeyDownCapture}
      >
        {children}
      </PopoverAnchor>
      <PopoverContent
        align="start"
        size="trigger"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (event.target === document.activeElement) event.preventDefault()
        }}
      >
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className="flex max-h-64 flex-col gap-0.5 overflow-y-auto"
        >
          {suggestions.map((suggestion, i) => (
            <li
              key={getKey(suggestion)}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === current}
              className={cn(
                'flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 type-body break-words',
                i === current && 'bg-muted',
              )}
              onMouseMove={() => setHighlighted(i)}
              onMouseDown={(event) => {
                event.preventDefault()
                pick(suggestion)
              }}
            >
              {renderSuggestion(suggestion)}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
