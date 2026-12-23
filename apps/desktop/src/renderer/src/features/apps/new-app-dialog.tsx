import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { VimFieldMode } from '@/composites/vim-field-mode'
import { useVimField } from '@/hooks/use-vim-field'
import { useAgentService } from '@/state/agent-service'
import { surfacesAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { newAppRequestAtom } from './use-new-app'

export function NewAppDialog(): React.JSX.Element {
  const [request, setRequest] = useAtom(newAppRequestAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const newPrompt = useAtomValue(surfacesAtom).get('app')?.newPrompt
  const agent = useAgentService()
  const [text, setText] = useState('')
  const vim = useVimField('new-app', text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asking = request !== null && request.remote === remote ? request : null
  const ask = text.trim()
  const stale = request !== null && request.remote !== remote

  useEffect(() => {
    if (!stale) return
    setText('')
    setError(null)
    setRequest(null)
  }, [stale, setRequest])

  function close() {
    if (busy) return
    setText('')
    setError(null)
    setRequest(null)
  }

  async function submit() {
    if (asking === null || ask === '' || busy) return
    if (newPrompt === undefined || agent === null) {
      setError('No agent can build an app in this vault right now.')
      return
    }
    setBusy(true)
    setError(null)
    let failure: string | null = null
    try {
      const result = await agent.start({
        name: ask,
        prompt: newPrompt({ parent: asking.parent, ask }),
      })
      if (!result.ok) failure = result.message
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err)
    }
    setBusy(false)
    if (failure !== null) {
      setError(`Couldn't start the session. ${failure}`)
      return
    }
    setText('')
    setRequest(null)
  }

  return (
    <Dialog open={asking !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New app</DialogTitle>
          <DialogDescription>
            {asking?.parent
              ? `The agent builds it in ${asking.parent}, in a new session.`
              : 'The agent builds it in a new session.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field data-invalid={error !== null || undefined}>
            <FieldLabel htmlFor="new-app-ask">What should the app do?</FieldLabel>
            <Textarea
              id="new-app-ask"
              autoFocus
              value={text}
              placeholder="A dashboard of this month's spending, by category"
              aria-invalid={error !== null || undefined}
              {...vim.vimFieldProps}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                vim.vimFieldProps.onKeyDown?.(event)
                if (
                  event.defaultPrevented ||
                  event.key !== 'Enter' ||
                  event.shiftKey ||
                  event.nativeEvent.isComposing
                )
                  return
                event.preventDefault()
                void submit()
              }}
            />
            <VimFieldMode mode={vim.vimFieldMode} />
            {error !== null ? <FieldError>{error}</FieldError> : null}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="button" disabled={busy || ask === ''} onClick={() => void submit()}>
            {busy ? 'Starting…' : 'Start session'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
