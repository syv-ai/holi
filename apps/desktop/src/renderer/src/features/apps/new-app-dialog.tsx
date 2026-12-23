import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'

import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { VimFieldMode } from '@/composites/vim-field-mode'
import { useVimField } from '@/hooks/use-vim-field'
import { useAgentService } from '@/state/agent-service'
import { surfacesAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { newAppRequestAtom, type NewAppRequest } from './new-app-request'

export function NewAppDialog(): React.JSX.Element {
  const [request, setRequest] = useAtom(newAppRequestAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const newPrompt = useAtomValue(surfacesAtom).get('app')?.newPrompt
  const agent = useAgentService()
  const [shown, setShown] = useState<NewAppRequest | null>(null)
  const [text, setText] = useState('')
  const vim = useVimField('new-app', text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef<NewAppRequest | null>(null)
  const asking = request !== null && request.remote === remote ? request : null
  const stale = request !== null && request.remote !== remote
  const ask = text.trim()

  if (asking !== null && asking !== shown) {
    setShown(asking)
    setText('')
    setError(null)
    setBusy(false)
  }

  useEffect(() => {
    live.current = asking
  }, [asking])

  useEffect(() => {
    if (stale) setRequest(null)
  }, [stale, setRequest])

  async function start(asked: NewAppRequest): Promise<string | null> {
    if (newPrompt === undefined || agent === null) {
      return 'No agent can build an app in this vault right now.'
    }
    try {
      const made = await newPrompt.make(asked.remote, { parent: asked.parent, ask })
      if (!made.ok) return made.message
      if (live.current !== asked) return null
      const started = await agent.start({ name: ask, prompt: made.prompt })
      return started.ok ? null : `Couldn't start the session. ${started.message}`
    } catch (err) {
      return `Couldn't start the session. ${err instanceof Error ? err.message : String(err)}`
    }
  }

  async function submit() {
    if (asking === null || ask === '' || busy) return
    setBusy(true)
    setError(null)
    const failure = await start(asking)
    if (live.current !== asking) return
    setBusy(false)
    if (failure === null) setRequest(null)
    else setError(failure)
  }

  return (
    <Dialog
      open={asking !== null}
      onOpenChange={(open) => {
        if (!open && !busy) setRequest(null)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New app</DialogTitle>
          <DialogDescription>
            {shown?.parent
              ? `The agent builds it in ${shown.parent}, in a new session.`
              : 'The agent builds it in a new session.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field>
            <FieldLabel htmlFor="new-app-ask">What should the app do?</FieldLabel>
            <Textarea
              id="new-app-ask"
              autoFocus
              value={text}
              maxLength={newPrompt?.maxLength}
              placeholder="A dashboard of this month's spending, by category"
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
          </Field>
        </DialogBody>
        <DialogFooter
          status={
            error !== null && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )
          }
        >
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setRequest(null)}>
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
