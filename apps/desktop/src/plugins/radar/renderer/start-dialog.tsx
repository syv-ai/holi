/**
 * Starting work on an item (docs/features/radar.md, Work on it): an agent
 * here or a Dash task starts only once the person has said what it should
 * know, since an item is rarely precise enough on its own. By default that
 * is a small popover at the button, the page left as it is: one text field
 * (Enter starts), and for Dash the project, the one the item belongs in
 * chosen already. Enlarging it opens the whole prompt to edit: what they
 * wrote goes first, Radar's brief follows, and both can change.
 */
import { useAtom, useSetAtom } from 'jotai'
import { Maximize2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { IconButton } from '@/composites/icon-button'
import { briefOf } from '../shared/brief'
import type { Item } from '../shared/rank'
import { clarifyAtom } from './state'
import { useDashChoices, useStartAgent, useStartDash, type DashChoices } from './work-on'

type On = 'agent' | 'dash'

/** The prompt as sent: the person's words, then the brief. */
function clarified(note: string, brief: string): string {
  const n = note.trim()
  const b = brief.trim()
  return n === '' ? b : b === '' ? n : `${n}\n\n${b}`
}

/** One start's text, project and sending, shared by the popover and the
 *  full editor. */
function useStart(item: Item, on: On, initial: { note: string; project: string }) {
  const startAgent = useStartAgent()
  const startDash = useStartDash()
  const [choices, load] = useDashChoices(item)
  const [note, setNote] = useState(initial.note)
  const [brief, setBrief] = useState(() => briefOf(item))
  const [project, setProject] = useState(initial.project)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (on !== 'dash') return
    void load().then((c) => {
      if (c.kind === 'ready' && c.suggested !== null) setProject((p) => p || c.suggested!)
    })
    // Asked once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The person's context is required: every task starts with it.
  const ready = note.trim() !== '' && (on === 'agent' || project !== '') && !busy
  const start = async (done: () => void) => {
    if (!ready) return
    setBusy(true)
    const prompt = clarified(note, brief)
    const ok =
      on === 'agent'
        ? await (startAgent?.(item, prompt) ?? Promise.resolve(false))
        : await startDash(item, project, prompt)
    if (ok) done()
    else setBusy(false)
  }
  return { note, setNote, brief, setBrief, project, setProject, choices, ready, start }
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

const START_LABEL: Record<On, string> = { agent: 'Start the agent', dash: 'Start in Dash' }

function QuickStart({
  item,
  on,
  onClose,
}: {
  item: Item
  on: On
  onClose: () => void
}): React.JSX.Element {
  const f = useStart(item, on, { note: '', project: '' })
  const enlarge = useSetAtom(clarifyAtom)
  return (
    <>
      <Textarea
        aria-label="What should it know?"
        placeholder="What should it know? Needed to start."
        autoFocus
        required
        value={f.note}
        onChange={(e) => f.setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void f.start(onClose)
          }
        }}
      />
      {on === 'dash' && (
        <ProjectSelect
          id={`radar-quick-project-${item.id}`}
          choices={f.choices}
          project={f.project}
          setProject={f.setProject}
        />
      )}
      <div className="flex items-center gap-1">
        <IconButton
          label="Edit the whole prompt"
          onClick={() => {
            onClose()
            enlarge({ item, on, note: f.note, project: f.project })
          }}
        >
          <Maximize2 aria-hidden />
        </IconButton>
        <div className="ml-auto">
          <Button size="sm" disabled={!f.ready} onClick={() => void f.start(onClose)}>
            {START_LABEL[on]}
          </Button>
        </div>
      </div>
    </>
  )
}

/** The button that starts work on an item, opening the small popover. */
export function StartPopover({
  item,
  on,
  children,
}: {
  item: Item
  on: On
  children: React.ReactElement
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={on === 'agent' ? 'Start an agent' : 'Start a Dash task'}
      >
        {open && <QuickStart item={item} on={on} onClose={() => setOpen(false)} />}
      </PopoverContent>
    </Popover>
  )
}

function FullStart({
  item,
  on,
  note,
  project,
  onClose,
}: {
  item: Item
  on: On
  note: string
  project: string
  onClose: () => void
}): React.JSX.Element {
  const f = useStart(item, on, { note, project })
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {on === 'agent' ? 'Start an agent on this' : 'Start a Dash task on this'}
        </DialogTitle>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-clarify-note">What should it know? (required)</FieldLabel>
          <Textarea
            id="radar-clarify-note"
            autoFocus
            required
            aria-required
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
            <FieldLabel htmlFor="radar-clarify-project">Dash project</FieldLabel>
            <ProjectSelect
              id="radar-clarify-project"
              choices={f.choices}
              project={f.project}
              setProject={f.setProject}
            />
          </Field>
        )}
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!f.ready} onClick={() => void f.start(onClose)}>
          {START_LABEL[on]}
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
            onClose={() => setAsk(null)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
