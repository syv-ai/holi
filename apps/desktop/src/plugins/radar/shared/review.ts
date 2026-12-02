/**
 * Where the time went, and what got done (docs/features/radar.md, Time and
 * the week): attention per project from the prompts I gave Claude Code,
 * focus blocks, and meetings; how often I switched; what closed. Pure: the
 * clock comes in.
 *
 * Attention is wall-clock, never summed across sessions: the time from one
 * prompt to the next, whichever repository it was in, counts once, towards
 * the prompt's own project, up to a gap. Five agents running at once in Dash
 * are still one person's hour.
 */
import { projectOf, type RadarConfig } from './projects'
import type { AttentionEvent, RadarState } from './signal'

/** A pause longer than this ends a stretch of work. */
const GAP_MS = 15 * 60_000
/** What a prompt with nothing after it counts for. */
const LONE_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000

export interface ProjectTime {
  project: string
  /** Minutes at work in its repositories and folders. */
  attention: number
  /** Minutes in focus blocks on it. */
  focus: number
  /** Minutes in its meetings. */
  meetings: number
}

export interface Review {
  today: ProjectTime[]
  week: ProjectTime[]
  /** How many times today work moved from one project to another. */
  switchesToday: number
  closedToday: number
  closedWeek: number
  focusWeekMinutes: number
  /** Projects with any time this week. */
  activeProjects: number
}

/** Minutes as people say them: "40 min", "2.5 h". */
export const formatMinutes = (minutes: number): string =>
  minutes < 60 ? `${minutes} min` : `${(minutes / 60).toFixed(1).replace(/\.0$/, '')} h`

/** Midnight today, local time. */
function startOfDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const SCRATCH = /\/Claude\/scratch-workspaces\//
const SCRATCH_NAME = 'Claude app chats'

/** A repository or folder as its project's name, or its own short name. */
function nameOfKey(config: RadarConfig, key: string): string {
  const project =
    key.includes('/') && !key.startsWith('/')
      ? projectOf(config, { repo: key })
      : projectOf(config, { folder: key })
  if (project !== null) return project
  // The Claude app makes a fresh folder for each chat with no folder of its
  // own: one bucket, not a project per chat.
  if (SCRATCH.test(key)) return SCRATCH_NAME
  return key.startsWith('/') ? (key.split('/').pop() ?? key) : key
}

/** Milliseconds at work per project between `from` and `to`.
 *  @public exported for its test */
export function attentionBetween(
  events: readonly AttentionEvent[],
  config: RadarConfig,
  from: number,
  to: number,
): Map<string, number> {
  const out = new Map<string, number>()
  const sorted = events.filter((e) => e.t >= from && e.t < to).sort((a, b) => a.t - b.t)
  sorted.forEach((e, i) => {
    const next = sorted[i + 1]
    const gap = next === undefined ? Infinity : next.t - e.t
    const ms = gap <= GAP_MS ? gap : Math.min(LONE_MS, Math.max(0, to - e.t))
    const name = nameOfKey(config, e.k)
    out.set(name, (out.get(name) ?? 0) + ms)
  })
  return out
}

/** How many times work moved between projects, counting only moves within a
 *  stretch (a return after lunch is not a switch).
 *  @public exported for its test */
export function switchesBetween(
  events: readonly AttentionEvent[],
  config: RadarConfig,
  from: number,
  to: number,
): number {
  const sorted = events.filter((e) => e.t >= from && e.t < to).sort((a, b) => a.t - b.t)
  let n = 0
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!
    const b = sorted[i]!
    if (b.t - a.t <= GAP_MS && nameOfKey(config, a.k) !== nameOfKey(config, b.k)) n++
  }
  return n
}

function table(state: RadarState, config: RadarConfig, from: number, to: number): ProjectTime[] {
  const rows = new Map<string, ProjectTime>()
  const row = (project: string) => {
    const r = rows.get(project) ?? { project, attention: 0, focus: 0, meetings: 0 }
    rows.set(project, r)
    return r
  }
  for (const [project, ms] of attentionBetween(state.attention, config, from, to)) {
    row(project).attention += Math.round(ms / 60_000)
  }
  for (const f of state.focusLog) {
    const start = Math.max(from, Date.parse(f.start))
    const end = Math.min(to, Date.parse(f.end))
    if (end > start) row(f.project ?? f.title).focus += Math.round((end - start) / 60_000)
  }
  for (const m of state.meetings) {
    const start = Math.max(from, Date.parse(m.start))
    const end = Math.min(to, Date.parse(m.end))
    if (end <= start) continue
    row(projectOf(config, { title: m.title }) ?? 'Other meetings').meetings += Math.round(
      (end - start) / 60_000,
    )
  }
  const total = (r: ProjectTime) => Math.max(r.attention, r.focus) + r.meetings
  return [...rows.values()].filter((r) => total(r) > 0).sort((a, b) => total(b) - total(a))
}

export function review(state: RadarState, config: RadarConfig, now: number): Review {
  const today = startOfDay(now)
  const weekAgo = now - 7 * DAY_MS
  const week = table(state, config, weekAgo, now)
  return {
    today: table(state, config, today, now),
    week,
    switchesToday: switchesBetween(state.attention, config, today, now),
    closedToday: state.closed.filter((c) => Date.parse(c.at) >= today).length,
    closedWeek: state.closed.filter((c) => Date.parse(c.at) >= weekAgo).length,
    focusWeekMinutes: state.focusLog
      .filter((f) => Date.parse(f.end) >= weekAgo)
      .reduce((sum, f) => sum + Math.round((Date.parse(f.end) - Date.parse(f.start)) / 60_000), 0),
    activeProjects: week.filter((r) => r.project !== 'Other meetings').length,
  }
}
