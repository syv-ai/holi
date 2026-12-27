import { showsNothing } from '@holi/shared'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { useEffect, useState } from 'react'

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
import { activeRemoteAtom, activeRemoteRevisionValueAtom } from '@/state/vaults'
import {
  newAppDraftAtom,
  newAppRequestAtom,
  newAppSurvivorsAtom,
  type NewAppRequest,
} from './new-app-request'
import { useSurvivingSessionToast } from './use-surviving-session-toast'

export function NewAppDialog(): React.JSX.Element {
  const [request, setRequest] = useAtom(newAppRequestAtom)
  const [drafts, setDraft] = useAtom(newAppDraftAtom)
  const setSurvivor = useSetAtom(newAppSurvivorsAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const newPrompt = useAtomValue(surfacesAtom).get('app')?.newPrompt
  const agent = useAgentService()
  const [shown, setShown] = useState<NewAppRequest | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  const store = useStore()
  useSurvivingSessionToast()
  const asking = request !== null && request.remote === remote ? request : null
  const stale = request !== null && request.remote !== remote
  const text = sent ?? (shown === null ? '' : (drafts[shown.remote] ?? ''))
  const vim = useVimField('new-app', text)
  const ask = text.trim()
  const over = newPrompt === undefined ? 0 : ask.length - newPrompt.maxLength
  const startable = !busy && !showsNothing(ask) && over <= 0

  if (asking !== null && asking !== shown) {
    setShown(asking)
    setSent(null)
    setError(null)
    setBusy(false)
  }

  useEffect(() => {
    if (stale) setRequest(null)
  }, [stale, setRequest])

  async function start(asked: NewAppRequest, revision: number): Promise<string | null> {
    if (newPrompt === undefined || agent === null) {
      return 'No agent can build an app in this vault right now.'
    }
    try {
      const made = await newPrompt.make(asked.remote, { parent: asked.parent, ask })
      if (!made.ok) return made.message
      if (
        store.get(activeRemoteAtom) !== asked.remote ||
        store.get(activeRemoteRevisionValueAtom) !== revision ||
        store.get(newAppRequestAtom) !== asked
      )
        return null
      const started = await agent.start({ name: ask, prompt: made.prompt })
      if (started.ok) return null
      if (started.cleanupUnconfirmed) {
        setSurvivor({
          remote: asked.remote,
          survivor: {
            id: crypto.randomUUID(),
            message: started.message,
            sessionId: started.sessionId,
          },
        })
      }
      return `Couldn't start the session. ${started.message}`
    } catch (err) {
      return `Couldn't start the session. ${err instanceof Error ? err.message : String(err)}`
    }
  }

  async function submit() {
    if (
      asking === null ||
      !startable ||
      store.get(activeRemoteAtom) !== asking.remote ||
      store.get(newAppRequestAtom) !== asking
    )
      return
    const revision = store.get(activeRemoteRevisionValueAtom)
    setBusy(true)
    setError(null)
    const failure = await start(asking, revision)
    const current =
      store.get(activeRemoteAtom) === asking.remote &&
      store.get(activeRemoteRevisionValueAtom) === revision &&
      store.get(newAppRequestAtom) === asking
    if (!current) {
      if (store.get(newAppRequestAtom) === asking) setBusy(false)
      return
    }
    setBusy(false)
    if (failure !== null) {
      setError(failure)
      return
    }
    setSent(text)
    setRequest(null)
    setDraft({ remote: asking.remote, text: '' })
  }

  const status =
    over > 0
      ? `That is ${over} ${over === 1 ? 'character' : 'characters'} too long. Shorten it; the rest can go to the agent in its session.`
      : error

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
          <Field data-invalid={error !== null || undefined}>
            <FieldLabel htmlFor="new-app-ask">What should the app do?</FieldLabel>
            <Textarea
              id="new-app-ask"
              autoFocus
              readOnly={busy || sent !== null}
              aria-invalid={error !== null || undefined}
              aria-describedby={error !== null ? 'new-app-error' : undefined}
              value={text}
              placeholder="A dashboard of this month's spending, by category"
              {...vim.vimFieldProps}
              onChange={(event) => {
                if (shown !== null) setDraft({ remote: shown.remote, text: event.target.value })
              }}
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
            status !== null && (
              <Alert
                id={error !== null && over <= 0 ? 'new-app-error' : undefined}
                variant="destructive"
              >
                <AlertDescription>{status}</AlertDescription>
              </Alert>
            )
          }
        >
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setRequest(null)}>
            Cancel
          </Button>
          <Button type="button" disabled={!startable} onClick={() => void submit()}>
            {busy ? 'Starting…' : 'Start session'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
