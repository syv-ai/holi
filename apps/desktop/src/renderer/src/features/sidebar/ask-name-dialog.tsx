import { useState } from 'react'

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
import { Input } from '@/components/ui/input'
import type { ClaimCreate } from '@/plugin-api/types'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

export function AskNameDialog({
  asking,
  onClose,
  onMake,
}: {
  asking: { create: ClaimCreate; parent: string } | null
  onClose: () => void
  onMake: (name: string) => Promise<boolean>
}) {
  const [name, setName] = useState('')
  const vim = useVimField('ask-name', name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState(asking)
  if (asking !== null && asking !== shown) {
    setShown(asking)
    setName('')
    setError(null)
  }
  const label = shown?.create.label ?? ''
  const submit = () => {
    if (name.trim() === '' || busy) return
    setBusy(true)
    setError(null)
    onMake(name.trim())
      .then(
        (made) => {
          if (made) onClose()
          else setError('Could not create this item.')
        },
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setBusy(false))
  }
  return (
    <Dialog open={asking !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>
            {shown?.parent ? `In ${shown.parent}.` : 'At the vault’s top.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Field data-invalid={error !== null || undefined}>
            <FieldLabel htmlFor="ask-name" className="sr-only">
              {label}
            </FieldLabel>
            <Input
              id="ask-name"
              autoFocus
              value={name}
              placeholder={shown?.create.placeholder}
              readOnly={busy}
              aria-describedby={error === null ? undefined : 'ask-name-error'}
              spellCheck={false}
              aria-invalid={error !== null || undefined}
              {...vim.vimFieldProps}
              onChange={(event) => {
                setName(event.target.value)
                setError(null)
              }}
              onKeyDown={(event) => {
                vim.vimFieldProps.onKeyDown?.(event)
                if (
                  event.defaultPrevented ||
                  event.key !== 'Enter' ||
                  event.nativeEvent.isComposing
                )
                  return
                event.preventDefault()
                submit()
              }}
            />
            <VimFieldMode mode={vim.vimFieldMode} />
            {error !== null ? <FieldError id="ask-name-error">{error}</FieldError> : null}
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={busy || name.trim() === ''} onClick={submit}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
