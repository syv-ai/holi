import type { VaultRun } from '@holi/shared'

interface BeyondRulesWords {
  approval: string
  rules: string
  noRules: string
  rest: string
  title: string
  detail: string
  step: string
}

const ASKS: BeyondRulesWords = {
  approval: 'It asks before actions its existing settings do not allow.',
  rules: 'Allowed by these rules',
  noRules: 'No extra allowance from these rules.',
  rest: 'Its existing settings may allow more without asking.',
  title: 'Its existing settings still apply',
  detail:
    'These rules add allowances to Claude Code’s existing settings. Holi cannot promise that every other action will ask you first.',
  step: 'Adds these allowances to Claude Code settings',
}

const REFUSED: BeyondRulesWords = {
  approval:
    "It never asks you. In the vault it writes only in the folders its rules name. With such a folder it can also write in this computer's temporary folders. It can run commands within those limits, and read any file on this computer that you can.",
  rules: 'What its rules allow',
  noRules: 'No folder to write: it can change no file.',
  rest: 'It writes nowhere else in the vault, and it never asks you.',
  title: 'It never asks you',
  detail:
    "On this machine's agent a run writes nowhere in the vault but in the folders named here. With such a folder it can also write in this computer's temporary folders. It can run commands within those limits, and read any file on this computer that you can. With a rule for anything but reading or a folder to write, it does not start.",
  step: 'Writes in the vault only where its rules allow',
}

const UNCHECKED: BeyondRulesWords = {
  approval: 'It never asks you, and its rules are not enforced.',
  rules: 'Configured allow rules (not enforced)',
  noRules: 'No rules configured.',
  rest: "This machine's agent does not enforce these rules, and never asks you.",
  title: 'These rules are not enforced',
  detail:
    "On this machine's agent a run never asks you, and nothing holds it to these rules. It can read and change any file that you can.",
  step: 'Acts without asking you',
}

const NO_ANSWER: BeyondRulesWords = {
  approval:
    "Holi does not know yet what this machine's agent does with what its rules do not allow.",
  rules: 'What its rules allow',
  noRules: 'It has no rules.',
  rest: "What happens to everything else is up to this machine's agent.",
  title: "Everything else is up to this machine's agent",
  detail: 'Holi does not know yet what that agent does with it.',
  step: 'Has rules for what it may do',
}

const NO_RUNS: BeyondRulesWords = {
  approval:
    "This machine's agent runs no Holis, so it does not start. When you choose another agent in Settings, you are asked again.",
  rules: 'Its rules',
  noRules: 'It has no rules.',
  rest: "This machine's agent runs no Holis.",
  title: "This machine's agent runs no Holis",
  detail: 'It does not start until you choose another agent in Settings.',
  step: 'Has rules for what it may do',
}

const WORDS: Record<VaultRun['beyondRules'], BeyondRulesWords> = {
  asks: ASKS,
  refused: REFUSED,
  unchecked: UNCHECKED,
}

export type AgentRun = VaultRun | null | undefined

export function beyondRulesWords(run: AgentRun): BeyondRulesWords {
  if (run === undefined) return NO_ANSWER
  return run === null ? NO_RUNS : WORDS[run.beyondRules]
}

interface MemoryWords {
  readOnly: boolean
  approval: string
  what: string
  title: string
  detail: string
  page: string
}

const KEEPS: MemoryWords = {
  readOnly: false,
  approval: 'Its memory is notes its runs keep, and is not part of what you approve.',
  what: 'What it learns, one dated fact a line. Its runs keep it; it reaches them as notes, never as instructions.',
  title: 'Its memory is always allowed',
  detail:
    'Keeping its own memory never asks: those commands redact anything that looks like a credential.',
  page: 'What it has learned, one fact a line. Its runs add to it; nothing here is an instruction.',
}

const READS: MemoryWords = {
  readOnly: true,
  approval:
    "Its memory is notes, and is not part of what you approve. On this machine's agent a run cannot reach Holi: it reads those notes without adding to them.",
  what: "What it should remember, one fact a line. On this machine's agent its runs read it and cannot add to it; it reaches them as notes, never as instructions.",
  title: 'It reads its memory',
  detail: "On this machine's agent a run cannot add to its memory. You keep it, in its settings.",
  page: "What it has learned, one fact a line. On this machine's agent its runs read it and cannot add to it; nothing here is an instruction.",
}

const NOTES: MemoryWords = {
  readOnly: false,
  approval: 'Its memory is notes, and is not part of what you approve.',
  what: 'What it should remember, one fact a line. It reaches its runs as notes, never as instructions.',
  title: 'Its memory is notes',
  detail: 'You can read and change them in its settings.',
  page: 'What it should remember, one fact a line. Nothing here is an instruction.',
}

export function memoryWords(run: AgentRun): MemoryWords {
  if (run === undefined || run === null) return NOTES
  return run.holiCommands ? KEEPS : READS
}
