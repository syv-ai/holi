import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/cn"
import { Slot } from "radix-ui"

// Holi: `motion-respond` for upstream's `transition-all`, and a press that
// sinks a little (a scale, not upstream's 1px drop) so a click feels like one.
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap motion-respond outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 motion-safe:active:not-aria-[haspopup]:scale-97 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          "bg-destructive text-destructive-solid-foreground hover:bg-destructive focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:hover:bg-destructive dark:focus-visible:ring-destructive/40",
        link: "text-primary underline-offset-4 hover:underline",
        text: "text-foreground",
        // A ghost button in the chrome's quiet type: muted words at normal
        // weight, as the strip's tab count reads.
        quiet:
          "font-normal text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        section:
          "text-xs text-muted-foreground hover:text-foreground aria-expanded:text-foreground",
        // A ghost button whose action deletes: the destructive glyph and
        // words, on the same neutral hover as ghost (no tint of its own hue).
        "ghost-destructive":
          "text-destructive hover:bg-muted hover:text-destructive aria-expanded:bg-muted aria-expanded:text-destructive dark:hover:bg-muted/50",
        dashed:
          "border-dashed border-border bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground",
      },
      size: {
        // Holi: a step more side padding than upstream on default, xs, sm
        // and lg, so a labelled button has room around its words.
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2.5 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-3 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        row: "h-auto justify-start gap-2.5 px-2 py-1.5 text-left font-normal",
        field:
          "h-auto w-full min-w-0 justify-start gap-2.5 px-2 py-1.5 text-left font-normal",
        inline:
          "h-auto gap-1 rounded-sm px-0 py-0 font-normal whitespace-normal",
        media:
          "h-auto w-full min-w-0 max-w-full p-0 [&_svg:not([class*='size-'])]:h-auto [&_svg:not([class*='size-'])]:w-full [&_svg:not([class*='size-'])]:max-w-full [&_img]:h-auto [&_img]:w-auto [&_img]:max-w-full [&_img]:max-h-80 [&_img]:rounded-md [&_img]:in-[td]:max-h-80 [&_img]:in-[th]:max-h-80",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
      },
    },
    compoundVariants: [
      // Holi: an icon-only button's glyph grows a little under the pointer,
      // and a ghost one's rests muted and brightens (`quiet` already does).
      {
        size: ["icon", "icon-xs", "icon-sm", "icon-lg"],
        className: "[&_svg]:motion-respond motion-safe:hover:[&_svg]:scale-110",
      },
      {
        variant: "ghost",
        size: ["icon", "icon-xs", "icon-sm", "icon-lg"],
        className: "text-muted-foreground",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
