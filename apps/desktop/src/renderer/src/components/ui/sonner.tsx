import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // Holi: status is the icon's colour alone; the text stays the
      // foreground and the surface the neutral popover (docs/ui-system.md#colour).
      icons={{
        success: (
          <CircleCheckIcon className="size-4 text-success-foreground" />
        ),
        info: (
          <InfoIcon className="size-4 text-info-foreground" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4 text-warning-foreground" />
        ),
        error: (
          <OctagonXIcon className="size-4 text-destructive-foreground" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          // Holi: a floating surface has a shadow and no border of its own.
          "--normal-border": "transparent",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
        // Holi: more room than sonner's 16px. Its stylesheet is unlayered, so
        // a utility class cannot reach the toast's padding; its `style` can.
        style: {
          padding: "calc(var(--spacing) * 4) calc(var(--spacing) * 5)",
          gap: "calc(var(--spacing) * 2.5)",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
