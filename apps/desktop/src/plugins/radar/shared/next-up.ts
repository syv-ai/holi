/**
 * What the Radar chat shows first (docs/features/radar.md, Next up): the
 * queue the person works down, where the ball is across everything open,
 * and which Dash task an answer on an item goes to.
 */
import type { Item, RadarView } from './rank'
import type { DashState } from './signal'

/** The items to take in order: today's plan as the person ordered it, then
 *  Now, then Next, each once. */
export function nextQueue(
  today: readonly Item[] | null,
  view: Pick<RadarView, 'now' | 'next'>,
): Item[] {
  const seen = new Set<string>()
  return [...(today ?? []), ...view.now, ...view.next].filter((i) => {
    if (seen.has(i.id)) return false
    seen.add(i.id)
    return true
  })
}

/** What a Dash task is doing, for the item that is the task or has one. */
const dashStateOf = (i: Item): DashState | 'starting' | 'finished' | undefined =>
  i.dashState ?? i.dash?.state

/** A Dash task that stopped for the person. */
const ASKS: readonly string[] = ['waiting', 'error', 'needs-trust']
/** A Dash task an agent is at. */
const AT_WORK: readonly string[] = ['working', 'starting']

export interface BallCounts {
  /** In Now: mine to move. */
  onMe: number
  /** Of everything open: a Dash task stopped and asks me. */
  asked: number
  /** Of everything open: an agent is at it in Dash. */
  agents: number
  /** Waiting on somebody else, chases included. */
  others: number
}

/** Where the ball is, across everything open. */
export function ballCounts(view: RadarView): BallCounts {
  const open = [...view.now, ...view.next, ...view.followUps, ...view.waiting, ...view.later]
  const state = (i: Item): string => dashStateOf(i) ?? ''
  const withAgent = (i: Item): boolean => AT_WORK.includes(state(i))
  return {
    onMe: view.now.length,
    asked: open.filter((i) => ASKS.includes(state(i))).length,
    agents: open.filter(withAgent).length,
    others: [...view.waiting, ...view.followUps].filter((i) => !withAgent(i)).length,
  }
}

/** The Dash task that takes what the person says about an item: the task
 *  the item is, or its own, while it is the person's turn there. Null while
 *  an agent works or with no task, when a word goes to the item's own chat. */
export function dashTaskToAnswer(item: Item): string | null {
  const state = dashStateOf(item)
  if (state === undefined || !['waiting', 'idle'].includes(state)) return null
  return item.kind === 'dash-task' ? item.signalId.replace(/^dash:/, '') : (item.dash?.task ?? null)
}
