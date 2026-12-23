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
  approval: 'It asks you before anything its rules do not allow.',
  rules: 'Allowed without asking',
  noRules: 'Nothing: it asks before each action.',
  rest: 'Everything else asks you.',
  title: 'Everything else asks you',
  detail:
    "A run uses its agent's own permission prompts. What is not listed here, it asks you first, in the Agents view or the Inbox when you are away.",
  step: 'Asks you what its rules do not allow',
}

const REFUSED: BeyondRulesWords = {
  approval:
    'It never asks you. What its rules do not allow is refused, but it can read any file on this computer that you can.',
  rules: 'What its rules allow',
  noRules: 'No folder to write: it can change no file.',
  rest: 'Everything else is refused, and it never asks you.',
  title: 'Everything else is refused',
  detail:
    "On this machine's agent a run never asks you. It writes only in the folders named here, and can read any file on this computer that you can. With a rule for anything but reading or a folder to write, it does not start.",
  step: 'Is refused what its rules do not allow',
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

const UNKNOWN: BeyondRulesWords = {
  approval: "Holi does not know what this machine's agent does with what its rules do not allow.",
  rules: 'What its rules allow',
  noRules: 'It has no rules.',
  rest: "What happens to everything else is up to this machine's agent.",
  title: "Everything else is up to this machine's agent",
  detail: 'It may ask you first, refuse it, or do it without asking.',
  step: 'Has rules for what it may do',
}

const WORDS: Record<VaultRun['beyondRules'], BeyondRulesWords> = {
  asks: ASKS,
  refused: REFUSED,
  unchecked: UNCHECKED,
}

export const beyondRulesWords = (run: VaultRun | undefined): BeyondRulesWords =>
  run === undefined ? UNKNOWN : WORDS[run.beyondRules]
