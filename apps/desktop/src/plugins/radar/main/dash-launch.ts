/**
 * Work on an item in Dash (docs/features/radar.md, Work on it): a Dash task
 * in the Dash project whose folder is the item's repository, started with
 * Radar's brief, on the item's own branch when it has one (a pull request,
 * a review, a branch, fetched first when this machine does not have it, as
 * for a pull request from a fork), else on a new branch, linked to the issue
 * when it is one. A Dash task already on the list is opened instead. Dash comes to the
 * front with the task open; its own prompts (trust, permissions) stay its.
 *
 * Done on a Dash task in Radar archives it in Dash, and bringing it back
 * restores it there, so the two never disagree; archiving keeps the task, so
 * nothing is lost.
 */
import { briefOf } from '../shared/brief'
import type { Item } from '../shared/rank'
import type { DashState } from '../shared/signal'
import { isTask, type RunDashctl } from './collectors/dash'
import { githubRepo } from './collectors/sessions'

export interface DashLaunchDeps {
  run: RunDashctl
  git(cwd: string, args: string[]): Promise<string>
  /** The repositories the projects file names for a Radar project. */
  reposOf(project: string): Promise<string[]>
}

/** A Dash project as the person picks it. */
export interface DashProjectChoice {
  id: string
  name: string
}

/** A task Dash has open, as the person picks it to send an item to. */
export interface DashTaskChoice {
  id: string
  name: string
  /** Its Dash project's name, when Dash says it. */
  project?: string
  state: DashState
}

/** Why Dash cannot take it, in words for the person. */
export class DashRefusal extends Error {}

interface Project {
  id: string
  name?: string
  path?: string
}

const json = (out: string | null): unknown => {
  if (out === null) throw new DashRefusal('Dash is not installed on this machine.')
  try {
    return JSON.parse(out)
  } catch {
    throw new DashRefusal('Dash answered something Radar cannot read.')
  }
}

/** A command whose output Radar does not read, checked only for Dash being
 *  there; a refusal rejects in `run`. */
const installed = (out: string | null): void => {
  if (out === null) throw new DashRefusal('Dash is not installed on this machine.')
}

/** The task's id in what `tasks create` printed, wherever Dash put it. */
function taskIdOf(raw: unknown): string | null {
  const r = raw as { id?: unknown; task?: { id?: unknown } } | null
  if (typeof r?.task?.id === 'string') return r.task.id
  return typeof r?.id === 'string' ? r.id : null
}

/** The Dash task id behind a Dash item (`dash:<id>`). */
const dashTaskId = (item: Item): string => item.signalId.replace(/^dash:/, '')

/** Whether a worktree of the repository at `folder` has `branch` checked out. */
async function checkedOut(deps: DashLaunchDeps, folder: string, branch: string): Promise<boolean> {
  const list = await deps.git(folder, ['worktree', 'list', '--porcelain']).catch(() => '')
  return list.split('\n').includes(`branch refs/heads/${branch}`)
}

/** Whether the repository at `folder` has `branch` as a branch of its own. */
async function hasBranch(deps: DashLaunchDeps, folder: string, branch: string): Promise<boolean> {
  return deps.git(folder, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
    () => true,
    () => false,
  )
}

/**
 * Make `branch` a branch of the repository at `folder`, which Dash needs to
 * start a task on it. A pull request's is fetched from GitHub's own ref for
 * it (`pull/<n>/head`), which holds its commits even when it comes from a
 * fork; any other from origin. Throws, in words, when neither has it.
 */
async function fetchBranch(
  deps: DashLaunchDeps,
  folder: string,
  branch: string,
  pull: string | undefined,
): Promise<void> {
  const from = pull === undefined ? branch : `pull/${pull}/head`
  try {
    await deps.git(folder, ['fetch', 'origin', `${from}:refs/heads/${branch}`])
  } catch (e) {
    throw new DashRefusal(
      `The branch ${branch} is not on this machine, and fetching it failed: ${(e as Error).message}`,
    )
  }
}

/** The pull request's number, from its address. */
const pullOf = (item: Item): string | undefined =>
  /github\.com\/[^/]+\/[^/]+\/pull\/(\d+)/.exec(item.url ?? '')?.[1]

export function dashLauncher(deps: DashLaunchDeps) {
  /** Dash's projects, each with its folder's GitHub repository when it has one. */
  async function listProjects(): Promise<
    (DashProjectChoice & { repo: string | null; path?: string })[]
  > {
    const raw = json(await deps.run(['projects', 'list']))
    const projects = (Array.isArray(raw) ? raw : []) as Project[]
    const out: (DashProjectChoice & { repo: string | null; path?: string })[] = []
    for (const p of projects) {
      if (typeof p?.id !== 'string') continue
      const url =
        typeof p.path === 'string'
          ? await deps.git(p.path, ['remote', 'get-url', 'origin']).catch(() => '')
          : ''
      out.push({
        id: p.id,
        name: p.name ?? p.path?.split('/').at(-1) ?? p.id,
        repo: githubRepo(url)?.toLowerCase() ?? null,
        ...(typeof p.path === 'string' ? { path: p.path } : {}),
      })
    }
    return out
  }

  /** The Dash project an item belongs in: the one on its repository, else
   *  the one on a repository its Radar project names; null when none is. */
  async function suggestFor(
    item: Item,
    projects: readonly (DashProjectChoice & { repo: string | null })[],
  ): Promise<string | null> {
    const repos =
      item.repo !== undefined
        ? [item.repo]
        : item.project !== undefined
          ? await deps.reposOf(item.project)
          : []
    for (const repo of repos) {
      const hit = projects.find((p) => p.repo === repo.toLowerCase())
      if (hit !== undefined) return hit.id
    }
    return null
  }

  /** The tasks Dash has open, those of the Dash project `first` first. */
  async function listTasks(first: string | null = null): Promise<DashTaskChoice[]> {
    const raw = json(await deps.run(['tasks', 'list']))
    const projects = await listProjects()
    const open = (Array.isArray(raw) ? raw : []).filter(isTask).filter((t) => !t.archived)
    return [
      ...open.filter((t) => t.projectId === first),
      ...open.filter((t) => t.projectId !== first),
    ].map((t) => {
      const project = projects.find((p) => p.id === t.projectId)?.name
      return {
        id: t.id,
        name: t.name,
        ...(project === undefined ? {} : { project }),
        state: t.state,
      }
    })
  }

  return {
    /** Bring Dash forward on one of its tasks. */
    async open(taskId: string): Promise<void> {
      installed(await deps.run(['tasks', 'open', taskId]))
    },

    tasks: (): Promise<DashTaskChoice[]> => listTasks(),

    /** The Radar projects, of `projects`, that map to a Dash project: one
     *  of the repositories the projects file names for it is a Dash
     *  project's folder's, as Send finds the Dash project it starts in. */
    async mapped(projects: readonly string[]): Promise<Set<string>> {
      const dash = await listProjects()
      const out = new Set<string>()
      for (const project of projects) {
        const repos = await deps.reposOf(project)
        if (repos.some((r) => dash.some((d) => d.repo === r.toLowerCase()))) out.add(project)
      }
      return out
    },

    /** Say `text` to a Dash task as its session's next turn, from Radar.
     *  Sent once: Dash warns that a message sent twice is a turn taken
     *  twice, so a failure is never retried here. */
    async tell(taskId: string, text: string): Promise<void> {
      installed(
        await deps.run([
          'tasks',
          'message',
          taskId,
          '--text',
          text,
          '--from',
          'Radar',
          '--no-reply',
        ]),
      )
    },

    /** Archive a Dash task: the one behind a Dash item on Done, or an
     *  item's own when its work went elsewhere. */
    async archive(taskId: string): Promise<void> {
      installed(await deps.run(['tasks', 'archive', taskId]))
    },

    /** Bring an archived Dash task back to Dash's list; one still there is
     *  left as it is (it was closed in Radar before Done reached Dash). True
     *  when it was archived and this brought it back. */
    async restore(itemId: string): Promise<boolean> {
      const id = itemId.replace(/^dash:/, '')
      const task = json(await deps.run(['tasks', 'get', id])) as { archived?: unknown } | null
      if (task?.archived !== true) return false
      installed(await deps.run(['tasks', 'restore', id]))
      return true
    },

    /** Dash's projects to choose from for `item`, the one it belongs in
     *  first (`suggested`), and the tasks already open that it could go to
     *  instead, that project's first. */
    async choices(item: Item): Promise<{
      projects: DashProjectChoice[]
      suggested: string | null
      tasks: DashTaskChoice[]
    }> {
      const projects = await listProjects()
      const suggested = await suggestFor(item, projects)
      const ordered = [
        ...projects.filter((p) => p.id === suggested),
        ...projects.filter((p) => p.id !== suggested).sort((a, b) => a.name.localeCompare(b.name)),
      ]
      return {
        projects: ordered.map(({ id, name }) => ({ id, name })),
        suggested,
        tasks: await listTasks(suggested),
      }
    },

    /** Start or open the item's Dash task, and bring Dash forward on it: in
     *  `chosen` when the person picked a Dash project, else the one it
     *  belongs in; told `prompt` when the person wrote one, else the brief. */
    async start(
      item: Item,
      chosen?: string,
      prompt?: string,
    ): Promise<{ taskId: string; created: boolean }> {
      if (item.kind === 'dash-task') {
        const taskId = dashTaskId(item)
        await deps.run(['tasks', 'open', taskId])
        return { taskId, created: false }
      }
      const projects = await listProjects()
      const project = chosen ?? (await suggestFor(item, projects))
      if (project === null) {
        throw new DashRefusal(
          item.repo === undefined
            ? 'Radar does not know which Dash project this belongs in. Pick one under Start a Dash task.'
            : `No Dash project is open on ${item.repo}. Add its folder in Dash, or pick a project under Start a Dash task.`,
        )
      }
      // The item's own branch when it has one; a new one for anything else.
      // A branch checked out in another worktree (a Claude Code session's)
      // cannot have a second, so the task gets a new branch made from it.
      const folder = projects.find((p) => p.id === project)?.path
      // A pull request from a fork, or a branch never fetched, is not here
      // yet: Dash cannot start on a branch the folder does not have.
      const fetched =
        item.branch !== undefined &&
        folder !== undefined &&
        !(await hasBranch(deps, folder, item.branch))
      if (fetched) await fetchBranch(deps, folder!, item.branch!, pullOf(item))
      const busy =
        item.branch !== undefined &&
        folder !== undefined &&
        (await checkedOut(deps, folder, item.branch))
      const where =
        item.branch !== undefined
          ? busy
            ? ['--base-ref', item.branch]
            : ['--kind', 'existing-branch', '--branch', item.branch]
          : item.kind === 'issue' && item.url !== undefined
            ? ['--issue', item.url]
            : []
      const told = prompt ?? briefOf(item)
      const created = await deps.run([
        'tasks',
        'create',
        '--project',
        project,
        '--name',
        item.title.slice(0, 80),
        '--prompt',
        busy
          ? `${told}\n\nThe branch ${item.branch} is checked out in another worktree, so you are on a new branch made from it. Bring the work back to ${item.branch} only when I say so.`
          : fetched
            ? `${told}\n\nThe branch ${item.branch} was fetched from the pull request for this task; it may come from someone else's fork. Push nothing unless I say so.`
            : told,
        ...where,
      ])
      const taskId = taskIdOf(json(created))
      if (taskId === null) throw new DashRefusal('Dash made the task but did not say its id.')
      await deps.run(['tasks', 'open', taskId]).catch(() => null)
      return { taskId, created: true }
    },
  }
}
