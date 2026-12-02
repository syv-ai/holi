import { OverlayActivityContext, useActivityOpen } from "@/hooks/use-editor-activity"
import * as React from "react"
import { cn } from "@/lib/cn"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import { Tooltip as TooltipPrimitive } from "radix-ui"

// Holi's one tooltip timing, set here rather than at call sites: a tooltip
// waits 700ms before it opens, and for 300ms after one closes the next trigger
// in the same provider opens at once, so a row of icons reads without waiting.
function TooltipProvider({
  delayDuration = 700,
  skipDelayDuration = 300,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      skipDelayDuration={skipDelayDuration}
      {...props}
    />
  )
}

function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const { open, defaultOpen, onOpenChange, ...rest } = props
  const overlay = useActivityOpen(open, defaultOpen, onOpenChange)
  return <OverlayActivityContext value={overlay.valid}><TooltipPrimitive.Root key={overlay.epoch} data-slot="tooltip" {...rest} open={overlay.open} onOpenChange={overlay.onOpenChange} /></OverlayActivityContext>
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 0,
  title,
  shortcut,
  body,
  children,
  ...props
}: Omit<React.ComponentProps<typeof TooltipPrimitive.Content>, "title"> & {
  // Holi: the rich form. A `title`, then optional key caps on its right
  // (`["⇧", "⌘", "M"]`) and a `body` line under it; children follow the body.
  title?: React.ReactNode
  shortcut?: readonly string[]
  body?: React.ReactNode
}) {
  const rich = title !== undefined
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        data-layout={rich ? "rich" : "plain"}
        sideOffset={sideOffset}
        className={cn(
          // Holi: the popover surface, `text-sm` and more room than
          // upstream's `px-3 py-1.5 text-xs`; the layout differs by form.
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) rounded-md bg-popover text-sm text-popover-foreground shadow-md data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          rich
            ? "flex-col gap-1 px-4 py-3"
            : "items-center gap-1.5 px-4 py-2 has-data-[slot=kbd]:pr-2",
          className
        )}
        {...props}
      >
        {rich ? (
          <>
            <div className="flex items-center gap-4">
              <span className="font-medium">{title}</span>
              {shortcut ? (
                <KbdGroup className="ms-auto">
                  {shortcut.map((key) => (
                    <Kbd key={key}>{key}</Kbd>
                  ))}
                </KbdGroup>
              ) : null}
            </div>
            {body ? <p className="text-xs text-muted-foreground">{body}</p> : null}
            {children}
          </>
        ) : (
          children
        )}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-popover fill-popover" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
