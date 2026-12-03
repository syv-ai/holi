/**
 * A text field with suggestions dropping below it: a place, a recipient, a
 * mention. The field is the caller's own element; this wires it up as an ARIA
 * combobox and owns the rest: the list in a stock `Popover` as wide as the
 * field, which row is highlighted, the keys that move and pick, and closing.
 *
 * The field keeps focus throughout, so its own keys still reach the caller,
 * after the list had its turn: a key the list used arrives `defaultPrevented`.
 * Escape and a press outside close the list alone, through the popover's
 * layer, so a card or dialog around the field stays open. A closed list comes
 * back with the next keystroke, an arrow key, or the next focus.
 */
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
  /** What to offer now, filtered and ranked by the caller. None closes the list. */
  suggestions: readonly T[]
  getKey: (suggestion: T) => string
  renderSuggestion: (suggestion: T) => ReactNode
  onPick: (suggestion: T) => void
  /** The list's accessible name. */
  label: string
  /**
   * `first`: the first row is highlighted as the list opens, for a field whose
   * text is a search (a recipient, a mention), so Enter takes the best match.
   * `none`: nothing is until an arrow key moves into the list, for free text
   * (a place), so Enter never swaps what was typed for a row nobody picked.
   */
  highlight: 'first' | 'none'
  /** The keys that take the highlighted row. Enter alone unless given. */
  pickKeys?: readonly string[]
  /** The field: an input or a textarea that forwards its props. */
  children: ReactElement
}) {
  const start = highlight === 'first' ? 0 : -1
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [highlighted, setHighlighted] = useState(start)
  const listId = useId()

  const open = focused && !dismissed && suggestions.length > 0
  const current = highlighted < suggestions.length ? highlighted : start

  // Arrowing past the rows in view brings the highlighted one into it.
  useEffect(() => {
    if (open && current >= 0)
      document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: 'nearest' })
  }, [open, current, listId])

  const pick = (suggestion: T) => {
    onPick(suggestion)
    setDismissed(true)
    setHighlighted(start)
  }

  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || suggestions.length === 0) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        setDismissed(false)
        return
      }
      // With nothing highlighted at the start, the field is a stop on the way round.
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
      {/* The slot runs the field's own handlers first and these after, except
          the capturing key handler, which runs before the field's. */}
      <PopoverAnchor
        asChild
        data-slot={undefined}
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
        // The field keeps focus: its keys drive the list.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // The field holds focus while the list is open, so a press on it is not outside.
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
                // Keep the field's focus, and its caret.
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
