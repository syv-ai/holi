/**
 * New task, from the toolbar or a column's +: a title, a description written
 * as a note is (`NoteField`: its markdown is the task file's body), and the
 * task's fields as a row of chips (`TaskFields`). Written in one create, one
 * file, in the chosen project's folder (the vault root without one). Private
 * unless Sharing says otherwise, as every new task is (docs/features/tasks.md).
 */
import { useEffect, useRef, useState } from 'react'
import type { StatusDef, Task } from '@holi/shared'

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
import { NoteField } from '@/features/documents/note-field'
import { TaskFields, type TaskFieldValues } from './task-fields'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

export type NewTaskInput = {
  title: string
  status: string
  folder: string
  description?: string
  shared: boolean
  extra: Partial<Pick<Task, 'priority' | 'start' | 'due' | 'estimate' | 'tags' | 'assignees'>>
}

function emptyDraft(status: string, folder: string): TaskFieldValues {
  return { status, assignees: [], tags: [], folder, shared: false }
}

export function NewTaskDialog({
  open,
  visible = true,
  focused = visible,
  onOpenChange,
  statuses,
  defaultStatus,
  defaultFolder = '',
  today,
  onCreate,
}: {
  open: boolean
  visible?: boolean
  focused?: boolean
  onOpenChange: (open: boolean) => void
  statuses: readonly StatusDef[]
  defaultStatus: string
  defaultFolder?: string
  today: string
  onCreate: (input: NewTaskInput) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const vim = useVimField('new-task-title', title)
  const [description, setDescription] = useState('')
  // A cleared draft starts a new description editor, which holds its own text.
  const [draft, setDraft] = useState(0)
  const [fields, setFields] = useState(() => emptyDraft(defaultStatus, defaultFolder))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const presentationFocused = useRef(focused)
  const wasPresented = useRef(false)
  const presented = open && visible
  if (presented && !wasPresented.current) {
    presentationFocused.current = focused
    wasPresented.current = true
  } else if (!presented) {
    wasPresented.current = false
  }
  const dialogFocused = presentationFocused.current
  const wasOpen = useRef(false)
  const edited = useRef(false)
  useEffect(() => {
    if (open && !wasOpen.current) {
      setTitle('')
      setDescription('')
      setDraft((current) => current + 1)
      setFields(emptyDraft(defaultStatus, defaultFolder))
      setError(null)
      edited.current = false
    } else if (open && !edited.current) {
      setFields(emptyDraft(defaultStatus, defaultFolder))
    }
    wasOpen.current = open
  }, [open, defaultStatus, defaultFolder])

  const reset = () => {
    setTitle('')
    setDescription('')
    setDraft((current) => current + 1)
    setFields(emptyDraft(defaultStatus, defaultFolder))
    setError(null)
  }

  const submit = async () => {
    if (busy || title.trim() === '') return
    setBusy(true)
    setError(null)
    const { status, folder, assignees, tags, priority, due, start, estimate, shared } = fields
    try {
      await onCreate({
        title: title.trim(),
        status,
        folder,
        shared,
        ...(description.trim() !== ''
          ? { description: `# ${title.trim()}\n\n${description.trim()}` }
          : {}),
        extra: {
          ...(priority !== undefined ? { priority } : {}),
          ...(start !== undefined ? { start } : {}),
          ...(due !== undefined ? { due } : {}),
          ...(estimate !== undefined ? { estimate } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(assignees.length > 0 ? { assignees } : {}),
        },
      })
      reset()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      modal={dialogFocused}
      open={presented}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => !dialogFocused && event.preventDefault()}
        onCloseAutoFocus={(event) => (!visible || !dialogFocused) && event.preventDefault()}
        onFocusOutside={(event) => !dialogFocused && event.preventDefault()}
        onInteractOutside={(event) => !dialogFocused && event.preventDefault()}
      >
        <div
          className="flex flex-col gap-6"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            // Enter in a one-line field creates, as the form it replaced did.
            if (
              event.key === 'Enter' &&
              event.target instanceof HTMLInputElement &&
              !busy &&
              title.trim() !== ''
            ) {
              event.preventDefault()
              void submit()
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>New task</DialogTitle>
            <DialogDescription>Saved as a task file in the vault.</DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <VimFieldMode mode={vim.vimFieldMode} />
            <Field>
              <FieldLabel htmlFor="new-task-title" className="sr-only">
                Title
              </FieldLabel>
              <Input
                id="new-task-title"
                autoFocus={dialogFocused}
                value={title}
                {...vim.vimFieldProps}
                onChange={(event) => {
                  edited.current = true
                  setTitle(event.target.value)
                }}
                placeholder="Task title"
              />
            </Field>
            <Field>
              <NoteField
                key={draft}
                label="Description"
                defaultValue={description}
                placeholder="Add a description, @ to mention someone"
                onChange={(markdown) => {
                  edited.current = true
                  setDescription(markdown)
                }}
                onSubmit={() => void submit()}
              />
            </Field>
            <TaskFields
              values={fields}
              statuses={statuses}
              today={today}
              onChange={(change) => {
                edited.current = true
                setFields((current) => ({
                  ...current,
                  [change.field]: change.value,
                }))
              }}
            />
            {error !== null ? <FieldError>{error}</FieldError> : null}
          </FieldGroup>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                reset()
                onOpenChange(false)
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy || title.trim() === ''}
              onClick={() => void submit()}
            >
              Create task
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}
