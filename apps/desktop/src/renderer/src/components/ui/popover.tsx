import {
  OverlayActivityContext,
  useActivityOpen,
  useOverlayAutoFocus,
} from '@/hooks/use-editor-activity'
;('use client')

import * as React from 'react'
import { cn } from '@/lib/cn'
import { Popover as PopoverPrimitive } from 'radix-ui'

const PopoverModalContext = React.createContext(false)

function Popover({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const { open, defaultOpen, onOpenChange, modal = false, ...rest } = props
  const overlay = useActivityOpen(open, defaultOpen, onOpenChange)
  return (
    <PopoverModalContext value={modal}>
      <OverlayActivityContext value={overlay.valid}>
        <PopoverPrimitive.Root
          data-slot="popover"
          {...rest}
          modal={modal}
          open={overlay.open}
          onOpenChange={overlay.onOpenChange}
        />
      </OverlayActivityContext>
    </PopoverModalContext>
  )
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

/** Holi: each size's width (docs/ui-system.md, Dialogs and popovers). */
const POPOVER_SIZES = {
  /** 256: a short pick list, a field or two. */
  sm: 'w-64',
  /** 288: a picker with a search, a form of a few fields. */
  md: 'w-72',
  /** 320: a list with two lines a row, a link's fields. */
  lg: 'w-80',
  /** 416: a prompt to write in. */
  xl: 'w-104',
  /** 576, or the room beside the trigger when that is less: a filter builder. */
  '2xl': 'w-144 max-w-(--radix-popover-content-available-width)',
  /** As wide as what it holds: a date picker, a row of swatches. */
  fit: 'w-auto',
  /** As wide as its trigger: a search field's suggestions. */
  trigger: 'w-(--radix-popover-trigger-width)',
  /** The event card: tall, up to the window's height. */
  calendar:
    'w-[min(32rem,calc(100vw-2rem))] max-h-[min(52rem,calc(100dvh-2rem),var(--radix-popover-content-available-height))] min-h-0 overflow-hidden',
} as const

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  variant = 'default',
  size = 'md',
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & {
  /** `flush` drops the padding and gap, for a list or menu that draws its own edges. */
  variant?: 'default' | 'flush'
  /** Holi: the width. */
  size?: keyof typeof POPOVER_SIZES
}) {
  const openAutoFocus = useOverlayAutoFocus(props.onOpenAutoFocus)
  const closeAutoFocus = useOverlayAutoFocus(props.onCloseAutoFocus)
  const modal = React.useContext(PopoverModalContext)
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        data-modal={modal}
        data-size={size}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          // Holi: grows from its trigger and shrinks back on the house motion (docs/ui-system.md, Motion).
          'z-50 flex origin-(--radix-popover-content-transform-origin) flex-col gap-2.5 rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden data-open:motion-in-origin data-closed:motion-out-origin',
          POPOVER_SIZES[size],
          variant === 'flush' && 'gap-0 p-0',
          className,
        )}
        {...props}
        onOpenAutoFocus={openAutoFocus}
        onCloseAutoFocus={closeAutoFocus}
      />
    </PopoverPrimitive.Portal>
  )
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="popover-header"
      className={cn('flex flex-col gap-0.5 text-sm', className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: React.ComponentProps<'h2'>) {
  return <div data-slot="popover-title" className={cn('type-heading', className)} {...props} />
}

function PopoverDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="popover-description"
      className={cn('type-label', className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
