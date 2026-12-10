/**
 * One open task in Focus (docs/features/radar.md, Focus): its title, which
 * opens it where it lives; with a workflow, the step it is at
 * (`step-line.tsx`); one line of why it is open (whose turn, who waits, how
 * long; with a workflow, why it is at its step); its project and case; the
 * card's one primary button at its top right, which is the step's action
 * when it has one ("Mark tested", "Open the PR", "Merge"), with a quiet
 * button beside the project naming the step's place, else Send, which goes
 * to the place; at Pull request and Merge, a second quiet button for the
 * dev preview when its Dash task has one (`flow.preview`); and the rest
 * behind one menu, steering the step and the task's own path among it (a
 * step skipped or brought back, a step of the person's own added or taken
 * out; that step's primary button is "Mark done"; with nothing after the
 * step, once its work is done, the primary button is "Done", the ordinary
 * close, so there is always a way out). A workflow Radar guessed
 * says so in one quiet line, with Yes and Not code to settle it.
 * Expanded, it has a field for a word to send with it, where Enter sends.
 * A collapsed card expands when it is clicked or reached by the keyboard.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowUpRight, MoreHorizontal } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, cn } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupInput } from '@/components/ui/input-group'
import { IconButton } from '@/composites/icon-button'
import { cardLineOf, flowOf, sendLabelOf, skippedOf } from '../../shared/focus'
import type { Item } from '../../shared/rank'
import {
  isExtraStep,
  WORKFLOW_IDS,
  WORKFLOWS,
  type AnyStepId,
  type StepId,
  type WorkflowId,
} from '../../shared/workflow'
import { radarCap } from '../radar-cap'
import { useSayWrong } from '../radar-row'
import { doneNoteAtom, message, radarAtom, shownItemAtom } from '../state'
import { useUndoToast } from '../undo-toast'
import { useScope } from '../use-scope'
import { AddStepDialog } from './add-step-dialog'
import { NeedsInfoDialog } from './needs-info-dialog'
import { StepLine } from './step-line'
import { useSteer } from './use-flow'

const SNOOZES = [
  { label: 'For 3 hours', until: '3h' },
  { label: 'Until tomorrow', until: 'tomorrow' },
  { label: 'Until Monday', until: 'monday' },
  { label: 'Until next week', until: 'next-week' },
] as const

type Act = { verb: 'snooze'; until: string } | { verb: 'done' } | { verb: 'drop' }

const SAID: Readonly<Record<Act['verb'], string>> = {
  snooze: 'Snoozed',
  done: 'Done',
  drop: 'Dropped',
}

/** Snooze, close or drop a task as the person's own change, then say so
 *  with Undo. */
function useAct(): (item: Item, act: Act) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  return async (item, act) => {
    if (remote === null) return
    const said = { id: item.id, by: 'you' as const, scope: placeOf(item.id) }
    try {
      setRadar(
        act.verb === 'snooze'
          ? await radarCap.snooze(remote, { ...said, until: act.until })
          : act.verb === 'done'
            ? await radarCap.done(remote, said)
            : await radarCap.drop(remote, said),
      )
      void undoToast(SAID[act.verb], item.id, item.title)
    } catch (e) {
      toast(`Could not do that: ${message(e)}`)
    }
  }
}

/** Steering the task's workflow by hand: on, back, to a step by name, or
 *  into another workflow; and its own path: a step skipped or brought back,
 *  a step of the person's own added before this one or taken out. A task
 *  with no steps can only be put into one. Nothing main would refuse is
 *  offered: with nothing after the step (`flow.last`) there is no next step
 *  and the step is not skipped or taken out (closing it is the way out),
 *  and the workflow's last step left in the path is not skipped. */
function SteerItems({ item, onAddStep }: { item: Item; onAddStep: () => void }): React.JSX.Element {
  const steer = useSteer()
  const flow = flowOf(item)
  const current = item.flow?.workflow ?? 'plain'
  const at = flow === null || flow.last === true ? undefined : flow.steps[flow.index]
  // Skipping is for the workflow's own steps: a step of the person's own is
  // taken out instead.
  const workflowSteps = flow === null ? [] : flow.steps.filter((s) => !isExtraStep(s.id))
  const later =
    flow === null || workflowSteps.length <= 1
      ? []
      : flow.steps
          .slice(flow.index + 1)
          .filter((s): s is { id: StepId; title: string } => !isExtraStep(s.id))
  const skipped = flow === null ? [] : skippedOf(flow)
  return (
    <>
      {flow !== null && (
        <>
          <DropdownMenuItem
            disabled={flow.last === true || flow.index >= flow.total - 1}
            onSelect={() => void steer(item, { to: 'next' })}
          >
            Next step
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={flow.index === 0}
            onSelect={() => void steer(item, { to: 'back' })}
          >
            Back a step
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Go to step</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {flow.steps.map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  disabled={s.id === flow.step}
                  onSelect={() => void steer(item, { to: 'step', step: s.id, title: s.title })}
                >
                  {s.title}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          {at !== undefined && <ThisStepItem item={item} id={at.id} title={at.title} />}
          {later.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Skip step</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {later.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    onSelect={() => void steer(item, { to: 'skip', step: s.id, title: s.title })}
                  >
                    {s.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {skipped.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Restore skipped</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {skipped.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    onSelect={() => void steer(item, { to: 'unskip', step: s.id, title: s.title })}
                  >
                    {s.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuItem onSelect={onAddStep}>Add a step before this…</DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Switch workflow</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {WORKFLOW_IDS.map((id) => (
            <DropdownMenuItem
              key={id}
              disabled={id === current}
              onSelect={() =>
                void steer(item, { to: 'workflow', workflow: id, title: WORKFLOWS[id].title })
              }
            >
              {WORKFLOWS[id].title}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}

/** The step the task is at, out of its path: a step of the person's own
 *  is taken out, one of its workflow's skipped. */
function ThisStepItem({
  item,
  id,
  title,
}: {
  item: Item
  id: AnyStepId
  title: string
}): React.JSX.Element {
  const steer = useSteer()
  return isExtraStep(id) ? (
    <DropdownMenuItem onSelect={() => void steer(item, { to: 'remove', step: id, title })}>
      Remove this step
    </DropdownMenuItem>
  ) : (
    <DropdownMenuItem onSelect={() => void steer(item, { to: 'skip', step: id, title })}>
      Skip this step
    </DropdownMenuItem>
  )
}

/** Radar's guess at a task's workflow, for the person to settle in one
 *  click: code work (it stays) or not (it goes plain). One click at a time. */
function GuessLine({ item }: { item: Item }): React.JSX.Element {
  const steer = useSteer()
  const [busy, setBusy] = useState(false)
  const answer = (workflow: WorkflowId) => {
    if (busy) return
    setBusy(true)
    void steer(item, {
      to: 'workflow',
      workflow,
      title: WORKFLOWS[workflow].title,
      guess: true,
    }).finally(() => setBusy(false))
  }
  return (
    <div
      role="group"
      aria-label="Radar’s guess"
      className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <span className="truncate">Radar’s guess: code work</span>
      <Button variant="section" size="inline" disabled={busy} onClick={() => answer('code-change')}>
        Yes
      </Button>
      <Button variant="section" size="inline" disabled={busy} onClick={() => answer('plain')}>
        Not code
      </Button>
    </div>
  )
}

/** Everything else that can be done to a task, quietly, in one menu. */
function MoreMenu({
  item,
  onNeedsInfo,
  onAddStep,
}: {
  item: Item
  onNeedsInfo: () => void
  onAddStep: () => void
}): React.JSX.Element {
  const act = useAct()
  const sayWrong = useSayWrong()
  const doneNote = useSetAtom(doneNoteAtom)
  const show = useSetAtom(shownItemAtom)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={`More for ${item.title}`}>
          <MoreHorizontal aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Snooze</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {SNOOZES.map((s) => (
              <DropdownMenuItem
                key={s.until}
                onSelect={() => void act(item, { verb: 'snooze', until: s.until })}
              >
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={onNeedsInfo}>Needs more information…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void act(item, { verb: 'done' })}>Done</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => doneNote(item)}>Close with a note…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => sayWrong(item)}>This is wrong…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show(item.id)}>Everything about it</DropdownMenuItem>
        <DropdownMenuSeparator />
        <SteerItems item={item} onAddStep={onAddStep} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void act(item, { verb: 'drop' })}>
          Not mine: never show it
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function TaskCard({
  item,
  where,
  expanded,
  arrived,
  onExpand,
  onOpen,
  onSend,
  onAct,
  onPlace,
  onPreview,
}: {
  item: Item
  /** Its project, and its case when it is in one. */
  where: string
  expanded: boolean
  /** It came into a freed slot: it rises in, once. */
  arrived: boolean
  onExpand: () => void
  /** Open it where it lives, without sending it. */
  onOpen: () => void
  /** Send it, with the person's word (maybe empty). */
  onSend: (word: string) => void
  /** Do its workflow step's action; the button waits until it is done. */
  onAct: () => Promise<void>
  /** Open where its workflow step happens, without sending it. */
  onPlace: () => void
  /** Open the dev preview its step offers beside its place; the button
   *  waits until it is open. */
  onPreview: () => Promise<void>
}): React.JSX.Element {
  const [word, setWord] = useState('')
  const [asking, setAsking] = useState(false)
  const [adding, setAdding] = useState(false)
  const [acting, setActing] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const send = () => onSend(word)
  const doAct = () => {
    if (acting) return
    setActing(true)
    void onAct().finally(() => setActing(false))
  }
  const doPreview = () => {
    if (previewing) return
    setPreviewing(true)
    void onPreview().finally(() => setPreviewing(false))
  }
  const flow = flowOf(item)
  const action = flow?.action ?? null
  const place = flow?.place ?? null
  const preview = flow?.preview ?? null
  const showPlace = action !== null && place !== null
  return (
    <div
      role="listitem"
      aria-label={item.title}
      data-expanded={expanded ? '' : undefined}
      className={cn(arrived && 'motion-in-rise')}
      onClick={expanded ? undefined : onExpand}
      onFocus={expanded ? undefined : onExpand}
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <Button
              type="button"
              variant="text"
              size="inline"
              onClick={onOpen}
              className="text-start hover:text-primary"
            >
              <span className="line-clamp-2">{item.title}</span>
            </Button>
          </CardTitle>
          {flow !== null && <StepLine flow={flow} />}
          <CardDescription>
            <span className="line-clamp-3">{cardLineOf(item)}</span>
          </CardDescription>
          <CardAction>
            <div className="flex items-center gap-1">
              <MoreMenu
                item={item}
                onNeedsInfo={() => setAsking(true)}
                onAddStep={() => setAdding(true)}
              />
              {action !== null ? (
                <Button size="sm" disabled={acting} onClick={doAct}>
                  {action.label}
                </Button>
              ) : (
                <IconButton
                  label={`${sendLabelOf(item)}: ${item.title}`}
                  variant="default"
                  onClick={send}
                >
                  <ArrowUpRight aria-hidden />
                </IconButton>
              )}
            </div>
          </CardAction>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3">
            {flow?.guessed === true && <GuessLine item={item} />}
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-xs text-muted-foreground">{where}</p>
              {(showPlace || preview !== null) && (
                <div className="flex shrink-0 items-center gap-2">
                  {preview !== null && (
                    <Button
                      variant="section"
                      size="inline"
                      disabled={previewing}
                      onClick={doPreview}
                    >
                      {preview.label}
                    </Button>
                  )}
                  {action !== null && place !== null && (
                    <Button variant="section" size="inline" onClick={onPlace}>
                      {place.label}
                    </Button>
                  )}
                </div>
              )}
            </div>
            {expanded && (
              <InputGroup>
                <InputGroupInput
                  aria-label={`A word for ${item.title}`}
                  placeholder="Add a word for it, optional"
                  value={word}
                  onChange={(e) => setWord(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                    e.preventDefault()
                    send()
                  }}
                />
              </InputGroup>
            )}
          </div>
        </CardContent>
      </Card>
      <NeedsInfoDialog item={asking ? item : null} onClose={() => setAsking(false)} />
      <AddStepDialog item={adding ? item : null} onClose={() => setAdding(false)} />
    </div>
  )
}
