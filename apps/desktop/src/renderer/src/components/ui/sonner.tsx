import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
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
          "--normal-border": "transparent",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast",
        },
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
