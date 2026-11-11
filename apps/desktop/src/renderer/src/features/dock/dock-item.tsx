import type { ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { IconButton } from '@/composites/icon-button'

/**
 * One app or shortcut in the dock (docs/features/dock.md): its glyph, named
 * by its tooltip, filled while it is in front, with a dot under it while it
 * is open in this space behind another, and its count (the board's open
 * tasks) on its corner.
 */
export function DockItem({
  label,
  tooltip,
  current,
  open,
  count = 0,
  pressed,
  onClick,
  drag,
  children,
}: {
  label: string
  tooltip?: string
  current: boolean
  open: boolean
  count?: number
  /** For the app in front that folds and shows its sidebar: whether it is out. */
  pressed?: boolean
  onClick?: () => void
  drag?: object
  children: ReactNode
}) {
  return (
    <span className="relative flex shrink-0">
      <IconButton
        label={label}
        tooltip={tooltip}
        tooltipSide="top"
        variant={current ? 'secondary' : 'ghost'}
        size="icon-lg"
        aria-current={current ? 'page' : undefined}
        aria-pressed={pressed}
        onClick={onClick}
        {...drag}
      >
        {children}
      </IconButton>
      {count > 0 ? (
        <span aria-hidden="true" className="pointer-events-none absolute -end-1 -top-1">
          <Badge variant="secondary" size="sm" radius="full">
            {count}
          </Badge>
        </span>
      ) : null}
      {open && !current ? (
        <span
          aria-hidden="true"
          data-open-here=""
          className="bg-foreground/40 pointer-events-none absolute inset-x-0 bottom-0 mx-auto size-1 rounded-full"
        />
      ) : null}
    </span>
  )
}
