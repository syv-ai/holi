import { useEffect, useId, useRef } from 'react'
import { CloudAlertIcon, CloudCheckIcon } from 'lucide-react'
import { toast } from '@/lib/toast'

import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

export type SaveStatusKind = 'saved' | 'saving' | 'held' | 'error'

export function SaveStatus({
  kind,
  label,
  name,
}: {
  kind: SaveStatusKind
  label: string
  name: string
}) {
  const id = `save-status${useId()}`
  const previous = useRef(kind)
  useEffect(() => {
    if (kind === 'error' && previous.current !== 'error')
      toast.error(`Couldn’t save ${name}.`, { id })
    if (kind === 'saved' && previous.current !== 'saved') toast.dismiss(id)
    previous.current = kind
  }, [id, kind, name])

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-save-status={kind}
          tabIndex={0}
          aria-label={label}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-ring',
            kind === 'error' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {kind === 'saving' ? (
            <Spinner aria-hidden="true" />
          ) : kind === 'saved' ? (
            <CloudCheckIcon aria-hidden="true" className="size-4" />
          ) : (
            <CloudAlertIcon aria-hidden="true" className="size-4" />
          )}
          <span aria-live="polite" className="sr-only">
            {label}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
