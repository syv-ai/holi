import { cn } from "@/lib/cn"

function Skeleton({
  className,
  variant = "pulse",
  ...props
}: React.ComponentProps<"div"> & { variant?: "pulse" | "shimmer" }) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "rounded-md bg-muted motion-reduce:animate-none",
        variant === "shimmer" ? "motion-shimmer blur-xs" : "animate-pulse",
        className
      )}
      {...props}
    />
  )
}

export { Skeleton }
