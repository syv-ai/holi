import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react"
import { createPortal } from "react-dom"
import { Slot } from "radix-ui"
import { cn } from "@/lib/cn"

function Kbd({ className, variant = "default", ...props }: React.ComponentProps<"kbd"> & { variant?: "default" | "tab-shortcut" }) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none [&_svg:not([class*='size-'])]:size-3",
        variant === "tab-shortcut" && "fixed top-[calc(anchor(bottom)-2px)] left-[anchor(center)] z-50 -translate-x-1/2 [position-anchor:--tab-shortcut] [position-visibility:anchors-visible]",
        className
      )}
      {...props}
    />
  )
}

function KbdGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  )
}

function KbdShortcut({ children, shortcut, side = "right" }: { children: ReactElement; shortcut?: string; side?: "right" | "top" }) {
  const anchor = `--kbd-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`
  const target = useRef<HTMLElement>(null)
  const [available, setAvailable] = useState(false)
  useLayoutEffect(() => {
    if (!shortcut || target.current === null) return
    const node = target.current
    const update = () => setAvailable(node.closest('[inert], [hidden], [aria-hidden="true"]') === null)
    update()
    const observer = new MutationObserver(update)
    for (let ancestor: HTMLElement | null = node; ancestor !== null; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["inert", "hidden", "aria-hidden"] })
    }
    return () => observer.disconnect()
  }, [shortcut])
  return (
    <>
      <Slot.Root ref={target} style={{ anchorName: anchor } as CSSProperties}>{children}</Slot.Root>
      {shortcut && available ? createPortal(
        <Kbd
          aria-hidden="true"
          style={{ positionAnchor: anchor } as CSSProperties}
          className={cn(
            "fixed z-50 [position-visibility:anchors-visible]",
            side === "right"
              ? "top-[anchor(center)] left-[calc(anchor(right)+4px)] -translate-y-1/2"
              : "top-[calc(anchor(top)-4px)] left-[anchor(center)] -translate-x-1/2 -translate-y-full",
          )}
        >{shortcut}</Kbd>, document.body,
      ) : null}
    </>
  )
}

export { Kbd, KbdGroup, KbdShortcut }
