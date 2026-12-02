import { useEffect, useRef } from 'react'
import { CloudAlertIcon, CloudCheckIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/cn'

/** Where a file's last write stands: written, on its way, held back on
 *  purpose (a json file that does not parse yet), or failed. */
export type SaveStatusKind = 'saved' | 'saving' | 'held' | 'error'

/**
 * A view header's save state, one icon in a fixed box among the controls, so
 * "Saved" becoming "Saving…" never moves anything; the words are its tooltip
 * and its live region. A failed write is an error, not a caption: it raises
 * a toast once and the icon stays destructive until the next write lands.
 */
export function SaveStatus({
  kind,
  label,
  name,
}: {
  kind: SaveStatusKind
  /** What the state says: "Saved", "Not saved until it parses". */
  label: string
  /** The file's name, for the toast. */
  name: string
}) {
  const previous = useRef(kind)
  useEffect(() => {
    if (kind === 'error' && previous.current !== 'error') toast.error(`Couldn’t save ${name}.`)
    previous.current = kind
  }, [kind, name])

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
