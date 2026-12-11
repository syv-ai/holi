import { useEffect, useMemo, useRef, useState } from 'react'
import type { AskResult, AskTargets } from '@/lib/ask-agent'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { InputGroup, InputGroupTextarea } from '@/components/ui/input-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

const NEW_SESSION = 'New session'

export function AskAgentPopover({
  anchor,
  label,
  targets,
  onSend,
  onClose,
}: {
  anchor: DOMRect | null
  label: string
  targets: AskTargets
  onSend: (instruction: string, target: string | 'new') => Promise<AskResult>
  onClose: () => void
}): React.JSX.Element {
  const virtualRef = useMemo(
    () => ({ current: { getBoundingClientRect: () => anchor ?? new DOMRect() } }),
    [anchor],
  )
  const open = anchor !== null
  const [text, setText] = useState('')
  const vim = useVimField('ask-agent', text)
  const [notice, setNotice] = useState('')
  const [target, setTarget] = useState<string | 'new'>('new')
  const sending = useRef(false)

  useEffect(() => {
    if (!open) return
    const { sessions, initial } = targets
    setTarget(initial !== 'new' && sessions.some((s) => s.id === initial) ? initial : 'new')
    setText('')
    setNotice('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const send = async () => {
    if (sending.current) return
    sending.current = true
    setNotice('')
    let res: AskResult
    try {
      res = await onSend(text, target)
    } catch {
      res = { ok: false }
    } finally {
      sending.current = false
    }
    if (res.ok) onClose()
    else setNotice(res.message ?? 'That could not be sent.')
  }

  const choices = [
    ...targets.sessions.map((s) => ({ value: s.id, label: s.name })),
    { value: 'new' as const, label: NEW_SESSION },
  ]

  return (
    <Popover open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        align="end"
        aria-label={label}
        size="xl"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).querySelector('textarea')?.focus()
        }}
      >
        <ToggleGroup
          type="single"
          size="sm"
          spacing={0.5}
          aria-label="Which session to ask"
          value={target}
          onValueChange={(next) => next !== '' && setTarget(next)}
          className="w-full overflow-x-auto"
        >
          {choices.map((choice) => (
            <ToggleGroupItem
              key={choice.value}
              value={choice.value}
              className="max-w-36 font-normal"
              onMouseDown={(e) => e.preventDefault()}
            >
              <span className="truncate">{choice.label}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <InputGroup>
          <InputGroupTextarea
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            {...vim.vimFieldProps}
            placeholder="Ask the agent, ⌘↵ to send"
            aria-label="Instructions for the agent, Command Enter to send"
            className="max-h-40 min-h-0"
            onKeyDown={(e) => {
              vim.vimFieldProps.onKeyDown?.(e)
              if (e.defaultPrevented || e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void send()
              }
            }}
          />
        </InputGroup>
        <VimFieldMode mode={vim.vimFieldMode} />
        {notice !== '' && (
          <p role="alert" className="text-xs text-destructive">
            {notice}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
