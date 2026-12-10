/**
 * One open task in Focus (docs/features/radar.md, Focus), top to bottom:
 * where it lives ("Holi · Login"), its project and case, in one quiet line;
 * its title, which opens the task itself where it came from (the pull
 * request, the mail, the minutes, the note) without sending it; with a
 * workflow, the step it is at, which is the control that changes it
 * (`step-line.tsx`); one line of why it is open; a few quiet buttons (the
 * step's place, the dev preview, Review again when the primary button is
 * the review's look); and, on the expanded card, a field whose placeholder
 * says what its word does, where Enter presses the primary button.
 *
 * The primary button, at the top right, always says in words where the task
 * goes or what happens (`mainActionOf`): the step's action ("Merge", "Mark
 * tested", "Done"), else Send's place ("Start in Dash", "Open the preview",
 * "Open the PR", "Open in Mail"). The rest is behind one short menu: Snooze,
 * Waiting on someone, Done, Done with a note, This is wrong, Show details,
 * Treat as code work on a task with no workflow, and Not mine. A workflow
 * Radar guessed says so in one quiet line, with Yes and Not code to settle
 * it. A collapsed card expands when it is clicked or reached by the
 * keyboard.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { MoreHorizontal } from 'lucide-react'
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
import {
  cardLineOf,
  flowOf,
  mainActionOf,
  quietActionsOf,
  wordHintOf,
  type QuietAction,
} from '../../shared/focus'
import type { Item } from '../../shared/rank'
import { WORKFLOWS, type WorkflowId } from '../../shared/workflow'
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

/** Everything else that can be done to a task, quietly, in one short menu.
 *  Changing its step and path is the step line's (`step-line.tsx`); a task
 *  with no workflow can be put into code change here. */
function MoreMenu({ item, onWaiting }: { item: Item; onWaiting: () => void }): React.JSX.Element {
  const act = useAct()
  const steer = useSteer()
  const sayWrong = useSayWrong()
  const doneNote = useSetAtom(doneNoteAtom)
  const show = useSetAtom(shownItemAtom)
  const code = WORKFLOWS['code-change']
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
        <DropdownMenuItem onSelect={onWaiting}>Waiting on someone…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void act(item, { verb: 'done' })}>Done</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => doneNote(item)}>Done with a note…</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => sayWrong(item)}>This is wrong…</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => show(item.id)}>Show details</DropdownMenuItem>
        {flowOf(item) === null && (
          <DropdownMenuItem
            onSelect={() =>
              void steer(item, { to: 'workflow', workflow: code.id, title: code.title })
            }
          >
            Treat as code work
          </DropdownMenuItem>
        )}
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
  /** Its project, and its case when it is in one; null with neither. */
  where: string | null
  expanded: boolean
  /** It came into a freed slot: it rises in, once. */
  arrived: boolean
  onExpand: () => void
  /** Open the task itself where it lives, without sending it. */
  onOpen: () => void
  /** Send it, with the person's word (maybe empty). */
  onSend: (word: string) => void
  /** Do its workflow step's action; the button waits until it is done. */
  onAct: () => Promise<void>
  /** Open where its workflow step happens, without sending it. */
  onPlace: () => void
  /** Open the dev preview its step offers; the button waits until it is
   *  open. */
  onPreview: () => Promise<void>
}): React.JSX.Element {
  const [word, setWord] = useState('')
  const [waiting, setWaiting] = useState(false)
  const [adding, setAdding] = useState(false)
  const [acting, setActing] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const flow = flowOf(item)
  const main = mainActionOf(item)
  const hint = wordHintOf(item)
  const quiet = quietActionsOf(item)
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
  const press = () => (main.kind === 'act' ? doAct() : onSend(word))
  const quietPress: Record<QuietAction['kind'], () => void> = {
    act: doAct,
    preview: doPreview,
    place: onPlace,
  }
  const quietBusy: Record<QuietAction['kind'], boolean> = {
    act: acting,
    preview: previewing,
    place: false,
  }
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
          {/* One column beside the action: the stock header's grid would
              otherwise set the fourth line next to the third. */}
          <div className="flex min-w-0 flex-col gap-1">
            {where !== null && (
              <p className="min-w-0 truncate text-xs text-muted-foreground">{where}</p>
            )}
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
            {flow !== null && (
              <StepLine item={item} flow={flow} onAddStep={() => setAdding(true)} />
            )}
            <CardDescription>
              <span className="line-clamp-3">{cardLineOf(item)}</span>
            </CardDescription>
          </div>
          <CardAction>
            <div className="flex items-center gap-1">
              <MoreMenu item={item} onWaiting={() => setWaiting(true)} />
              <Button
                size="sm"
                aria-label={`${main.label}: ${item.title}`}
                disabled={main.kind === 'act' && acting}
                onClick={press}
              >
                {main.label}
              </Button>
            </div>
          </CardAction>
        </CardHeader>
        {(flow?.guessed === true || quiet.length > 0 || (expanded && hint !== null)) && (
          <CardContent>
            <div className="flex flex-col gap-3">
              {flow?.guessed === true && <GuessLine item={item} />}
              {quiet.length > 0 && (
                <div className="flex flex-wrap items-center gap-3">
                  {quiet.map((q) => (
                    <Button
                      key={q.kind}
                      variant="section"
                      size="inline"
                      disabled={quietBusy[q.kind]}
                      onClick={quietPress[q.kind]}
                    >
                      {q.label}
                    </Button>
                  ))}
                </div>
              )}
              {expanded && hint !== null && (
                <InputGroup>
                  <InputGroupInput
                    aria-label={`A word for ${item.title}`}
                    placeholder={hint}
                    value={word}
                    onChange={(e) => setWord(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                      e.preventDefault()
                      press()
                    }}
                  />
                </InputGroup>
              )}
            </div>
          </CardContent>
        )}
      </Card>
      <NeedsInfoDialog item={waiting ? item : null} onClose={() => setWaiting(false)} />
      <AddStepDialog item={adding ? item : null} onClose={() => setAdding(false)} />
    </div>
  )
}
