/**
 * What the Radar chat shows first (docs/features/radar.md, Next up): the
 * queue the person works down, where the ball is across everything open,
 * and which Dash task an answer on an item goes to.
 */
import type { Item, RadarView } from './rank'
import type { DashState } from './signal'

/** The items to take in order: today's plan as the person ordered it, then
 *  Now, then Next (which starts with the front of every case whose turn is
 *  mine, `withCaseFronts`), each once. */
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
  /** In Now and Next, case fronts and the rest included: mine to move,
   *  unless an agent is at it. */
  onMe: number
  /** Of everything open: a Dash task stopped and asks me. */
  asked: number
  /** Of everything open: an agent is at it in Dash. */
  agents: number
  /** Waiting on somebody else, chases included. */
  others: number
}

/** Where the ball is, across everything open, or only what `keep` keeps
 *  (the chosen scope). */
export function ballCounts(view: RadarView, keep: (i: Item) => boolean = () => true): BallCounts {
  const only = (items: readonly Item[]): Item[] => items.filter(keep)
  const now = only(view.now)
  const next = only(view.next)
  const followUps = only(view.followUps)
  const waiting = only(view.waiting)
  const later = only(view.later)
  const open = [...now, ...next, ...followUps, ...waiting, ...later]
  const state = (i: Item): string => dashStateOf(i) ?? ''
  // A workflow step an agent is at is the agent's, whatever Dash says.
  const withAgent = (i: Item): boolean => i.flow?.ball === 'agent' || AT_WORK.includes(state(i))
  return {
    onMe: [...now, ...next].filter((i) => !withAgent(i) && i.flow?.ball !== 'world').length,
    asked: open.filter((i) => ASKS.includes(state(i))).length,
    agents: open.filter(withAgent).length,
    others: [...waiting, ...followUps].filter((i) => !withAgent(i)).length,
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
