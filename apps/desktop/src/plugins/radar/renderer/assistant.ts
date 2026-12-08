/**
 * The Radar assistant's briefs (docs/features/radar.md, Ask Radar): who it
 * is, what it may run, and the first word. Two kinds:
 *
 * - A scope's conversation (`threadPrompt`): Everything, a project or a
 *   case, with that scope's open items listed compactly. It is where the
 *   person adds, changes, splits, snoozes, closes and corrects Radar's tasks
 *   and cases, so its first lines say so.
 * - A command (`commandPrompt`): one word about one item, run in the
 *   background with no one watching, so it acts and stops.
 *
 * Both act on an imperative at once when what it does can be undone with
 * `holi radar undo`, and ask only before something leaves the machine. A
 * question that needs the person is recorded with `holi radar ask`, so it
 * comes back to them in Focus instead of at the end of a chat nobody reads. The
 * agent's own permission prompts still ask before each command.
 */
import type { Item } from '../shared/rank'
import type { ScopeId } from '../shared/receipts'
import { CLOSE_WHYS } from '../shared/done-log'

export const OVERVIEW =
  'Give me a short overview of where things stand: what is on me, who waits on whom, and what could be tidied up.'

/** Items listed in a conversation's brief at most; the rest by command. */
const LISTED = 40

/** `s` as one word in a POSIX shell, whatever it holds: in single quotes,
 *  each of its own single quotes closed, escaped and reopened. A project's
 *  name may hold spaces and quotes. */
function shellWord(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

/** What the assistant may run, one line each, and how. */
function commands(scope: ScopeId): string[] {
  const by = `--by chat --scope ${shellWord(scope)}`
  return [
    `Read with \`holi radar list --brief\` (compact, with ids) and \`holi radar cases\`; \`holi radar help\` lists every verb. Never \`holi radar list\` without \`--brief\`: it is far too long.`,
    '',
    `Change Radar one command per change, and add \`${by}\` to every one, so I get a receipt I can undo:`,
    '- `holi radar done <id> --why <why> --note "<what Radar should know>"`',
    `  - \`--why\` is one of: ${CLOSE_WHYS.join(', ')}`,
    '- `holi radar snooze <id> <3h|tomorrow|monday|next-week|YYYY-MM-DD>`',
    '- `holi radar snooze <id> --until-item <other id>`: until that item closes',
    '- `holi radar snooze <id> --until-person "<name>"`: until that person writes',
    '- `holi radar snooze <id> --until "<event>"`: until something happens ("a signed contract")',
    '- `holi radar wake <id>`: bring a snoozed item back now',
    '- `holi radar add "<title>" --project "<project>" --description "<who, what, done when>"` (`--due YYYY-MM-DD`, `--who <name>`, `--urgent`): add a task; splitting one is adding its parts and closing it with `--why elsewhere`',
    '- `holi radar correct <id> --ball <me|name>` or `--next "<next step>"`: fix what Radar got wrong about who has the ball or what comes next',
    '- `holi radar pin <id>` (`--off` unpins)',
    '- `holi radar place <id> "<project>"`: move an item to another project ("" for none)',
    '- `holi radar after <id> "<other id>"`: an item waits for another ("" for nothing)',
    '- `holi radar caseItem <case path> <id>`: put an item in a case (`--remove` takes it out)',
    '- `holi radar caseDone <case path> --done`: close a finished case',
    '- `holi radar drop <id>`: only for what I say is not mine',
    '- `holi radar undo <receipt id>`: take back a change (`holi radar log` lists them)',
    '- `holi radar dash <id> --task <dash task id> --prompt "<what it should know>"`: send an item to a Dash task that is there (`holi radar dashTasks` lists them); without `--task` it starts a new one',
    `- \`holi radar ask ${shellWord(scope)} "<question>" --itemId <id>\`: record a question for me (\`--itemId\` when it is about one item)`,
  ]
}

/** How the assistant acts, both kinds alike. */
const RULES = [
  'How to act:',
  '- When I say to do something that `holi radar undo` can take back (done, snooze, wake, correct, pin, place, after, caseItem, add), do it at once. Do not ask "should I?": my word is the yes, and the receipt lets me undo it.',
  '- Ask first only before something leaves this machine: a mail, a message to a Dash task or to anyone, anything outward.',
  '- When you need something only I can answer, record it with `holi radar ask` and stop there. Do not wait for an answer in this session: the question comes back to me in Focus.',
  '- Answer briefly. Say what you did in one line per change, with the id.',
]

/** One item, compactly: id, title, why it stands where it does. */
const line = (i: Item): string => `- \`${i.id}\` ${i.title} (${i.reason})`

/** A scope's conversation's first turn: who it is, which scope it is about
 *  with its open items, what it may run and how, and the person's word. */
export function threadPrompt(
  scope: { id: ScopeId; title: string; kind: 'all' | 'project' | 'case' },
  items: readonly Item[],
  ask: string,
): string {
  const about =
    scope.kind === 'all'
      ? 'This conversation is about all of my work.'
      : `This conversation is about the ${scope.kind} "${scope.title}" (scope \`${scope.id}\`).`
  const listed = items.slice(0, LISTED)
  return [
    "You are my Radar assistant in Holi. This chat is for adding, changing, splitting, snoozing, closing and correcting Radar's tasks and cases: when I say something, it is almost always a change to make to them.",
    'Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). This conversation stays open beside Radar, so I will come back to it.',
    about,
    '',
    items.length === 0
      ? 'Nothing in it is open right now.'
      : `What is open in it${items.length > LISTED ? ` (the first ${LISTED} of ${items.length})` : ''}:`,
    ...listed.map(line),
    '',
    ...commands(scope.id),
    '',
    ...RULES,
    '- When something could be tidied (settled items, duplicates, an item in the wrong project or case, a finished case), say so as a short numbered list with each id and why; tidying several items at once waits for my yes.',
    '',
    `What I want now: ${ask}`,
  ].join('\n')
}

/** A command's first turn: the one item, what may be run and how, and the
 *  person's word about it, last. Run with no one watching: it acts, records
 *  a question if it must, and stops. */
export function commandPrompt(
  item: Item,
  word: string,
  where: { scope: ScopeId; kase: { title: string; path: string } | null },
): string {
  const facts = [
    `- id: \`${item.id}\``,
    `- title: ${item.title}`,
    `- why it stands where it does: ${item.reason}`,
    `- project: ${item.project ?? 'none'}`,
    ...(where.kase === null ? [] : [`- case: ${where.kase.title} (\`${where.kase.path}\`)`]),
    ...(item.who === undefined ? [] : [`- who: ${item.who}`]),
    ...(item.next === undefined ? [] : [`- next step: ${item.next}`]),
    ...(item.url === undefined ? [] : [`- link: ${item.url}`]),
    ...(item.path === undefined ? [] : [`- file: \`${item.path}\``]),
  ]
  return [
    'You are my Radar assistant in Holi. Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). This is a command about one item, run in the background: nobody watches this session, and it is stopped when your turn ends.',
    ...facts,
    '',
    ...commands(where.scope),
    '',
    ...RULES,
    '',
    'My word below is about this item, and my yes to act on it now. Take it as what I know that Radar missed: when the ball moved to someone else, correct it or snooze until they answer; when it must wait for something, snooze it until that; when it is settled, close it with `--why` and `--note`; when it is work, send it to Dash only if I say so. Then stop.',
    '',
    `My word: ${word}`,
  ].join('\n')
}
