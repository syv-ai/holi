import { OverlayActivityContext, useActivityOpen, useOverlayAutoFocus } from "@/hooks/use-editor-activity"
"use client"

import * as React from "react"
import { cn } from "@/lib/cn"
import { Dialog as DialogPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const { open, defaultOpen, onOpenChange, ...rest } = props
  const overlay = useActivityOpen(open, defaultOpen, onOpenChange)
  return <OverlayActivityContext value={overlay.valid}><DialogPrimitive.Root data-slot="dialog" {...rest} open={overlay.open} onOpenChange={overlay.onOpenChange} /></OverlayActivityContext>
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-open:motion-in-fade data-closed:motion-out-fade",
        className
      )}
      {...props}
    />
  )
}

const DIALOG_SIZES = {
  sm: "max-w-105",
  md: "max-w-120",
  lg: "max-w-160",
  xl: "max-w-190",
  nav: "h-190 max-w-240",
  media: "max-w-6xl",
  tall: "h-[clamp(20rem,65dvh,48rem)] max-w-xl",
} as const

function focusFirstControl(event: Event) {
  const content = event.currentTarget
  if (!(content instanceof HTMLElement)) return
  const control = Array.from(
    content.querySelectorAll<HTMLElement>(
      "input:not([type=hidden]), select, textarea, button, [tabindex], [contenteditable=true]"
    )
  ).find(
    (el) =>
      el.tabIndex >= 0 &&
      !el.matches(":disabled") &&
      el.closest("[data-slot=dialog-header], [aria-hidden=true], [hidden], [inert]") === null
  )
  if (control === undefined) return
  event.preventDefault()
  control.focus()
  if (control instanceof HTMLInputElement) control.select()
}

const DialogFooterContext = React.createContext<{
  hasFooter: boolean
  announceFooter: () => () => void
} | null>(null)

function DialogContent({
  className,
  children,
  size = "md",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: keyof typeof DIALOG_SIZES
}) {
  const openAutoFocus = useOverlayAutoFocus((event) => {
    props.onOpenAutoFocus?.(event)
    if (!event.defaultPrevented) focusFirstControl(event)
  })
  const closeAutoFocus = useOverlayAutoFocus(props.onCloseAutoFocus)
  const [footers, setFooters] = React.useState(0)
  const announceFooter = React.useCallback(() => {
    setFooters((n) => n + 1)
    return () => setFooters((n) => n - 1)
  }, [])
  const footer = React.useMemo(
    () => ({ hasFooter: footers > 0, announceFooter }),
    [footers, announceFooter]
  )
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl bg-popover text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none data-open:motion-in-origin data-closed:motion-out-origin",
          DIALOG_SIZES[size],
          className
        )}
        {...props}
        onOpenAutoFocus={openAutoFocus}
        onCloseAutoFocus={closeAutoFocus}
      >
        <DialogFooterContext value={footer}>{children}</DialogFooterContext>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({
  className,
  children,
  actions,
  showCloseButton = true,
  ...props
}: React.ComponentProps<"div"> & {
  actions?: React.ReactNode
  showCloseButton?: boolean
}) {
  const footer = React.use(DialogFooterContext)
  const showClose = showCloseButton && footer?.hasFooter !== true
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex shrink-0 items-start gap-3 px-5 pt-4 pb-3", className)}
      {...props}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">{children}</div>
      {actions !== undefined || showClose ? (
        <div className="-me-2 flex shrink-0 items-center gap-1">
          {actions}
          {showClose && (
            <DialogPrimitive.Close data-slot="dialog-close" asChild>
              <Button variant="ghost" size="icon-sm">
                <XIcon />
                <span className="sr-only">Close</span>
              </Button>
            </DialogPrimitive.Close>
          )}
        </div>
      ) : null}
    </div>
  )
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5",
        className
      )}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  start,
  status,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  start?: React.ReactNode
  status?: React.ReactNode
}) {
  const announceFooter = React.use(DialogFooterContext)?.announceFooter
  React.useLayoutEffect(() => announceFooter?.(), [announceFooter])
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex shrink-0 flex-col gap-2 px-5 pt-3 pb-4", className)}
      {...props}
    >
      {status}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {start ? (
          <div className="me-auto flex items-center gap-2">{start}</div>
        ) : null}
        {children}
      </div>
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("type-title", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "type-label *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
