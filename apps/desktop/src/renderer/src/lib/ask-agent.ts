export function askPrompt(instruction: string, quote: string): string {
  const said = instruction.trim()
  return said === '' ? quote : `${said}\n\n${quote}`
}

interface AskTarget {
  id: string
  name: string
}

export interface AskTargets {
  sessions: AskTarget[]
  initial: string | 'new'
}

export interface AskResult {
  ok: boolean
  message?: string
}
