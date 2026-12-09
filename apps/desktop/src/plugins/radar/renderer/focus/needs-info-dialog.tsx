/**
 * Needs more information (docs/features/radar.md, Focus and Snooze): a task
 * the person cannot go on with until somebody tells them more is snoozed
 * until that person writes (`radar.snooze` with `untilPerson`), as their
 * own change, said with Undo.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { Item } from '../../shared/rank'
import { radarCap } from '../radar-cap'
import { message, radarAtom } from '../state'
import { useUndoToast } from '../undo-toast'
import { useScope } from '../use-scope'

function NeedsInfoForm({ item, onClose }: { item: Item; onClose: () => void }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const undoToast = useUndoToast()
  const { placeOf } = useScope()
  const [who, setWho] = useState(item.who ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = who.trim()

  const submit = async () => {
    if (remote === null || name === '' || busy) return
    setBusy(true)
    setError(null)
    try {
      setRadar(
        await radarCap.snooze(remote, {
          id: item.id,
          untilPerson: name,
          by: 'you',
          scope: placeOf(item.id),
        }),
      )
      onClose()
      void undoToast(`Waits until ${name} writes`, item.id, item.title)
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Needs more information</DialogTitle>
        <DialogDescription className="line-clamp-2">{item.title}</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-needs-who">Who has to tell you more?</FieldLabel>
          <Input
            id="radar-needs-who"
            autoFocus
            maxLength={80}
            placeholder="A name, as they write"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.key !== 'Enter') return
              e.preventDefault()
              void submit()
            }}
          />
        </Field>
        {error !== null && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || name === ''} onClick={() => void submit()}>
          Snooze until they write
        </Button>
      </DialogFooter>
    </>
  )
}

export function NeedsInfoDialog({
  item,
  onClose,
}: {
  /** The task asked about; null while the dialog is closed. */
  item: Item | null
  onClose: () => void
}): React.JSX.Element {
  return (
    <Dialog open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        {item !== null && <NeedsInfoForm key={item.id} item={item} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}
