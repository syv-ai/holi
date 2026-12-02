/**
 * New task (docs/features/radar.md, Adding work): the person says in a few
 * words what needs doing and in which project; an agent writes it up as a
 * task with the context it finds, while a card in the project's column says
 * it is being written. Enter adds; Shift+Enter starts a new line.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { radarCap } from './radar-cap'
import { message, newTaskAtom, radarAtom } from './state'

/** Select's value for no project: Radix keeps the empty string for "none chosen". */
const NONE = '__none__'

function NewTaskForm({
  project,
  projects,
  onClose,
}: {
  project: string | undefined
  projects: readonly string[]
  onClose: () => void
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const [note, setNote] = useState('')
  const [chosen, setChosen] = useState(project ?? NONE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (remote === null || note.trim() === '' || busy) return
    setBusy(true)
    setError(null)
    try {
      setRadar(
        await radarCap.write(remote, {
          note: note.trim(),
          ...(chosen === NONE ? {} : { project: chosen }),
        }),
      )
      onClose()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>New task</DialogTitle>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-new-task">What needs doing?</FieldLabel>
          <Textarea
            id="radar-new-task"
            autoFocus
            placeholder="Send Adam the revised offer before Friday"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <FieldDescription>
            An agent writes it up, with what it finds in your mail and notes. Start with ! if it is
            urgent.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-new-task-project">Project</FieldLabel>
          <Select value={chosen} onValueChange={setChosen}>
            <SelectTrigger id="radar-new-task-project">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>No project</SelectItem>
              {projects.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {error !== null && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || note.trim() === ''} onClick={() => void submit()}>
          Add task
        </Button>
      </DialogFooter>
    </>
  )
}

export function NewTaskDialog({ projects }: { projects: readonly string[] }): React.JSX.Element {
  const [ask, setAsk] = useAtom(newTaskAtom)
  return (
    <Dialog open={ask !== null} onOpenChange={(open) => !open && setAsk(null)}>
      <DialogContent aria-describedby={undefined}>
        {ask !== null && (
          <NewTaskForm project={ask.project} projects={projects} onClose={() => setAsk(null)} />
        )}
      </DialogContent>
    </Dialog>
  )
}
