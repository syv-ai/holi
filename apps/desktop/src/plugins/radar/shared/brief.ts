/**
 * What an agent started on an item is told (docs/features/radar.md, Work on
 * it): the item as Radar knows it, where it lives, and to look before acting.
 * The same brief for a Holi session and a Dash task. Browser-safe.
 */
import type { Item } from './rank'
import { SOURCE_LABELS } from './signal'

/** What the agent is asked to do first, by what the item is. */
function ask(item: Item): string {
  switch (item.kind) {
    case 'review':
      return 'Review this pull request: read the diff and the discussion, then tell me what you would comment. Post nothing without asking me.'
    case 'pull-request':
      return 'Get this pull request moving: find out what holds it up (CI, review, conflicts) and propose the fix.'
    case 'branch':
      return 'Pick this branch up: summarise what is on it and what is left, and propose the next step.'
    case 'issue':
      return 'Work on this issue: read it, look at the code it concerns, and propose a plan before changing anything.'
    case 'message':
    case 'follow-up':
      return 'Help me answer this: read it where it lives, and draft what I should send. Send nothing without asking me.'
    default:
      return 'Help me get this done: find out what it needs and propose a plan before changing anything.'
  }
}

export function briefOf(item: Item): string {
  const where = item.url ?? item.path
  return [
    ask(item),
    '',
    `From Radar (${SOURCE_LABELS[item.source]}): ${item.title}`,
    `Why now: ${item.reason}`,
    item.detail === undefined ? '' : `State: ${item.detail}`,
    item.who === undefined ? '' : `Who: ${item.who}`,
    item.due === undefined ? '' : `Due: ${item.due}`,
    item.project === undefined ? '' : `Project: ${item.project}`,
    where === undefined ? '' : `Where: ${where}`,
    item.repo === undefined
      ? ''
      : `Repository: ${item.repo}${item.branch === undefined ? '' : `, branch ${item.branch}`}`,
  ]
    .filter((l, i) => i < 2 || l !== '')
    .join('\n')
}
