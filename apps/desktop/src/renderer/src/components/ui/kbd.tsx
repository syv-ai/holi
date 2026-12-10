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

export { Kbd, KbdGroup }
