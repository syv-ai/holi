/**
 * The chat's slash commands (docs/features/radar.md, Ask Radar): what needs
 * no interpretation goes straight to Radar's capabilities, with no agent run.
 * `/snooze`, `/wake`, `/done`, `/correct`, `/dash` and `/next`, each about
 * the item the input is on; and the item's path (docs/features/radar.md,
 * Workflows): `/skip`, `/step`, `/add` and `/workflow`. Pure: whether a word
 * names an item or a time comes in.
 */
import { CLOSE_WHYS, type CloseWhy } from './done-log'
import { WORKFLOW_IDS, WORKFLOWS, type StepId, type WorkflowId } from './workflow'

/** One slash command, as the menu offers it. */
export interface SlashCommand {
  verb:
    'snooze' | 'wake' | 'done' | 'correct' | 'dash' | 'next' | 'skip' | 'step' | 'add' | 'workflow'
  summary: string
}

const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    verb: 'snooze',
    summary: 'Hide it until a time, another item closes, someone writes, or something happens',
  },
  { verb: 'wake', summary: 'Bring it back now from a snooze' },
  {
    verb: 'done',
    summary: 'Close it, saying why',
  },
  {
    verb: 'correct',
    summary: 'Set Radar right: /correct ball me, /correct ball <name>, /correct next <step>',
  },
  { verb: 'dash', summary: 'Start or open its Dash task' },
  { verb: 'next', summary: 'Go on to the next one' },
  { verb: 'skip', summary: 'Pass over a step for this task: /skip test' },
  { verb: 'step', summary: 'Move its step: /step next, /step back, /step build' },
  { verb: 'add', summary: 'Put a step of your own before this one: /add Estimate' },
  { verb: 'workflow', summary: 'Say what work it is: /workflow code-change or /workflow plain' },
]

/** Code change's steps: the only ones a slash command names. */
const STEPS = WORKFLOWS['code-change'].steps

/** A step named by its id or its title, whatever the case ("pr", "Pull
 *  request"); undefined when it names none. */
function stepNamed(said: string): StepId | undefined {
  const s = said.trim().toLowerCase()
  return STEPS.find((d) => d.id === s || d.title.toLowerCase() === s)?.id
}

/** A workflow named by its id or its title ("code-change", "Code change"). */
function workflowNamed(said: string): WorkflowId | undefined {
  const s = said.trim().toLowerCase()
  return WORKFLOW_IDS.find((id) => id === s || WORKFLOWS[id].title.toLowerCase() === s)
}

const STEP_IDS = STEPS.map((d) => d.id).join(', ')

/** The quotes a title may be typed in, each opening with its closing. */
const QUOTES: Readonly<Record<string, string>> = {
  '"': '"',
  "'": "'",
  '“': '”',
  '‘': '’',
  '«': '»',
}

/** What was typed without one pair of quotes around all of it, as a shell
 *  habit types it (`/add "Estimate"`): the quotes are no part of the title. */
function unquoted(said: string): string {
  const close = QUOTES[said[0] ?? '']
  return close !== undefined && said.length >= 2 && said.endsWith(close)
    ? said.slice(1, -1).trim()
    : said
}

/** A slash command as typed, read; or what is wrong with it. */
export type Slash =
  | {
      verb: 'snooze'
      until?: string
      untilItem?: string
      untilPerson?: string
      untilEvent?: string
    }
  | { verb: 'wake' }
  | { verb: 'done'; why?: CloseWhy; note?: string }
  | { verb: 'correct'; ball: string }
  | { verb: 'correct'; next: string }
  | { verb: 'dash'; prompt?: string }
  | { verb: 'next' }
  | { verb: 'skip'; step: StepId }
  | { verb: 'step'; to: 'next' | 'back' | StepId }
  | { verb: 'add'; title: string }
  | { verb: 'workflow'; workflow: WorkflowId }
  | { verb: 'wrong'; message: string }

/** The slash commands that take something after the verb: Enter on the
 *  bare verb completes it rather than running it. */
export const takesMore = (verb: SlashCommand['verb']): boolean =>
  verb !== 'wake' && verb !== 'done' && verb !== 'dash' && verb !== 'next'

/** The slash commands that start with what is typed after the `/`, while
 *  only the verb is typed; none once there is a space. */
export function slashMatches(text: string): readonly SlashCommand[] {
  const m = /^\/(\S*)$/.exec(text)
  if (m === null) return []
  const typed = m[1]!.toLowerCase()
  return SLASH_COMMANDS.filter((c) => c.verb.startsWith(typed))
}

/**
 * Read a slash command; null when `text` is not one (it does not start with
 * `/`). `/snooze until <x>` waits for an item when `x` is an item's id
 * (`isItem`), for a person when it starts with `@`, for a time when it is
 * one (`isTime`), else for the event it names.
 */
export function parseSlash(
  text: string,
  is: { item: (id: string) => boolean; time: (t: string) => boolean },
): Slash | null {
  const t = text.trim()
  if (!t.startsWith('/')) return null
  const [head = '', ...rest] = t.slice(1).split(/\s+/)
  const arg = rest.join(' ').trim()
  switch (head.toLowerCase()) {
    case 'snooze': {
      if (arg === '') return { verb: 'wrong', message: 'Say until when: /snooze tomorrow' }
      const until = /^until\s+(.+)$/i.exec(arg)?.[1]?.trim()
      if (until === undefined) {
        return is.time(arg)
          ? { verb: 'snooze', until: arg }
          : { verb: 'wrong', message: `Not a time: ${arg}. Try 3h, tomorrow, monday or until …` }
      }
      if (is.time(until)) return { verb: 'snooze', until }
      if (is.item(until)) return { verb: 'snooze', untilItem: until }
      if (until.startsWith('@') && until.length > 1) {
        return { verb: 'snooze', untilPerson: until.slice(1) }
      }
      return { verb: 'snooze', untilEvent: until }
    }
    case 'done': {
      if (arg === '') return { verb: 'done' }
      const why = arg.toLowerCase().replace(/\s+/g, '-')
      return (CLOSE_WHYS as readonly string[]).includes(why)
        ? { verb: 'done', why: why as CloseWhy }
        : { verb: 'done', note: arg }
    }
    case 'wake':
      return { verb: 'wake' }
    case 'correct': {
      const m = /^(ball|next)\s+(.+)$/i.exec(arg)
      if (m === null) {
        return {
          verb: 'wrong',
          message:
            'Say what is right: /correct ball me, /correct ball <name> or /correct next <step>',
        }
      }
      const said = m[2]!.trim()
      if (m[1]!.toLowerCase() === 'next') return { verb: 'correct', next: said }
      const who = said.replace(/^@/, '')
      return { verb: 'correct', ball: who.toLowerCase() === 'me' ? 'me' : who }
    }
    case 'dash':
      return arg === '' ? { verb: 'dash' } : { verb: 'dash', prompt: arg }
    case 'next':
      return { verb: 'next' }
    case 'skip': {
      const step = stepNamed(arg)
      return step === undefined
        ? { verb: 'wrong', message: `Say which step: /skip test. The steps are ${STEP_IDS}` }
        : { verb: 'skip', step }
    }
    case 'step': {
      const to = arg.toLowerCase()
      if (to === 'next' || to === 'back') return { verb: 'step', to }
      const step = stepNamed(arg)
      return step === undefined
        ? { verb: 'wrong', message: `Say where to: /step next, /step back or one of ${STEP_IDS}` }
        : { verb: 'step', to: step }
    }
    case 'add': {
      const title = unquoted(arg)
      return title === ''
        ? { verb: 'wrong', message: 'Name the step: /add Estimate' }
        : { verb: 'add', title }
    }
    case 'workflow': {
      const workflow = workflowNamed(arg)
      return workflow === undefined
        ? { verb: 'wrong', message: `Say which: /workflow ${WORKFLOW_IDS.join(' or /workflow ')}` }
        : { verb: 'workflow', workflow }
    }
    default:
      return {
        verb: 'wrong',
        message: `No /${head}. There are ${SLASH_COMMANDS.map((c) => `/${c.verb}`).join(', ')}`,
      }
  }
}
