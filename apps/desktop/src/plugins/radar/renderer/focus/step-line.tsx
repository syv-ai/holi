/**
 * A task's workflow step on its card, and the control that changes it
 * (docs/features/radar.md, Focus). The line is the task's own path
 * (`flow.steps`: skipped steps left out, a step of the person's own in
 * place, drawn as a dot rather than a segment) as a row of small marks, the
 * ones behind it filled, its own strong (or in the destructive colour when
 * it came back failed), the rest empty; and the step named with how far
 * along it is ("Review · 2 of 6"). Why it is there is the card's
 * description.
 *
 * The line is one button that opens the step menu: the whole path to
 * choose from, the step it is at checked, any step forwards or back in one
 * choice; then the path itself (a workflow step skipped or brought back, a
 * step of the person's own added, or the one it is at taken out) and Not
 * code work. Each is the person's own change, said with Undo (`useSteer`).
 * Nothing main would refuse is offered (`skipChoicesOf`).
 */
import { ChevronsUpDown } from 'lucide-react'
import { cn } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { skipChoicesOf } from '../../shared/focus'
import type { Item } from '../../shared/rank'
import { isExtraStep, WORKFLOWS, type FlowView } from '../../shared/workflow'
import { useSteer } from './use-flow'

function Marks({ flow }: { flow: FlowView }): React.JSX.Element {
  const failed = flow.note !== undefined && flow.note.step === flow.step && !flow.note.ok
  return (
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
  )
}

export function StepLine({
  item,
  flow,
  onAddStep,
}: {
  item: Item
  flow: FlowView
  /** Open the dialog that asks for a step of the person's own. */
  onAddStep: () => void
}): React.JSX.Element {
  const steer = useSteer()
  const choices = skipChoicesOf(flow)
  // A step of the person's own is taken out, unless nothing follows it
  // (closing the task is the way out then).
  const own = isExtraStep(flow.step) && flow.last !== true ? flow.step : null
  const goTo = (id: string) => {
    const to = flow.steps.find((s) => s.id === id)
    if (to === undefined || to.id === flow.step) return
    void steer(item, { to: 'step', step: to.id, title: to.title })
  }
  return (
    <div className="flex min-w-0">
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button variant="section" size="inline">
                <span className="flex min-w-0 items-center gap-2">
                  <Marks flow={flow} />
                  <span className="max-w-56 truncate">
                    <span className="font-medium text-foreground">{flow.title}</span>
                    <span className="tabular-nums">
                      {' '}
                      · {flow.index + 1} of {flow.total}
                    </span>
                  </span>
                  <ChevronsUpDown aria-hidden className="size-3" />
                </span>
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Change step</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Go to step</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={flow.step} onValueChange={goTo}>
            {flow.steps.map((s) => (
              <DropdownMenuRadioItem key={s.id} value={s.id}>
                {s.title}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Skip a step</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {choices.map((c) => (
                <DropdownMenuCheckboxItem
                  key={c.id}
                  checked={c.kept}
                  disabled={c.locked}
                  onCheckedChange={(kept) =>
                    void steer(item, { to: kept ? 'unskip' : 'skip', step: c.id, title: c.title })
                  }
                >
                  {c.title}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={onAddStep}>Add a step…</DropdownMenuItem>
          {own !== null && (
            <DropdownMenuItem
              onSelect={() => void steer(item, { to: 'remove', step: own, title: flow.title })}
            >
              Remove this step
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() =>
              void steer(item, { to: 'workflow', workflow: 'plain', title: WORKFLOWS.plain.title })
            }
          >
            Not code work
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
