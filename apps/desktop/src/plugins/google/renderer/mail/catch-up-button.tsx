import { SparklesIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/plugin-api'

export interface CatchUpControl {
  pending: boolean
  /** Why the last catch-up did not start; the icon stays destructive until
   *  the next one does. The toast saying so is raised by the shell. */
  error: string | null
  /** False while a session from an earlier attempt may still be running. */
  retryable: boolean
  /** That session is known, so it can be opened or stopped from here. */
  recovery: boolean
  cleanupPending: boolean
  cleanupFailed: boolean
  start: () => void
  openSurvivor: () => void
  stopSurvivor: () => void
}

/**
 * The header's Catch me up. A failure turns its icon destructive with the
 * reason in its tooltip, rather than a line printed above the list
 * (docs/ui-system.md, States); clicking it again retries. When the last
 * attempt may have left a session running, it opens a menu to open or stop
 * that session instead of starting another.
 */
export function CatchUpButton({ control, visible }: { control: CatchUpControl; visible: boolean }) {
  const { pending, error, retryable, recovery, cleanupPending, cleanupFailed } = control
  const icon = (
    <SparklesIcon
      aria-hidden="true"
      className={cn(error !== null && 'text-destructive', pending && 'motion-pulse')}
    />
  )
  const tip = visible && (
    <TooltipContent title="Catch me up" body={pending ? 'Starting…' : (error ?? undefined)} />
  )

  if (!retryable && recovery)
    return (
      <DropdownMenu key={`catch-up-${visible ? 'visible' : 'hidden'}`}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Catch me up">
                {icon}
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          {tip}
        </Tooltip>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={cleanupPending} onSelect={control.openSurvivor}>
            Open surviving session
          </DropdownMenuItem>
          <DropdownMenuItem disabled={cleanupPending} onSelect={control.stopSurvivor}>
            {cleanupPending
              ? 'Confirming stop…'
              : cleanupFailed
                ? 'Retry cleanup'
                : 'Stop surviving session'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={pending ? 'Starting catch-up' : 'Catch me up'}
          disabled={pending || !retryable}
          onClick={control.start}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      {tip}
    </Tooltip>
  )
}
