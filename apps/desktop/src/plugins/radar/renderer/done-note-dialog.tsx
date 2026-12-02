/**
 * Close with a note (docs/features/radar.md, Finished work): closes an item
 * as Done does, and keeps what the person says about it, why in one of a
 * few words and in their own: where the real task is, what they did
 * instead. Main writes it into the record of finished work and hands the
 * newest to the tidy-up, so Radar learns what counts as their work.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { toast } from 'sonner'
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
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CLOSE_NOTE_LIMIT, CLOSE_WHY_LABEL, CLOSE_WHYS, type CloseWhy } from '../shared/done-log'
import type { Item } from '../shared/rank'
import { radarCap } from './radar-cap'
import { doneNoteAtom, message, radarAtom } from './state'

function DoneNoteForm({ item, onClose }: { item: Item; onClose: () => void }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const [why, setWhy] = useState<CloseWhy | ''>('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const said = why !== '' || note.trim() !== ''

  const submit = async () => {
    if (remote === null || !said || busy) return
    setBusy(true)
    setError(null)
    try {
      setRadar(
        await radarCap.done(remote, {
          id: item.id,
          ...(why === '' ? {} : { why }),
          ...(note.trim() === '' ? {} : { note: note.trim() }),
        }),
      )
      toast('Done', { description: item.title })
      onClose()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Close with a note</DialogTitle>
        <DialogDescription className="line-clamp-2">{item.title}</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel id="radar-done-why">Why</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-labelledby="radar-done-why"
            className="flex-wrap"
            value={why}
            onValueChange={(v) => setWhy(v as CloseWhy | '')}
          >
            {CLOSE_WHYS.map((w) => (
              <ToggleGroupItem key={w} value={w}>
                {CLOSE_WHY_LABEL[w]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-done-note">What should Radar know?</FieldLabel>
          <Textarea
            id="radar-done-note"
            autoFocus
            rows={4}
            maxLength={CLOSE_NOTE_LIMIT}
            placeholder="Where the real task is, or what to do instead"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void submit()
              }
            }}
          />
        </Field>
        {error !== null && <FieldError>{error}</FieldError>}
      </FieldGroup>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || !said} onClick={() => void submit()}>
          Done
        </Button>
      </DialogFooter>
    </>
  )
}

export function DoneNoteDialog(): React.JSX.Element {
  const [item, setItem] = useAtom(doneNoteAtom)
  return (
    <Dialog open={item !== null} onOpenChange={(open) => !open && setItem(null)}>
      <DialogContent>
        {item !== null && <DoneNoteForm key={item.id} item={item} onClose={() => setItem(null)} />}
      </DialogContent>
    </Dialog>
  )
}
