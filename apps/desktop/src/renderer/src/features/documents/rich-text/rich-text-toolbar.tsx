import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { cn } from '@/lib/cn'

import { IconButton } from '@/composites/icon-button'
import { ShortcutKeys } from '@/composites/shortcut-keys'
import { Separator } from '@/components/ui/separator'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const TOOLBAR_ITEM = '[data-toolbar-item]'

function isEnabled(item: HTMLElement) {
  return !item.hasAttribute('disabled') && !item.hasAttribute('data-disabled')
}

function stepFrom(key: string, current: number, last: number) {
  switch (key) {
    case 'ArrowRight':
      return current === last ? 0 : current + 1
    case 'ArrowLeft':
      return current === 0 ? last : current - 1
    case 'Home':
      return 0
    case 'End':
      return last
    default:
      return null
  }
}

export function RichTextToolbar({ className, children, ...props }: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLElement | null>(null)

  function items() {
    return Array.from(ref.current?.querySelectorAll<HTMLElement>(TOOLBAR_ITEM) ?? [])
  }

  function rove(active: HTMLElement | null) {
    const all = items()
    const enabled = all.filter(isEnabled)
    const stop = active && enabled.includes(active) ? active : enabled[0]

    for (const item of all) {
      item.tabIndex = item === stop ? 0 : -1
    }
  }

  useLayoutEffect(() => {
    rove(activeRef.current)
  })

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    if (event.target.matches(TOOLBAR_ITEM)) {
      activeRef.current = event.target
      rove(event.target)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const enabled = items().filter(isEnabled)
    const current = enabled.findIndex((item) => item === event.target)

    if (current === -1) return

    const next = stepFrom(event.key, current, enabled.length - 1)

    if (next === null) return

    event.preventDefault()
    enabled[next]?.focus()
    enabled[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-orientation="horizontal"
      onFocus={handleFocus}
      onKeyDown={handleKeyDown}
      className={cn(
        'no-scrollbar supports-[animation-timeline:scroll()]:scroll-fade-x flex items-center gap-1 overflow-x-auto overflow-y-hidden',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export function RichTextToolbarGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-0.5">
      {children}
    </div>
  )
}

export function RichTextToolbarSeparator() {
  return <Separator orientation="vertical" className="h-4 shrink-0 data-vertical:self-center" />
}

export function keepEditorFocus(event: { preventDefault: () => void }) {
  event.preventDefault()
}

interface RichTextToggleProps {
  label: string
  shortcut?: readonly string[]
  pressed: boolean
  disabled?: boolean
  onToggle: () => void
  children: ReactNode
}

export function RichTextToggle({
  label,
  shortcut,
  pressed,
  disabled,
  onToggle,
  children,
}: RichTextToggleProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle
          size="icon"
          aria-label={label}
          pressed={pressed}
          disabled={disabled}
          onPressedChange={onToggle}
          onMouseDown={keepEditorFocus}
          data-toolbar-item=""
        >
          {children}
        </Toggle>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut ? <ShortcutKeys keys={shortcut} /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

interface RichTextButtonProps {
  label: string
  shortcut?: readonly string[]
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}

export function RichTextButton({
  label,
  shortcut,
  disabled,
  onClick,
  children,
}: RichTextButtonProps) {
  return (
    <IconButton
      label={label}
      shortcut={shortcut}
      disabled={disabled}
      onClick={onClick}
      onMouseDown={keepEditorFocus}
      data-toolbar-item=""
    >
      {children}
    </IconButton>
  )
}
