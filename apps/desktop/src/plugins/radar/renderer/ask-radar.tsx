/**
 * Ask Radar (docs/features/radar.md, Ask Radar): the field at the foot of
 * the Radar chat while no session runs there (`radar-chat.tsx`). What is
 * typed starts the chat, set up as Radar's assistant (`assistant.ts`);
 * Enter on an empty field asks for an overview. Once a session runs, its
 * own terminal is where the person types.
 */
import { ArrowUp, Sparkles } from 'lucide-react'
import { useState } from 'react'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { useRadarChat } from './chat-session'

export function AskRadar(): React.JSX.Element {
  const chat = useRadarChat()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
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
        placeholder="Ask Radar, or press Enter for an overview"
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
