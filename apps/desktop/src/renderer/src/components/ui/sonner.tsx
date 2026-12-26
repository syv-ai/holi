import { useTheme } from "next-themes"
import { DismissableLayer } from "radix-ui/internal"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme()

  return (
    <DismissableLayer.Branch>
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
            pointerEvents: "auto",
          } as React.CSSProperties
        }
        toastOptions={{
          classNames: {
            toast: "cn-toast",
            content: "max-h-[20vh] overflow-y-auto overscroll-contain",
            description: "whitespace-pre-line",
            closeButton:
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
          },
          style: {
            padding: "calc(var(--spacing) * 4) calc(var(--spacing) * 5)",
            gap: "calc(var(--spacing) * 2.5)",
          },
        }}
        {...props}
      />
    </DismissableLayer.Branch>
  )
}

export { Toaster }
