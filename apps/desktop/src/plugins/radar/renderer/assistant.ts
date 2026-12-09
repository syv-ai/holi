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
 * `holi radar undo`, and ask only before something leaves the machine. Both
 * teach the agent to change one task's path (its workflow's steps: move,
 * skip, add a step of the person's own, another workflow) from what the
 * person says, by a short table of phrases and the command each means, and
 * list each item's path compactly (`pathText`) so it can. Bringing Review on
 * is the one path change that is not made unasked: Radar's review is a
 * message to an agent. A
 * question that needs the person is recorded with `holi radar ask`, so it
 * comes back to them in Focus instead of at the end of a chat nobody reads. The
 * agent's own permission prompts still ask before each command.
 */
import type { Item } from '../shared/rank'
import type { ScopeId } from '../shared/receipts'
import { CLOSE_WHYS } from '../shared/done-log'
import { pathText, WORKFLOWS } from '../shared/workflow'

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

/** Code change's steps, by id, in order. */
const STEPS = WORKFLOWS['code-change'].steps.map((s) => s.id)

/** What the person says about a task's path, and the command it means. */
const PATH_PHRASES: readonly (readonly [string, string])[] = [
  ['"skip the preview", "it\'s backend only"', '`holi radar step <id> --skip test`'],
  ['"no review needed"', '`holi radar step <id> --skip review`'],
  ['"this needs an estimate first"', "`holi radar step <id> --add 'Estimate'`"],
  ['"the estimate is done"', '`holi radar step <id> --done`'],
  [
    '"go back to build, the review missed X"',
    '`holi radar step <id> --to build`; tell its Dash task what was missed only if I asked you to send it',
  ],
  ['"review it again", "it needs a review after all"', '`holi radar step <id> --to review`'],
  ['"this isn\'t code work"', '`holi radar workflow <id> plain`'],
  ['"it is code work after all"', '`holi radar workflow <id> code-change`'],
  [
    '"it needs more information from <person>"',
    '`holi radar snooze <id> --until-person "<person>"`',
  ],
]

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
    '',
    `A task's path is the steps its workflow takes it through (code-change: ${STEPS.join(', ')}; plain: none). Change one task's path with these, \`${by}\` on each too:`,
    `- \`holi radar step <id> --to <next|back|${STEPS.join('|')}>\`: move it to a step`,
    '- `holi radar step <id> --skip <step>`: pass over a step for this task (`--unskip <step>` brings it back)',
    `- \`holi radar step <id> --add '<title>'\` (\`--before <step>\`): put a step of my own into its path, before the step it is at unless \`--before\` says which; the title is one shell word in single quotes, as the scope is (\`--add ${shellWord("Ask Anna's team")}\`)`,
    '- `holi radar step <id> --remove <x:id>`: take a step of my own out again',
    '- `holi radar step <id> --done`: my own step is done; `--tested`: its preview is tested',
    '- `holi radar workflow <id> <code-change|plain>`: say what work it is',
    '',
    'An item with a workflow says where its path is: the step and how far along (`Review 2/6`), its own steps (`own: x:…`), what is skipped, and `guessed` when the workflow is Radar’s guess.',
    '',
    'What I say about a path, and what it means:',
    ...PATH_PHRASES.map(([said, run]) => `- ${said} → ${run}`),
  ]
}

/** How the assistant acts, both kinds alike; `which` says which task a
 *  change to a path is about. */
const rules = (which: string): string[] => [
  'How to act:',
  '- When I say to do something that `holi radar undo` can take back (done, snooze, wake, correct, pin, place, after, caseItem, add, step, workflow), do it at once. Do not ask "should I?": my word is the yes, and the receipt lets me undo it. A change to a path (step, skip, unskip, add, remove, done, workflow) is undoable too: act without asking.',
  '- One exception: moving a task onto Review (`--to review`) or bringing Review back (`--unskip review`) asks for a review, and Radar’s review is a message to its Dash task, an agent. Do that only when I asked for a review. Radar then waits for me to start it; start it yourself (`holi radar act <id> --action start-review`) only when my message says so in plain words.',
  `- Change the path of only the task I named: ${which}`,
  '- Never run `holi radar act` (open a pull request, merge) unless my message says so in plain words.',
  '- Ask first only before something leaves this machine: a mail, a message to a Dash task or to anyone, anything outward.',
  '- When you need something only I can answer, record it with `holi radar ask` and stop there. Do not wait for an answer in this session: the question comes back to me in Focus.',
  '- Answer briefly. Say what you did in one line per change, with the id.',
]

/** One item, compactly: id, title, why it stands where it does, and where
 *  its path is when it has a workflow. */
const line = (i: Item): string => {
  const path = pathText(i.flow)
  return `- \`${i.id}\` ${i.title} (${i.reason})${path === null ? '' : ` · ${path}`}`
}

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
    ...rules(
      'when it is not clear which task I mean, ask with `holi radar ask` (with `--itemId` when you can narrow it down) and stop.',
    ),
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
  const path = pathText(item.flow)
  const facts = [
    `- id: \`${item.id}\``,
    `- title: ${item.title}`,
    `- why it stands where it does: ${item.reason}`,
    `- project: ${item.project ?? 'none'}`,
    ...(where.kase === null ? [] : [`- case: ${where.kase.title} (\`${where.kase.path}\`)`]),
    ...(item.who === undefined ? [] : [`- who: ${item.who}`]),
    ...(item.next === undefined ? [] : [`- next step: ${item.next}`]),
    ...(path === null ? [] : [`- its path: ${path}`]),
    ...(item.url === undefined ? [] : [`- link: ${item.url}`]),
    ...(item.path === undefined ? [] : [`- file: \`${item.path}\``]),
  ]
  return [
    'You are my Radar assistant in Holi. Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). This is a command about one item, run in the background: nobody watches this session, and it is stopped when your turn ends.',
    ...facts,
    '',
    ...commands(where.scope),
    '',
    ...rules(`this item, \`${item.id}\`, and no other.`),
    '',
    'My word below is about this item, and my yes to act on it now. Take it as what I know that Radar missed: when the ball moved to someone else, correct it or snooze until they answer; when it must wait for something, snooze it until that; when it is settled, close it with `--why` and `--note`; when it is about its steps, change its path; when it is work, send it to Dash only if I say so. Then stop.',
    '',
    `My word: ${word}`,
  ].join('\n')
}
