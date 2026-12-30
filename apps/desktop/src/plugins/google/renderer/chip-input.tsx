import * as React from 'react'
import { X } from 'lucide-react'
import { cn, useVimField, VimFieldMode } from '@/plugin-api'
import { Button } from '@/components/ui/button'
import { InputGroupInput } from '@/components/ui/input-group'
import { SuggestionField } from '@/composites/suggestion-field'
import type { MailAddress as ChipAddress } from './mail-types'
import { recipientSuggestions } from './recipient-suggestions'
import type { ContactLookup } from './contact-lookup'

export interface ChipInputProps {
  value: ChipAddress[]
  onChange: (next: ChipAddress[]) => void
  suggestions?: ChipAddress[]
  lookup?: ContactLookup | null
  matchingMode?: 'substring' | 'fuzzy'
  placeholder?: string
  label: string
  disabled?: boolean
  vimIdentity?: string
  id?: string
  onTextChange?: (text: string) => void
  text?: string
  className?: string
}

const PLAUSIBLE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function parseOne(text: string): ChipAddress | null {
  const trimmed = text.trim().replace(/,$/, '')
  if (trimmed === '') return null

  const angled = /^(.*)<([^>]+)>$/.exec(trimmed)
  if (angled !== null) {
    const email = angled[2]!.trim()
    if (!PLAUSIBLE.test(email)) return null
    const name = angled[1]!.trim().replace(/^"|"$/g, '')
    return { name: name === '' ? email : name, email: email.toLowerCase() }
  }

  if (!PLAUSIBLE.test(trimmed)) return null
  return { name: trimmed, email: trimmed.toLowerCase() }
}

const PICK_KEYS = ['Enter', ',', ';']

function has(value: ChipAddress[], email: string): boolean {
  return value.some((address) => address.email === email.toLowerCase())
}

export function ChipInput({
  value,
  onChange,
  suggestions = [],
  lookup,
  matchingMode = 'substring',
  placeholder,
  label,
  disabled = false,
  vimIdentity = label,
  id,
  onTextChange,
  text: controlledText,
  className,
}: ChipInputProps): React.JSX.Element {
  const [localText, setText] = React.useState('')
  const text = controlledText ?? localText
  const changeText = (next: string): void => {
    if (controlledText === undefined) setText(next)
    onTextChange?.(next)
  }
  const vim = useVimField(vimIdentity, text)
  const [invalid, setInvalid] = React.useState(false)
  const inputId = React.useId()
  const [external, setExternal] = React.useState<{
    query: string
    lookup: ContactLookup
    people: ChipAddress[]
  } | null>(null)
  React.useEffect(() => {
    if (lookup === undefined || lookup === null || text.trim() === '') return
    const query = text
    const controller = new AbortController()
    void lookup(query, controller.signal).then(
      (people) => {
        if (!controller.signal.aborted)
          setExternal({
            query,
            lookup,
            people: people.map(({ address, name }) => ({ email: address, name: name ?? address })),
          })
      },
      () => {
        if (!controller.signal.aborted) setExternal({ query, lookup, people: [] })
      },
    )
    return () => controller.abort()
  }, [lookup, text])

  const matches = disabled
    ? []
    : lookup === null
      ? []
      : lookup !== undefined
        ? external?.query === text && external.lookup === lookup
          ? recipientSuggestions(external.people, value, text, matchingMode)
          : []
        : recipientSuggestions(suggestions, value, text, matchingMode)

  const add = (address: ChipAddress): void => {
    if (!has(value, address.email)) onChange([...value, address])
    changeText('')
    setInvalid(false)
  }

  const commit = (raw: string): boolean => {
    if (raw.trim() === '') {
      setInvalid(false)
      return false
    }
    const parsed = parseOne(raw)
    if (parsed === null) {
      setInvalid(true)
      return false
    }
    add(parsed)
    return true
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      event.preventDefault()
      commit(text)
      return
    }
    if (event.key === 'Tab') {
      commit(text)
      return
    }
    if (event.key === 'Backspace' && text === '' && value.length > 0) {
      event.preventDefault()
      onChange(value.slice(0, -1))
    }
  }

  const onPaste = (event: React.ClipboardEvent<HTMLInputElement>): void => {
    const pasted = event.clipboardData.getData('text')
    if (!/[,;]/.test(pasted)) return
    event.preventDefault()

    const parts = pasted.split(/[,;]/)
    const added: ChipAddress[] = []
    const leftover: string[] = []
    for (const part of parts) {
      if (part.trim() === '') continue
      const parsed = parseOne(part)
      if (parsed === null) leftover.push(part.trim())
      else if (!has(value, parsed.email) && !has(added, parsed.email)) added.push(parsed)
    }

    if (added.length > 0) onChange([...value, ...added])
    changeText(leftover.join(', '))
    setInvalid(false)
  }

  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)}>
      {value.map((address) => (
        <span
          key={address.email}
          data-testid="chip"
          className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs"
        >
          <span data-testid="chip-name">{address.name || address.email}</span>
          {address.name && address.name !== address.email && (
            <span className="sr-only">{address.email}</span>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove ${address.name || address.email}`}
            disabled={disabled}
            className="-my-1 -me-1.5"
            onClick={() => onChange(value.filter((a) => a.email !== address.email))}
          >
            <X className="size-3" />
          </Button>
        </span>
      ))}

      <div className="relative min-w-40 flex-1">
        <SuggestionField
          label={`${label} suggestions`}
          suggestions={matches}
          getKey={(person) => person.email}
          renderSuggestion={(person) => (
            <span className="flex flex-col">
              <span>{person.name || person.email}</span>
              <span className="type-caption">{person.email}</span>
            </span>
          )}
          onPick={add}
          highlight="first"
          pickKeys={PICK_KEYS}
        >
          <InputGroupInput
            data-slot="input-group-control"
            id={id ?? inputId}
            disabled={disabled}
            aria-label={label}
            aria-invalid={invalid}
            placeholder={placeholder}
            value={text}
            className={cn('w-full', invalid && 'text-destructive')}
            onChange={(event) => {
              changeText(event.target.value)
              setInvalid(false)
            }}
            {...vim.vimFieldProps}
            onKeyDown={(event) => {
              vim.vimFieldProps.onKeyDown?.(event)
              if (event.defaultPrevented || vim.vimFieldMode === 'normal') return
              onKeyDown(event)
            }}
            onPaste={onPaste}
            onBlur={(event) => {
              vim.vimFieldProps.onBlur?.(event)
              commit(text)
            }}
          />
        </SuggestionField>
        <VimFieldMode mode={vim.vimFieldMode} />
      </div>
    </div>
  )
}
