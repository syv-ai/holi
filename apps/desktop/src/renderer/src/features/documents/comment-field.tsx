/**
 * Where a comment or a reply is written: a text box that completes `@login`
 * from the vault's members (a mention reaches them with their next pull,
 * docs/features/note-comments.md), sent with ⌘Enter or its button.
 */
import { useRef, useState } from 'react'
import { useEditorActivity } from '@/hooks/use-editor-activity'
import { useAtomValue } from 'jotai'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { memberLoginsAtom } from '@/state/members'
import { PersonAvatar } from '@/composites/person-avatar'
import { SuggestionField } from '@/composites/suggestion-field'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

/** The `@word` the caret is at the end of, or null. */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|[\s(])@([A-Za-z0-9-]*)$/.exec(text.slice(0, caret))
  if (!match) return null
  return { start: caret - match[2]!.length - 1, query: match[2]!.toLowerCase() }
}

const MAX_SUGGESTIONS = 5

/** Tab takes a mention as Enter does, and keeps the writing in the box. */
const PICK_KEYS = ['Enter', 'Tab']

export function CommentField({
  label,
  placeholder,
  submitLabel,
  autoFocus = false,
  onSubmit,
  onCancel,
}: {
  label: string
  placeholder: string
  submitLabel: string
  autoFocus?: boolean
  /** Rejects to keep the text, so nothing typed is lost. */
  onSubmit: (body: string) => Promise<void>
  onCancel?: () => void
}) {
  const activity = useEditorActivity()
  const members = useAtomValue(memberLoginsAtom)
  const [text, setText] = useState('')
  const vim = useVimField('comment-field', text)
  const [caret, setCaret] = useState(0)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)

  const mention = mentionAt(text, caret)
  const suggestions =
    mention === null || !activity.focused
      ? []
      : members
          .filter((login) => login.toLowerCase().startsWith(mention.query))
          .slice(0, MAX_SUGGESTIONS)

  const complete = (login: string) => {
    if (mention === null) return
    const next = `${text.slice(0, mention.start)}@${login} ${text.slice(caret)}`
    const at = mention.start + login.length + 2
    setText(next)
    setCaret(at)
    const current = activity.capture()
    requestAnimationFrame(() => {
      if (!current()) return
      box.current?.focus()
      box.current?.setSelectionRange(at, at)
    })
  }

  const submit = async () => {
    const body = text.trim()
    if (body === '' || busy) return
    setBusy(true)
    try {
      await onSubmit(body)
      setText('')
      setCaret(0)
    } catch {
      // The caller says what went wrong; the text stays to send again.
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <SuggestionField
        label="Mention"
        suggestions={suggestions}
        getKey={(login) => login}
        renderSuggestion={(login) => (
          <>
            <PersonAvatar login={login} />
            {login}
          </>
        )}
        onPick={complete}
        highlight="first"
        pickKeys={PICK_KEYS}
      >
        <Textarea
          ref={box}
          aria-label={label}
          placeholder={placeholder}
          autoFocus={autoFocus && activity.focused}
          value={text}
          disabled={busy}
          {...vim.vimFieldProps}
          onChange={(event) => {
            setText(event.target.value)
            setCaret(event.target.selectionStart)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            vim.vimFieldProps.onKeyDown?.(event)
            // A key the mention list took, Escape closing it included, arrives prevented.
            if (event.defaultPrevented || event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void submit()
            } else if (event.key === 'Escape' && onCancel) {
              event.preventDefault()
              onCancel()
            }
          }}
        />
      </SuggestionField>
      <VimFieldMode mode={vim.vimFieldMode} />
      <div className="flex items-center justify-end gap-2">
        {onCancel ? (
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={busy || text.trim() === ''}
          onClick={() => void submit()}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}
