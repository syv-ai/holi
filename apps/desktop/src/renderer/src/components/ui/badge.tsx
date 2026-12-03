// ReUI: @reui/badge (`npx shadcn@latest view @reui/badge` shows the published source)
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/cn"

const badgeVariants = cva(
  [
    "relative inline-flex shrink-0 items-center justify-center w-fit font-medium whitespace-nowrap outline-none transition-shadow",
    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-3",
  ],
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        info: "bg-info text-badge-solid-foreground",
        success: "bg-success text-badge-solid-foreground",
        warning: "bg-warning text-badge-solid-foreground",
        destructive: "bg-destructive text-destructive-solid-foreground",
        focus: "bg-focus text-badge-solid-foreground",
        invert: "bg-invert text-invert-foreground",
      },
      // Holi: a step roomier than stock, and no type under text-xs.
      size: {
        xs: "px-1.5 py-0.25 text-xs leading-none h-4.5 min-w-4.5 gap-1",
        sm: "px-2 py-0.5 text-xs h-5 min-w-5 gap-1",
        default: "px-2.5 py-0.5 text-xs h-6 min-w-6 gap-1.5",
        lg: "px-3 py-1 text-sm h-7 min-w-7 gap-1.5",
        xl: "px-3.5 py-1 text-sm h-8 min-w-8 gap-2",
      },
      // Holi: a categorical colour (a task label's), a light fill under the
      // solid badges' dark text; it replaces the variant's fill.
      hue: {
        amber: "bg-amber-300 text-badge-solid-foreground dark:bg-amber-400",
        lime: "bg-lime-300 text-badge-solid-foreground dark:bg-lime-400",
        teal: "bg-teal-300 text-badge-solid-foreground dark:bg-teal-400",
        cyan: "bg-cyan-300 text-badge-solid-foreground dark:bg-cyan-400",
        indigo: "bg-indigo-300 text-badge-solid-foreground dark:bg-indigo-400",
        purple: "bg-purple-300 text-badge-solid-foreground dark:bg-purple-400",
        fuchsia: "bg-fuchsia-300 text-badge-solid-foreground dark:bg-fuchsia-400",
        rose: "bg-rose-300 text-badge-solid-foreground dark:bg-rose-400",
      },
      /** `default`: active style radius. `full`: pill radius. */
      radius: {
        default: "rounded-sm",
        full: "rounded-full",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      radius: "default",
    },
  }
)

interface BadgeProps
  extends React.ComponentProps<"span">, VariantProps<typeof badgeVariants> {
  asChild?: boolean
}

function Badge({
  className,
  variant,
  size,
  hue,
  radius,
  asChild = false,
  ...props
}: BadgeProps) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant, size, hue, radius, className }))}
      {...props}
    />
  )
}

export { Badge, badgeVariants, type BadgeProps }
