/**
 * Dash (docs/features/radar.md, Sources): each task Dash runs, from
 * `dashctl tasks list`, which prints them as JSON. A task waiting for me, in
 * error or needing trust is stopped work; one an agent is working on is work
 * I wait on; an idle one is in flight. An archived task is not listed, so it
 * goes by itself. With no `dashctl` on this machine the source is off.
 *
 * The first call from outside Dash may raise Dash's own prompt to let an
 * outside agent in; until the person allows it, the sweep fails and says so.
 */
import type { DashState, Signal } from '../../shared/signal'
import { MINUTE, why, type Collector } from './types'

export interface DashTask {
  id: string
  projectId: string
  name: string
  branch: string
  path: string
  state: DashState
  detail?: string
  archived: boolean
  createdAt: string
}

interface DashProject {
  id: string
  name?: string
  path?: string
}

/** Runs `dashctl` with `args`, resolving to its stdout; null when there is
 *  no `dashctl` here. Rejects with its stderr when it refuses. */
export type RunDashctl = (args: readonly string[]) => Promise<string | null>

const STATE: Record<DashState, Pick<Signal, 'stuck' | 'waiting' | 'detail'>> = {
  waiting: { stuck: true, detail: 'Waiting for you in Dash' },
  error: { stuck: true, detail: 'Stopped with an error in Dash' },
  'needs-trust': { stuck: true, detail: 'Open it in Dash to trust its folder' },
  working: { waiting: true, detail: 'An agent is working on it in Dash' },
  idle: { detail: 'Idle in Dash' },
  stopped: { detail: 'Stopped in Dash' },
}

export function isTask(raw: unknown): raw is DashTask {
  const t = raw as Partial<DashTask> | null
  return (
    typeof t?.id === 'string' &&
    typeof t.name === 'string' &&
    typeof t.state === 'string' &&
    t.state in STATE
  )
}

/** A folder's GitHub repository (`git remote get-url origin`), or null. */
export type RepoOf = (path: string) => Promise<string | null>

export function dashCollector(run: RunDashctl, repoOf?: RepoOf): Collector {
  /** Each project folder's repository, asked once. */
  const repos = new Map<string, Promise<string | null>>()
  const repoFor = (path: string): Promise<string | null> => {
    if (repoOf === undefined) return Promise.resolve(null)
    let r = repos.get(path)
    if (r === undefined) {
      r = repoOf(path).catch(() => null)
      repos.set(path, r)
    }
    return r
  }
  return {
    source: 'dash',
    everyMs: 2 * MINUTE,
    async sweep({ now, previous }) {
      try {
        const out = await run(['tasks', 'list'])
        if (out === null) return { ok: false, off: 'Dash is not installed on this machine' }
        const raw: unknown = JSON.parse(out)
        if (!Array.isArray(raw)) return { ok: false, error: 'dashctl answered something else' }
        const names = new Map<string, string>()
        /** The repository of each project, so a task is one item with its
         *  pull request and belongs to the repository's project. */
        const projectRepo = new Map<string, string>()
        try {
          const projects: unknown = JSON.parse((await run(['projects', 'list'])) ?? '[]')
          if (Array.isArray(projects)) {
            for (const p of projects as DashProject[]) {
              if (typeof p?.id === 'string' && typeof p.name === 'string') names.set(p.id, p.name)
              if (typeof p?.id === 'string' && typeof p.path === 'string') {
                const repo = await repoFor(p.path)
                if (repo !== null) projectRepo.set(p.id, repo)
              }
            }
          }
        } catch {
          // Without project names the tasks still stand.
        }
        const at = new Date(now).toISOString()
        const signals = raw
          .filter(isTask)
          .filter((t) => !t.archived)
          .map((t): Signal => {
            const project = names.get(t.projectId)
            const state = STATE[t.state]
            const version = `${t.state}|${t.detail ?? ''}`
            const before = previous.find((p) => p.id === `dash:${t.id}` && p.version === version)
            return {
              id: `dash:${t.id}`,
              source: 'dash',
              kind: 'dash-task',
              title: project === undefined ? t.name : `${t.name} (${project})`,
              // Since it came into this state, which the first sweep to see
              // it in it answers: Dash says when a task began, not when it
              // stopped.
              at: before?.at ?? (t.state === 'idle' || t.state === 'stopped' ? t.createdAt : at),
              version,
              dashState: t.state,
              ...state,
              ...(t.detail !== undefined && t.state === 'waiting'
                ? { detail: `Waiting for you in Dash: ${t.detail}` }
                : {}),
              ...(t.branch === '' ? {} : { branch: t.branch }),
              ...(projectRepo.has(t.projectId) ? { repo: projectRepo.get(t.projectId)! } : {}),
            }
          })
        return { ok: true, signals }
      } catch (e) {
        return { ok: false, error: `dashctl: ${why(e)}` }
      }
    },
  }
}
