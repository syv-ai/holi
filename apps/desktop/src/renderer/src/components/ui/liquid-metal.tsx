/**
 * Holi's floating glass: see-through, blurred panes with a frost of dither
 * along their top edge, and round controls (index.css, Glass). Holi's
 * floating surfaces (the agent dock) are built from these, so the look lives
 * in one place.
 */
import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/cn'

/** A glass pane with a plain hairline round its edge. */
function LiquidGlass({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="liquid-glass" className={cn('lm-glass', className)} {...props} />
}

/** A recessed well in a pane, for content with a ground of its own. */
function LiquidWell({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="liquid-well" className={cn('lm-well', className)} {...props} />
}

const liquidButtonVariants = cva('cursor-default select-none', {
  variants: {
    shape: {
      /** A labelled pill on the glass. */
      pill: 'lm-pill [&_svg]:size-3.5 [&_svg]:shrink-0',
      /** Bare and round: what it holds (an orb) is its look. */
      round: 'lm-round',
      /** Round frosted glass with a plain edge, for an icon (+, ⋯). */
      glass: 'lm-round lm-glass-round [&_svg]:size-4',
      /** A row of words on the glass. */
      row: 'lm-row',
    },
  },
  defaultVariants: { shape: 'pill' },
})

function LiquidButton({
  className,
  shape = 'pill',
  type = 'button',
  ...props
}: React.ComponentProps<'button'> & VariantProps<typeof liquidButtonVariants>) {
  return (
    <button
      type={type}
      data-slot="liquid-button"
      data-shape={shape}
      className={cn(liquidButtonVariants({ shape }), className)}
      {...props}
    />
  )
}

/** A count on a pill; `alert` when it waits on you. */
function LiquidCount({
  className,
  alert = false,
  ...props
}: React.ComponentProps<'span'> & { alert?: boolean }) {
  return (
    <span
      data-slot="liquid-count"
      data-alert={alert ? '' : undefined}
      className={cn('lm-count', className)}
      {...props}
    />
  )
}

export { LiquidButton, LiquidCount, LiquidGlass, LiquidWell }
