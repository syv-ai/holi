import type { ComponentProps, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ShortcutKeys } from './shortcut-keys'

export function IconButton({
  label,
  tooltip,
  body,
  shortcut,
  tooltipSide,
  children,
  variant = 'ghost',
  size = 'icon-sm',
  ...props
}: ComponentProps<typeof Button> & {
  label: string
  tooltip?: ReactNode
  body?: ReactNode
  shortcut?: readonly string[]
  tooltipSide?: ComponentProps<typeof TooltipContent>['side']
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant={variant} size={size} aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      {body === undefined ? (
        <TooltipContent side={tooltipSide}>
          {tooltip ?? (
            <>
              {label}
              {shortcut ? <ShortcutKeys keys={shortcut} /> : null}
            </>
          )}
        </TooltipContent>
      ) : (
        <TooltipContent side={tooltipSide} title={label} body={body} />
      )}
    </Tooltip>
  )
}
