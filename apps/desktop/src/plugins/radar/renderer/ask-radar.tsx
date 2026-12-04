/**
 * Ask Radar (docs/features/radar.md, Ask Radar): a question typed atop
 * the Overview starts an agent session set up as Radar's assistant. It
 * reads the list and the cases with `holi radar`, proposes what to tidy
 * with each item's id and why, and changes nothing the person has not
 * agreed to; the agent's own permission prompts still ask before each
 * command. Enter on an empty field asks for an overview.
 */
import { ArrowUp, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useAgentService } from '@/plugin-api'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'

const OVERVIEW =
  'Give me a short overview of where things stand: what is on me, who waits on whom, and what could be tidied up.'

/** The assistant's first turn: who it is, what it may run, and the ask. */
function assistantPrompt(ask: string): string {
  return [
    'You are my Radar assistant in Holi. Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). Help me get an overview and keep it tidy.',
    '',
    'Read it first with `holi radar list` and `holi radar cases`. To change it, run one command per change, with the id the list gives each item:',
    '- `holi radar done <id>`',
    '- `holi radar snooze <id> <3h|tomorrow|monday|next-week|YYYY-MM-DD>`',
    '- `holi radar pin <id>` (`--off` unpins)',
    '- `holi radar place <id> "<project>"`: move an item to another project ("" for none)',
    '- `holi radar after <id> "<other id>"`: say an item waits for another ("" for nothing)',
    '- `holi radar caseItem <case path> <id>`: put an item in a case (`--remove` takes it out)',
    '- `holi radar caseDone <case path> --done`: close a finished case',
    '- `holi radar drop <id>`: only for what I say is not mine',
    '',
    'Answer briefly. When something could be tidied (items already settled, duplicates, an item in the wrong project or missing from its case, a finished case), propose it as a short numbered list with each id and why, then wait for my yes before you run anything that changes Radar.',
    '',
    `What I want now: ${ask}`,
  ].join('\n')
}

export function AskRadar(): React.JSX.Element | null {
  const agent = useAgentService()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  if (agent === null) return null
  const ask = async () => {
    if (busy) return
    setBusy(true)
    try {
      const res = await agent.start({
        name: 'Radar assistant',
        prompt: assistantPrompt(text.trim() === '' ? OVERVIEW : text.trim()),
      })
      if (res.ok) setText('')
      else toast(`Could not start the assistant: ${res.message}`)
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
