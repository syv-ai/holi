/**
 * Sending work on an item to an agent (docs/features/radar.md, Work on it):
 * a Holi agent session, a Dash task, or a new chat in the Claude app, picked
 * by its mark at the top and remembered for next time. An agent here or a
 * Dash task starts only once the person has said what it should know, since
 * an item is rarely precise enough on its own; the Claude app only gets the
 * prompt written in, theirs to change and send, so there it is optional. By
 * default that is a small popover at the button, the page left as it is: one
 * text field (Enter sends), and for Dash the project, the one the item
 * belongs in chosen already, or a Dash task that is there already, which is
 * told it and becomes the item's. Enlarging it opens the whole prompt to edit:
 * what they wrote goes first, Radar's brief follows, and both can change.
 *
 * An item whose conversation is already somewhere (its Dash task, or a
 * conversation's card in the Claude app) opens on that place, which offers
 * to open it rather than start another. Sending it elsewhere asks to close
 * the Dash task once the new start has gone through; a Claude app chat
 * Holi cannot close, and says so.
 */
import { useAtom, useSetAtom } from 'jotai'
import { Astroid, Bot, Maximize2, type LucideIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useAgentService } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { IconButton } from '@/composites/icon-button'
import { AgentMark } from '@/composites/marks'
import { briefOf } from '../shared/brief'
import type { Item } from '../shared/rank'
import { useOpenSource } from './open-item'
import { clarifyAtom, sendToAtom, type SendTo } from './state'
import {
  useCloseDash,
  useDashChoices,
  useSendToClaude,
  useStartAgent,
  useStartDash,
  type DashChoices,
} from './work-on'

type On = SendTo

/** Each place work can go, by its mark. */
const PLACES: readonly { on: On; label: string; mark: LucideIcon | 'claude' }[] = [
  { on: 'agent', label: 'A Holi agent', mark: Astroid },
  { on: 'dash', label: 'Dash', mark: Bot },
  { on: 'claude', label: 'The Claude app', mark: 'claude' },
]

/** Where the item's conversation already is: its Dash task, or for a
 *  conversation's card the conversation itself. Null when Radar knows of
 *  none. */
function goingIn(item: Item): On | null {
  if (item.dash !== undefined && item.dash.state !== 'finished') return 'dash'
  return item.source === 'chats' ? 'claude' : null
}

/** The choice that starts a Dash task of the item's own. */
const NEW_TASK = 'new'

/** The prompt as sent: the person's words, then the brief. */
function clarified(note: string, brief: string): string {
  const n = note.trim()
  const b = brief.trim()
  return n === '' ? b : b === '' ? n : `${n}\n\n${b}`
}

/** One start's text, project and sending, shared by the popover and the
 *  full editor. */
function useStart(
  item: Item,
  on: On,
  initial: { note: string; project: string; closeOld: boolean },
) {
  const startAgent = useStartAgent()
  const startDash = useStartDash()
  const sendToClaude = useSendToClaude()
  const closeDash = useCloseDash()
  const [closeOld, setCloseOld] = useState(initial.closeOld)
  const [choices, load] = useDashChoices(item)
  const [note, setNote] = useState(initial.note)
  const [brief, setBrief] = useState(() => briefOf(item))
  const [project, setProject] = useState(initial.project)
  // The Dash task it goes to; NEW_TASK starts one of its own.
  const [task, setTask] = useState(NEW_TASK)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (on !== 'dash' || choices.kind === 'ready') return
    void load().then((c) => {
      if (c.kind === 'ready' && c.suggested !== null) setProject((p) => p || c.suggested!)
    })
    // Asked once, when Dash is first chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])

  // The person's context is required where work starts at once; the Claude
  // app only gets it written in.
  const ready =
    (on === 'claude' || note.trim() !== '') &&
    (on !== 'dash' || task !== NEW_TASK || project !== '') &&
    !busy
  const start = async (done: () => void) => {
    if (!ready) return
    setBusy(true)
    const prompt = clarified(note, brief)
    const ok =
      on === 'agent'
        ? await (startAgent?.(item, prompt) ?? Promise.resolve(false))
        : on === 'dash'
          ? await startDash(item, task === NEW_TASK ? { project, prompt } : { task, prompt })
          : await sendToClaude(item, prompt)
    if (!ok) {
      setBusy(false)
      return
    }
    // The old conversation closes only once the new start went through.
    if (closeOld && on !== 'dash' && goingIn(item) === 'dash') await closeDash(item)
    done()
  }
  return {
    note,
    setNote,
    brief,
    setBrief,
    project,
    setProject,
    task,
    setTask,
    choices,
    ready,
    start,
    closeOld,
    setCloseOld,
  }
}

function ProjectSelect({
  id,
  choices,
  project,
  setProject,
}: {
  id: string
  choices: DashChoices
  project: string
  setProject: (p: string) => void
}): React.JSX.Element {
  return (
    <Select value={project} onValueChange={setProject}>
      <SelectTrigger id={id} aria-label="Dash project">
        <SelectValue
          placeholder={
            choices.kind === 'loading'
              ? 'Asking Dash for its projects…'
              : choices.kind === 'error'
                ? choices.message
                : 'Pick a Dash project'
          }
        />
      </SelectTrigger>
      <SelectContent>
        {choices.kind === 'ready' &&
          choices.projects.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
              {p.id === choices.suggested ? ' (suggested)' : ''}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  )
}

/** The Dash fields of a start: the task, and the project a new one is in. */
function DashFields({
  id,
  f,
}: {
  id: string
  f: Pick<ReturnType<typeof useStart>, 'choices' | 'task' | 'setTask' | 'project' | 'setProject'>
}): React.JSX.Element {
  return (
    <>
      {f.choices.kind === 'ready' && f.choices.tasks.length > 0 && (
        <Select value={f.task} onValueChange={f.setTask}>
          <SelectTrigger id={`${id}-task`} aria-label="Dash task">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NEW_TASK}>A new Dash task</SelectItem>
            {f.choices.tasks.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.project === undefined ? t.name : `${t.name} (${t.project})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {f.task === NEW_TASK && (
        <ProjectSelect
          id={`${id}-project`}
          choices={f.choices}
          project={f.project}
          setProject={f.setProject}
        />
      )}
    </>
  )
}

const START_LABEL: Record<On, string> = {
  agent: 'Start the agent',
  dash: 'Start in Dash',
  claude: 'Open in Claude',
}

const startLabel = (on: On, task: string): string =>
  on === 'dash' && task !== NEW_TASK ? 'Send to that task' : START_LABEL[on]

const TITLE: Record<On, string> = {
  agent: 'Start an agent on this',
  dash: 'Start a Dash task on this',
  claude: 'Send this to the Claude app',
}

/** Where the work goes, each place by its mark. */
function PlacePicker({
  on,
  setOn,
  places,
}: {
  on: On
  setOn: (on: On) => void
  places: readonly (typeof PLACES)[number][]
}): React.JSX.Element {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={on}
      onValueChange={(v) => v !== '' && setOn(v as On)}
      aria-label="Where to send it"
    >
      {places.map((p) => (
        <Tooltip key={p.on}>
          <TooltipTrigger asChild>
            <ToggleGroupItem value={p.on} aria-label={p.label}>
              {p.mark === 'claude' ? (
                <AgentMark agent="claude" brandClaude />
              ) : (
                <p.mark aria-hidden />
              )}
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent>{p.label}</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  )
}

/** Sending the item away from where its conversation is: asks to close its
 *  Dash task, or says a Claude app chat stays open. */
function LeaveOld({
  item,
  on,
  closeOld,
  setCloseOld,
}: {
  item: Item
  on: On
  closeOld: boolean
  setCloseOld: (close: boolean) => void
}): React.JSX.Element | null {
  const going = goingIn(item)
  if (going === null || going === on) return null
  if (going === 'claude') {
    return (
      <p className="text-sm text-muted-foreground">
        Its conversation stays open in the Claude app: Holi cannot close it there.
      </p>
    )
  }
  const id = `radar-close-dash-${item.id}`
  return (
    <Field orientation="horizontal">
      <Checkbox id={id} checked={closeOld} onCheckedChange={(c) => setCloseOld(c === true)} />
      <FieldLabel htmlFor={id}>Close its Dash task (archived in Dash)</FieldLabel>
    </Field>
  )
}

/** The conversation already on the item, where it is: opened, not started
 *  again. */
function OpenOld({ item, onClose }: { item: Item; onClose: () => void }): React.JSX.Element {
  const startDash = useStartDash()
  const conversation = useOpenSource()(item)
  const inDash = goingIn(item) === 'dash'
  return (
    <div className="flex items-center gap-2">
      <p className="text-sm text-muted-foreground">
        {inDash ? 'A Dash task is on this already.' : 'This conversation is in the Claude app.'}
      </p>
      <Button
        size="sm"
        className="ml-auto"
        onClick={() => {
          if (inDash) void startDash(item).then(onClose)
          else {
            conversation?.open()
            onClose()
          }
        }}
      >
        {inDash ? 'Open in Dash' : 'Open it'}
      </Button>
    </div>
  )
}

/** The popover's body: the conversation already on the item, or a new
 *  start. */
function QuickStart(props: { item: Item; on: On; onClose: () => void }): React.JSX.Element {
  return props.on === goingIn(props.item) ? <OpenOld {...props} /> : <QuickForm {...props} />
}

function QuickForm({
  item,
  on,
  onClose,
}: {
  item: Item
  on: On
  onClose: () => void
}): React.JSX.Element {
  const f = useStart(item, on, { note: '', project: '', closeOld: true })
  const enlarge = useSetAtom(clarifyAtom)
  return (
    <>
      <Textarea
        aria-label="What should it know?"
        placeholder={
          on === 'claude'
            ? 'What should it know? Optional.'
            : 'What should it know? Needed to start.'
        }
        autoFocus
        required={on !== 'claude'}
        value={f.note}
        onChange={(e) => f.setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void f.start(onClose)
          }
        }}
      />
      {on === 'dash' && <DashFields id={`radar-quick-${item.id}`} f={f} />}
      <LeaveOld item={item} on={on} closeOld={f.closeOld} setCloseOld={f.setCloseOld} />
      <div className="flex items-center gap-1">
        <IconButton
          label="Edit the whole prompt"
          onClick={() => {
            onClose()
            enlarge({ item, on, note: f.note, project: f.project, closeOld: f.closeOld })
          }}
        >
          <Maximize2 aria-hidden />
        </IconButton>
        <div className="ml-auto">
          <Button size="sm" disabled={!f.ready} onClick={() => void f.start(onClose)}>
            {startLabel(on, f.task)}
          </Button>
        </div>
      </div>
    </>
  )
}

/** The button that sends work on an item to an agent, opening the small
 *  popover where the item's conversation already is, else on the place
 *  work was sent last. */
export function SendPopover({
  item,
  children,
}: {
  item: Item
  children: React.ReactElement
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [kept, setKept] = useAtom(sendToAtom)
  // What the person picked while it is open; it opens on the default again.
  const [picked, setPicked] = useState<On | null>(null)
  const agentReady = useAgentService() !== null
  const places = PLACES.filter((p) => p.on !== 'agent' || agentReady)
  const fallback = places.some((p) => p.on === kept) ? kept : places[0]!.on
  const on = picked ?? goingIn(item) ?? fallback
  const setOn = (next: On) => {
    setPicked(next)
    setKept(next)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (!o) setPicked(null)
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" aria-label="Send to an agent">
        {open && (
          <>
            <PlacePicker on={on} setOn={setOn} places={places} />
            <QuickStart item={item} on={on} onClose={() => setOpen(false)} />
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

function FullStart({
  item,
  on,
  note,
  project,
  closeOld,
  onClose,
}: {
  item: Item
  on: On
  note: string
  project: string
  closeOld: boolean
  onClose: () => void
}): React.JSX.Element {
  const f = useStart(item, on, { note, project, closeOld })
  return (
    <>
      <DialogHeader>
        <DialogTitle>{TITLE[on]}</DialogTitle>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-clarify-note">
            What should it know?{on === 'claude' ? '' : ' (required)'}
          </FieldLabel>
          <Textarea
            id="radar-clarify-note"
            autoFocus
            required={on !== 'claude'}
            value={f.note}
            onChange={(e) => f.setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void f.start(onClose)
              }
            }}
          />
          <FieldDescription>
            It goes first, before Radar&apos;s brief. ⌘Enter starts.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-clarify-brief">Radar&apos;s brief</FieldLabel>
          <Textarea
            id="radar-clarify-brief"
            rows={8}
            value={f.brief}
            onChange={(e) => f.setBrief(e.target.value)}
          />
        </Field>
        {on === 'dash' && (
          <Field>
            <FieldLabel
              htmlFor={f.task === NEW_TASK ? 'radar-clarify-project' : 'radar-clarify-task'}
            >
              Where in Dash
            </FieldLabel>
            <DashFields id="radar-clarify" f={f} />
          </Field>
        )}
        <LeaveOld item={item} on={on} closeOld={f.closeOld} setCloseOld={f.setCloseOld} />
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!f.ready} onClick={() => void f.start(onClose)}>
          {startLabel(on, f.task)}
        </Button>
      </DialogFooter>
    </>
  )
}

/** The whole prompt to edit, opened by enlarging the popover. */
export function StartDialog(): React.JSX.Element {
  const [ask, setAsk] = useAtom(clarifyAtom)
  return (
    <Dialog open={ask !== null} onOpenChange={(open) => !open && setAsk(null)}>
      <DialogContent aria-describedby={undefined}>
        {ask !== null && (
          <FullStart
            key={`${ask.on}:${ask.item.id}`}
            item={ask.item}
            on={ask.on}
            note={ask.note}
            project={ask.project}
            closeOld={ask.closeOld}
            onClose={() => setAsk(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
