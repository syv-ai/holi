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
        // Holi: fades on the house motion (docs/ui-system.md, Motion).
        "fixed inset-0 isolate z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-open:motion-in-fade data-closed:motion-out-fade",
        className
      )}
      {...props}
    />
  )
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  variant = "default",
  size = "default",
  scrollable = false,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  /** `flush` drops the padding and gap, for content that draws its own edges. */
  variant?: "default" | "flush"
  /** The width from `sm` up, for a dialog whose width is chosen at runtime
   *  (a plugin's, by the size it asked for). `tall` is a palette's: a fixed
   *  height near two thirds of the window, which its column fills. */
  size?: "default" | "md" | "lg" | "3xl" | "6xl" | "media" | "tall"
  /** Keep the header visible while a constrained body scrolls. */
  scrollable?: boolean
}) {
  const openAutoFocus = useOverlayAutoFocus(props.onOpenAutoFocus)
  const closeAutoFocus = useOverlayAutoFocus(props.onCloseAutoFocus)
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        className={cn(
          // Holi: grows from its centre and shrinks back on the house motion (docs/ui-system.md, Motion).
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none sm:max-w-sm data-open:motion-in-origin data-closed:motion-out-origin",
          variant === "flush" && "gap-0 p-0",
          size === "md" && "sm:max-w-md",
          size === "lg" && "sm:max-w-lg",
          size === "3xl" && "sm:max-w-3xl",
          size === "6xl" && "sm:max-w-6xl",
          size === "media" &&
            "sm:max-w-6xl max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)] overflow-hidden",
          size === "tall" &&
            "flex h-[clamp(20rem,65dvh,48rem)] max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-xl",
          scrollable && "h-[min(40rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden",
          className
        )}
        {...props}
        onOpenAutoFocus={openAutoFocus}
        onCloseAutoFocus={closeAutoFocus}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-2 right-2"
              size="icon-sm"
            >
              <XIcon
              />
              <span className="sr-only">Close</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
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
      className={cn(
        "text-base leading-none font-medium",
        className
      )}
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
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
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
