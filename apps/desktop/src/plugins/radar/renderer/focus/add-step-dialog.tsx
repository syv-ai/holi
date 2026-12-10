/**
 * Add a step, from the step menu (docs/features/radar.md, Focus and
 * Workflows): a step of the person's own ("Estimate") put into one task's
 * path, before the step it is at, which it becomes (`radar.step` with
 * `add`). Only the person marks it done. Their own change, said with Undo.
 */
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { Item } from '../../shared/rank'
import { useSteer } from './use-flow'

function AddStepForm({ item, onClose }: { item: Item; onClose: () => void }): React.JSX.Element {
  const steer = useSteer()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const name = title.trim()
  const before = item.flow?.title

  const submit = async () => {
    if (name === '' || busy) return
    setBusy(true)
    // A refusal is said in a toast; the dialog stays for another try.
    if (await steer(item, { to: 'add', title: name })) onClose()
    else setBusy(false)
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a step</DialogTitle>
        <DialogDescription className="line-clamp-2">
          {before === undefined ? item.title : `Before ${before}, in ${item.title}`}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-add-step">What has to happen first?</FieldLabel>
          <Input
            id="radar-add-step"
            autoFocus
            maxLength={80}
            placeholder="Estimate, Ask the client, …"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== 'Enter') return
              e.preventDefault()
              void submit()
            }}
          />
        </Field>
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || name === ''} onClick={() => void submit()}>
          Add the step
        </Button>
      </DialogFooter>
    </>
  )
}

export function AddStepDialog({
  item,
  onClose,
}: {
  /** The task to add a step to; null while the dialog is closed. */
  item: Item | null
  onClose: () => void
}): React.JSX.Element {
  return (
    <Dialog open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {item !== null && <AddStepForm key={item.id} item={item} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
