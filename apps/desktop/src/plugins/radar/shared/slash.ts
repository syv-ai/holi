/**
 * The chat's slash commands (docs/features/radar.md, Ask Radar): what needs
 * no interpretation goes straight to Radar's capabilities, with no agent run.
 * `/snooze`, `/wake`, `/done`, `/correct`, `/dash` and `/next`, each about
 * the item the input is on. Pure: whether a word names an item or a time
 * comes in.
 */
import { CLOSE_WHYS, type CloseWhy } from './done-log'

/** One slash command, as the menu offers it. */
export interface SlashCommand {
  verb: 'snooze' | 'wake' | 'done' | 'correct' | 'dash' | 'next'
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
]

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
  | { verb: 'wrong'; message: string }

/** The slash commands that take something after the verb: Enter on the
 *  bare verb completes it rather than running it. */
export const takesMore = (verb: SlashCommand['verb']): boolean =>
  verb === 'snooze' || verb === 'correct'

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
    default:
      return {
        verb: 'wrong',
        message: `No /${head}. There are ${SLASH_COMMANDS.map((c) => `/${c.verb}`).join(', ')}`,
      }
  }
}
