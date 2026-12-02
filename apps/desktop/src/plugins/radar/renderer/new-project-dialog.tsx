/**
 * New project (docs/features/radar.md, Adding work): a name, and what marks
 * its work so Radar places it by itself: its GitHub repositories, the mail of
 * its customer or partner, words in its titles. Written into the projects
 * file, it is a column on the board at once.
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
import { Input } from '@/components/ui/input'
import { radarCap } from './radar-cap'
import { message, newProjectAtom, radarAtom } from './state'

/** A comma-separated field as its entries. */
const list = (text: string): string[] =>
  text
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '')

function NewProjectForm({ onClose }: { onClose: () => void }): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  const [name, setName] = useState('')
  const [repos, setRepos] = useState('')
  const [mail, setMail] = useState('')
  const [keywords, setKeywords] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    if (remote === null || name.trim() === '' || busy) return
    setBusy(true)
    setError(null)
    try {
      setRadar(
        await radarCap.addProject(remote, {
          name: name.trim(),
          repos: list(repos),
          mail: list(mail),
          keywords: list(keywords),
        }),
      )
      onClose()
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  const enter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>New project</DialogTitle>
      </DialogHeader>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="radar-new-project">Name</FieldLabel>
          <Input
            id="radar-new-project"
            autoFocus
            placeholder="The customer, product or effort"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={enter}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-new-project-repos">GitHub repositories</FieldLabel>
          <Input
            id="radar-new-project-repos"
            placeholder="owner/name, owner/other"
            value={repos}
            onChange={(e) => setRepos(e.target.value)}
            onKeyDown={enter}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-new-project-mail">Mail</FieldLabel>
          <Input
            id="radar-new-project-mail"
            placeholder="example.com, anna@example.com"
            value={mail}
            onChange={(e) => setMail(e.target.value)}
            onKeyDown={enter}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="radar-new-project-words">Words</FieldLabel>
          <Input
            id="radar-new-project-words"
            placeholder="pilot, launch"
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            onKeyDown={enter}
          />
          <FieldDescription>
            Radar puts work in this project when it comes from these repositories or addresses, or
            its title holds one of these words. Only the name is needed; Radar/radar.yaml keeps the
            rest.
          </FieldDescription>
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
        <Button disabled={busy || name.trim() === ''} onClick={() => void submit()}>
          Add project
        </Button>
      </DialogFooter>
    </>
  )
}

export function NewProjectDialog(): React.JSX.Element {
  const [open, setOpen] = useAtom(newProjectAtom)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined}>
        {open && <NewProjectForm onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  )
}
