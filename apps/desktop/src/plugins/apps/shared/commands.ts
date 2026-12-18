export const COMMAND_PARAM = 'command'

export const COMMAND_TIMEOUT_MS = 10_000

/** @public */
export const MAX_COMMAND_TEXT = 1_000_000

export interface CommandInput {
  text: string
  line: string
  path: string
}

export type CommandAction =
  { replace: string } | { insert: string } | { open: string } | { agent: string } | null

const ACTIONS = ['replace', 'insert', 'open', 'agent'] as const

const SHAPE =
  'a command answers with text, or one of { replace }, { insert }, { open }, { agent }, or nothing'

export function commandActionOf(value: unknown): CommandAction | { error: string } {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') return checkText({ replace: value }, value)
  if (typeof value !== 'object' || Array.isArray(value)) return { error: SHAPE }
  const keys = Object.keys(value)
  const key = ACTIONS.find((a) => keys.length === 1 && keys[0] === a)
  if (key === undefined) return { error: SHAPE }
  const text = (value as Record<string, unknown>)[key]
  if (typeof text !== 'string') return { error: `${key} must be a string` }
  if ((key === 'open' || key === 'agent') && text.trim() === '') {
    return { error: `${key} must not be empty` }
  }
  return checkText({ [key]: text } as Exclude<CommandAction, null>, text)
}

function checkText(action: Exclude<CommandAction, null>, text: string) {
  return text.length > MAX_COMMAND_TEXT ? { error: 'the answer is too long' } : action
}

export type CommandOutcome = { ok: true; value: unknown } | { ok: false; error: string }
