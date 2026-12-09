/**
 * A task's workflow step on its card (docs/features/radar.md, Focus): the
 * task's own path (`flow.steps`: skipped steps left out, a step of the
 * person's own in place, drawn as a dot rather than a segment) as a row of
 * small marks, the ones behind it filled, its own strong (or in the
 * destructive colour when it came back failed), the rest empty; and the
 * step named with how far along it is ("Review · 2 of 6"). Why it is there
 * is the card's description.
 */
import { cn } from '@/plugin-api'
import type { FlowView } from '../../shared/workflow'

export function StepLine({ flow }: { flow: FlowView }): React.JSX.Element {
  const failed = flow.note !== undefined && flow.note.step === flow.step && !flow.note.ok
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span aria-hidden className="flex shrink-0 items-center gap-0.5">
        {flow.steps.map((s, n) => (
          <span
            key={s.id}
            data-step={n < flow.index ? 'done' : n === flow.index ? 'now' : 'ahead'}
            data-own={s.extra === true ? '' : undefined}
            className={cn(
              'rounded-full',
              s.extra === true ? 'size-1' : 'h-1 w-3',
              n < flow.index && 'bg-primary/40',
              n === flow.index && (failed ? 'bg-destructive' : 'bg-primary'),
              n > flow.index && 'bg-muted',
            )}
          />
        ))}
      </span>
      <span className="truncate">
        <span className="font-medium text-foreground">{flow.title}</span>
        <span className="tabular-nums">
          {' '}
          · {flow.index + 1} of {flow.total}
        </span>
      </span>
    </div>
  )
}
