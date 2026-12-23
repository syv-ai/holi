import { FileText, Plus, ShieldCheck, StickyNote, X } from 'lucide-react'
import { useState } from 'react'
import { runRuleError, runRuleReasonText, type VaultRun } from '@holi/shared'
import { beyondRulesWords } from '../agent-run-words'
import { type WizardDraft } from './draft'
import { Badge } from '@/components/ui/badge'
import { Frame } from '@/components/ui/frame'
import { IconButton } from '@/composites/icon-button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { FormField, Fact } from './step-parts'

function folderRule(folder: string): string {
  const clean = folder.trim().replace(/^\/+|\/+$/g, '')
  return `Edit(${clean}/**)`
}

function AddField({
  label,
  placeholder,
  button,
  toRule,
  onAdd,
}: {
  label: string
  placeholder: string
  button: string
  toRule: (text: string) => string
  onAdd: (rule: string) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const add = () => {
    if (text.trim() === '') return
    const rule = toRule(text)
    const refused = runRuleError(rule)
    if (refused !== null) {
      setError(runRuleReasonText(refused))
      return
    }
    onAdd(rule)
    setText('')
    setError(undefined)
  }
  return (
    <FormField label={label} error={error}>
      <InputGroup>
        <InputGroupInput
          aria-label={label}
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setError(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton onClick={add}>
            <Plus className="size-3.5" />
            {button}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </FormField>
  )
}

export function MayStep({
  draft,
  set,
  agentRun,
}: {
  draft: WizardDraft
  set: (patch: Partial<WizardDraft>) => void
  agentRun: VaultRun | undefined
}): React.JSX.Element {
  const words = beyondRulesWords(agentRun)
  const add = (rule: string) => {
    if (!draft.allow.includes(rule)) set({ allow: [...draft.allow, rule] })
  }
  return (
    <div className="flex flex-col gap-6">
      <Frame stacked spacing="sm">
        <Fact icon={ShieldCheck} title={words.title}>
          {words.detail}
        </Fact>
        <Fact icon={FileText} title="Name the folders it writes">
          A write rule begins with a folder's name, as Edit(tilbud/**), and a command rule names its
          command.
        </Fact>
        {agentRun?.holiCommands === false ? (
          <Fact icon={StickyNote} title="It reads its memory">
            On this machine's agent a run cannot add to its memory. You keep it, in its settings.
          </Fact>
        ) : (
          <Fact icon={StickyNote} title="Its memory is always allowed">
            Keeping its own memory never asks: those commands redact anything that looks like a
            credential.
          </Fact>
        )}
      </Frame>
      <AddField
        label="A folder it may write"
        placeholder="tilbud"
        button="Allow"
        toRule={folderRule}
        onAdd={add}
      />
      <AddField
        label="Another Claude Code rule"
        placeholder="Bash(holi google read:*)"
        button="Add"
        toRule={(t) => t.trim()}
        onAdd={add}
      />
      <div className="flex flex-col gap-2">
        <span className="type-caption">{words.rules}</span>
        {draft.allow.length === 0 ? (
          <p className="type-label">{words.noRules}</p>
        ) : (
          <ul aria-label={words.rules} className="flex flex-wrap gap-2">
            {draft.allow.map((rule) => (
              <li key={rule}>
                <Badge variant="secondary" className="font-mono">
                  {rule}
                  <IconButton
                    size="icon-xs"
                    label={`Remove ${rule}`}
                    onClick={() => set({ allow: draft.allow.filter((r) => r !== rule) })}
                  >
                    <X />
                  </IconButton>
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
