/**
 * The Radar assistant's briefs (docs/features/radar.md, Ask Radar): who it
 * is, what it may run, and the first ask. In the Radar chat it reads the
 * list and the cases with `holi radar`, proposes what to tidy with each
 * item's id and why, and changes nothing the person has not agreed to. In a
 * chat about one item it knows only that item, and the person's word there
 * is their yes to act on it. The agent's own permission prompts still ask
 * before each command.
 */
import type { Item } from '../shared/rank'

export const OVERVIEW =
  'Give me a short overview of where things stand: what is on me, who waits on whom, and what could be tidied up.'

/** What the assistant may run to change Radar, one line each: both briefs
 *  give the same. */
const COMMANDS = [
  '- `holi radar done <id>`',
  '- `holi radar snooze <id> <3h|tomorrow|monday|next-week|YYYY-MM-DD>`',
  '- `holi radar pin <id>` (`--off` unpins)',
  '- `holi radar place <id> "<project>"`: move an item to another project ("" for none)',
  '- `holi radar after <id> "<other id>"`: say an item waits for another ("" for nothing)',
  '- `holi radar caseItem <case path> <id>`: put an item in a case (`--remove` takes it out)',
  '- `holi radar caseDone <case path> --done`: close a finished case',
  '- `holi radar drop <id>`: only for what I say is not mine',
  '- `holi radar dash <id> --task <dash task id> --prompt "<what it should know>"`: send an item to a Dash task that is there already (`holi radar dashTasks` lists them), when the two are one piece of work; without `--task` it starts a new Dash task',
]

/** The Radar chat's first turn: who it is, what it may run, and the ask. */
export function assistantPrompt(ask: string): string {
  return [
    'You are my Radar assistant in Holi. Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). Help me get an overview and keep it tidy. This chat stays open beside Radar, so I will come back to it with more.',
    '',
    'Read it first with `holi radar list` and `holi radar cases`. To change it, run one command per change, with the id the list gives each item:',
    ...COMMANDS,
    '',
    'Answer briefly. When something could be tidied (items already settled, duplicates, an item in the wrong project or missing from its case, a finished case), propose it as a short numbered list with each id and why, then wait for my yes before you run anything else that changes Radar.',
    '',
    `What I want now: ${ask}`,
  ].join('\n')
}

/** A chat about one item's first turn: that item alone, what the assistant
 *  may run, and the person's word about it, last. */
export function itemPrompt(
  item: Item,
  word: string,
  kase: { title: string; path: string } | null,
): string {
  const facts = [
    `- id: \`${item.id}\``,
    `- title: ${item.title}`,
    `- why it stands where it does: ${item.reason}`,
    `- project: ${item.project ?? 'none'}`,
    ...(kase === null ? [] : [`- case: ${kase.title} (\`${kase.path}\`)`]),
    ...(item.who === undefined ? [] : [`- who: ${item.who}`]),
    ...(item.next === undefined ? [] : [`- next step: ${item.next}`]),
    ...(item.url === undefined ? [] : [`- link: ${item.url}`]),
    ...(item.path === undefined ? [] : [`- file: \`${item.path}\``]),
  ]
  return [
    'You are my Radar assistant in Holi. Radar is the ranked list of my work that Holi keeps from my sources (the radar skill describes it). This chat is about one item of it:',
    ...facts,
    '',
    'You may read the rest with `holi radar list` and `holi radar cases`. To change Radar, run one command per change:',
    ...COMMANDS,
    '',
    'My message below is my own word about this one item, and my yes to act on it without asking. Take it as what I know that Radar missed: when it says the ball moved to someone else or the item must wait, snooze it or set what it waits for (`after`); when it says it is settled, close it with `--why` and `--note`; when it is work to do, do it, or send it to Dash (`holi radar dash <id> --task …`, or without `--task` a new task). Anything that would change other items, propose first and wait for my yes.',
    '',
    'Answer briefly, and say what you did in a line.',
    '',
    `What I say about it: ${word}`,
  ].join('\n')
}
