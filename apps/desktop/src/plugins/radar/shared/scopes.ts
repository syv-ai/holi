/**
 * Radar's scopes (docs/features/radar.md, Focus): everything, each project,
 * and each open case, read from the payload the window already has. Pure.
 *
 * - The scopes, for the rail: everything, each project with its open cases,
 *   and where the ball is in each (`scopesOf`).
 * - The scope an item belongs to: its open case, else its project, else
 *   everything (`scopeOfItem`).
 * - Whether something placed in one scope shows under another (`inScope`),
 *   and the chosen scope while it still exists (`knownScope`).
 */
import { waitsOnMe, type CaseView } from './cases'
import { viewItems, type Item, type RadarView } from './rank'
import type { ScopeId } from './receipts'
import { signalIdOf, type Closed, type DashState } from './signal'

/** What the scopes are read from: the window's payload has all of it. */
export interface ScopeSource {
  view: RadarView
  cases: readonly CaseView[]
  /** What closed lately, newest first. */
  closed: readonly Closed[]
  /** The projects the projects file names, open items or not: a scope of
   *  their own even while nothing in them is open. */
  projectNames?: readonly string[]
}

/** Where the ball is in a scope: with the person, with an agent of theirs
 *  at work, with somebody else, or nowhere. */
export type ScopeBall = 'me' | 'agent' | 'other' | 'none'

export interface Scope {
  id: ScopeId
  title: string
  kind: 'all' | 'project' | 'case'
  /** The project a case is in, or everything. */
  parent?: ScopeId
  ball: ScopeBall
  /** Its open items. */
  count: number
}

const projectScope = (name: string): ScopeId => `project:${name}`
const caseScope = (c: Pick<CaseView, 'path'>): ScopeId => `case:${c.path}`

/** What a Dash task is doing, for the item that is the task or has one. */
const dashStateOf = (i: Item): DashState | 'starting' | 'finished' | undefined =>
  i.dashState ?? i.dash?.state

const STOPPED_FOR_ME: readonly string[] = ['waiting', 'idle', 'error', 'needs-trust']
const AT_WORK: readonly string[] = ['working', 'starting']

/** Every open item once, in band order (the agent chats' asks are a band). */
function openItems(view: RadarView): Item[] {
  const seen = new Set<string>()
  return viewItems(view).filter((i) => {
    if (seen.has(i.id)) return false
    seen.add(i.id)
    return true
  })
}

/** The open case an item belongs to: by its own id or its message's. */
function caseOfId(cases: readonly CaseView[], id: string): CaseView | undefined {
  const message = signalIdOf(id)
  return cases.find(
    (c) =>
      !c.done &&
      (c.open.some((i) => i.id === id) || c.items.some((l) => l.id === id || l.id === message)),
  )
}

/** The scope an item belongs to: its open case, else its project, else
 *  everything. An item no longer open goes by where it closed. */
export function scopeOfItem(radar: ScopeSource, itemId: string): ScopeId {
  const kase = caseOfId(radar.cases, itemId)
  if (kase !== undefined) return caseScope(kase)
  const project =
    openItems(radar.view).find((i) => i.id === itemId)?.project ??
    radar.closed.find((c) => c.id === itemId)?.project
  return project === undefined ? 'all' : projectScope(project)
}

const BALL_ORDER: Readonly<Record<ScopeBall, number>> = { me: 0, agent: 1, other: 2, none: 3 }

/**
 * The scopes for the rail: everything, then each project by name followed
 * by its open cases, then the open cases in no project. A project the
 * projects file names is one even while nothing in it is open, so its
 * conversation outlives a quiet day. Each with where the ball is in it, the
 * person first: anything in it on them (a case's step that is their turn, a
 * question Radar asked, a Dash task stopped for them, an agent chat's ask,
 * Now, work of theirs in the queue), else an agent at work in it, else
 * somebody else holding it, else none.
 */
export function scopesOf(radar: ScopeSource): Scope[] {
  const open = openItems(radar.view)
  const cases = radar.cases.filter((c) => !c.done)
  const caseProject = new Map(cases.map((c) => [caseScope(c), c.project]))
  const scopes = new Map<string, ScopeId>()
  const scopeOf = (id: string): ScopeId => {
    let s = scopes.get(id)
    if (s === undefined) {
      s = scopeOfItem(radar, id)
      scopes.set(id, s)
    }
    return s
  }
  /** A scope and every scope it sits in. */
  const up = (s: ScopeId): ScopeId[] => {
    if (s === 'all') return ['all']
    if (s.startsWith('project:')) return [s, 'all']
    const project = caseProject.get(s)
    return project === undefined ? [s, 'all'] : [s, projectScope(project), 'all']
  }
  const ball = new Map<ScopeId, ScopeBall>()
  const mark = (s: ScopeId, b: ScopeBall): void => {
    for (const at of up(s)) {
      const had = ball.get(at) ?? 'none'
      if (BALL_ORDER[b] < BALL_ORDER[had]) ball.set(at, b)
    }
  }
  for (const c of cases) {
    if (c.turn.on === 'me') mark(caseScope(c), 'me')
    else if (c.turn.on === 'them') mark(caseScope(c), 'other')
  }
  for (const a of radar.view.asks) mark(a.scope, 'me')
  for (const i of open) {
    const state = dashStateOf(i)
    if (state !== undefined && STOPPED_FOR_ME.includes(state)) mark(scopeOf(i.id), 'me')
    else if (state !== undefined && AT_WORK.includes(state)) mark(scopeOf(i.id), 'agent')
  }
  for (const i of [...radar.view.agentAsks, ...radar.view.now]) mark(scopeOf(i.id), 'me')
  // Work of the person's own in the queue, outside a case: a case's own
  // turn says whether its items are on them.
  const queue = new Set(
    [...radar.view.now, ...radar.view.next, ...radar.view.later, ...radar.view.followUps].map(
      (i) => i.id,
    ),
  )
  for (const i of open) {
    const s = scopeOf(i.id)
    if (s.startsWith('case:')) continue
    if (queue.has(i.id) && waitsOnMe(i)) mark(s, 'me')
    else if (i.stance === 'waiting') mark(s, 'other')
  }

  const count = new Map<ScopeId, number>()
  for (const i of open) {
    const at = new Set<ScopeId>(['all'])
    if (i.project !== undefined) at.add(projectScope(i.project))
    for (const s of at) count.set(s, (count.get(s) ?? 0) + 1)
  }

  const projects = [
    ...new Set([
      ...radar.view.projects,
      ...(radar.projectNames ?? []),
      ...cases.flatMap((c) => (c.project === undefined ? [] : [c.project])),
    ]),
  ].sort((a, b) => a.localeCompare(b))
  const byTitle = (a: CaseView, b: CaseView): number => a.title.localeCompare(b.title)
  const caseRow = (c: CaseView, parent: ScopeId): Scope => ({
    id: caseScope(c),
    title: c.title,
    kind: 'case',
    parent,
    ball: ball.get(caseScope(c)) ?? 'none',
    count: c.open.length,
  })
  return [
    {
      id: 'all',
      title: 'Everything',
      kind: 'all',
      ball: ball.get('all') ?? 'none',
      count: count.get('all') ?? 0,
    },
    ...projects.flatMap((name): Scope[] => {
      const id = projectScope(name)
      return [
        {
          id,
          title: name,
          kind: 'project',
          parent: 'all',
          ball: ball.get(id) ?? 'none',
          count: count.get(id) ?? 0,
        },
        ...cases
          .filter((c) => c.project === name)
          .sort(byTitle)
          .map((c) => caseRow(c, id)),
      ]
    }),
    ...cases
      .filter((c) => c.project === undefined)
      .sort(byTitle)
      .map((c) => caseRow(c, 'all')),
  ]
}

/** Whether something in scope `scope` shows when `chosen` is: everything
 *  shows under everything, a case's under its project. */
export function inScope(scopes: readonly Scope[], scope: ScopeId, chosen: ScopeId): boolean {
  if (chosen === 'all' || scope === chosen) return true
  return scopes.find((s) => s.id === scope)?.parent === chosen
}

/** The chosen scope while it still exists, else everything: a project
 *  renamed or a case closed since it was chosen. */
export const knownScope = (scopes: readonly Scope[], chosen: ScopeId): ScopeId =>
  scopes.some((s) => s.id === chosen) ? chosen : 'all'
