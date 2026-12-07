/**
 * Ask Radar (docs/features/radar.md, Ask Radar): a question typed atop
 * the Overview goes to the Radar chat on Radar's right (`radar-chat.tsx`):
 * the next turn of its session, or the first of a new one set up as Radar's
 * assistant (`assistant.ts`). Enter on an empty field asks for an overview.
 */
import { ArrowUp, Sparkles } from 'lucide-react'
import { useState } from 'react'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { useRadarChat } from './radar-chat'

export function AskRadar(): React.JSX.Element | null {
  const chat = useRadarChat()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  if (!chat.available) return null
  const ask = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (await chat.ask(text)) setText('')
    } finally {
      setBusy(false)
    }
  }
  return (
    <InputGroup>
      <InputGroupAddon>
        <Sparkles aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        aria-label="Ask Radar"
        placeholder="Ask Radar to sum up or tidy up, or press Enter for an overview"
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void ask()
          }
        }}
      />
      <InputGroupAddon align="inline-end">
        <InputGroupButton
          size="icon-xs"
          aria-label="Ask"
          disabled={busy}
          onClick={() => void ask()}
        >
          <ArrowUp aria-hidden />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}
