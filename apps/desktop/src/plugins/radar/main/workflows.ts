/**
 * Radar's workflows on this machine (docs/features/radar.md, Workflows):
 * what Radar sees of each item's work (its Dash task, its pull request, the
 * dev preview, the review's verdict), the steps moved on after each sweep,
 * and the internal steps started, each once, only for work that went to its
 * Dash task through Radar. When in doubt, nothing is done.
 *
 * GitHub is reached with the token Holi signed in with, as the GitHub
 * source does (`collectors/github.ts`); Dash with `dashctl`. Anything
 * outward (opening a pull request, merging) is the person's click, through
 * `radar.act`; nothing here does it by itself.
 *
 * No `electron` import: this runs under plain Node in the tests.
 */
import type { JsonFileStore } from '../../../main/plugin-api'
import type { Item, RankFlows } from '../shared/rank'
import { isDefaultBranch, type RadarState } from '../shared/signal'
import {
  advance,
  backendsOf,
  branchTaskOf,
  flowStateOf,
  guessed,
  guessWorkflow,
  initial,
  previewOf,
  previewTaskOf,
  readVerdict,
  reviewBrief,
  reviewNonce,
  stepView,
  workflowFor,
  type Evidence,
  type FlowView,
  type WorkflowState,
} from '../shared/workflow'
import type { RunDashctl } from './collectors/dash'
import { FlowRefusal } from './flow-refusal'
import type { PortProbe } from './ports'
import { startNeeded } from './preview'

const ENDPOINT = 'https://api.github.com/graphql'

/** How much of a Dash task's terminal is read for the review's verdict. */
const OUTPUT_LINES = 400

/** The most branches asked of GitHub in one pass. */
const MAX_LOOKUPS = 40

export interface FlowWorldDeps {
  run: RunDashctl
  git(cwd: string, args: string[]): Promise<string>
  token(): string | null
  fetch: typeof fetch
}

type Pr = NonNullable<Evidence['pr']>
type Service = NonNullable<Evidence['services']>[number]

interface PrNode {
  number: number
  url: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  headRefOid?: string
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  reviewRequests: { totalCount: number } | null
  author: { login: string } | null
  mergedBy?: { login: string } | null
  headRepositoryOwner: { login: string } | null
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const PR_NODE = `number url state isDraft mergeable headRefOid reviewDecision
  reviewRequests(first: 1) { totalCount }
  author { login }
  mergedBy { login }
  headRepositoryOwner { login }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`

function checksOf(node: Pick<PrNode, 'commits'>): Pr['checks'] {
  const state = node.commits.nodes[0]?.commit.statusCheckRollup?.state
  if (state === 'SUCCESS') return 'passing'
  if (state === 'FAILURE' || state === 'ERROR') return 'failing'
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending'
  return undefined
}

const same = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase()

function prOf(node: PrNode, viewer: string | undefined): Pr {
  const checks = checksOf(node)
  const author = node.author?.login
  const mergedBy = node.mergedBy?.login
  return {
    url: node.url,
    number: node.number,
    state: node.state === 'OPEN' ? 'open' : node.state === 'MERGED' ? 'merged' : 'closed',
    ...(node.isDraft ? { draft: true } : {}),
    ...((node.reviewRequests?.totalCount ?? 0) > 0 ? { reviewRequested: true } : {}),
    ...(node.reviewDecision === 'APPROVED' ? { approved: true } : {}),
    ...(node.reviewDecision === 'CHANGES_REQUESTED' ? { changesRequested: true } : {}),
    ...(checks === undefined ? {} : { checks }),
    ...(node.mergeable === 'CONFLICTING' ? { conflicting: true } : {}),
    ...(author === undefined ? {} : { author }),
    mine: same(author, viewer),
    ...(mergedBy === undefined ? {} : { mergedBy }),
    ...(node.headRefOid === undefined ? {} : { headOid: node.headRefOid }),
  }
}

const json = (out: string | null): unknown => {
  if (out === null) throw new FlowRefusal('Dash is not installed on this machine.')
  try {
    return JSON.parse(out)
  } catch {
    throw new FlowRefusal('Dash answered something Radar cannot read.')
  }
}

/** Where an item's pull request is looked up: by its number (the item is
 *  the pull request, or the Merge step follows one), or by the branch its
 *  work is on, where only one from the repository's own owner counts (a
 *  fork's pull request on a branch of the same name is somebody else's). */
export type PrRef =
  { key: string; repo: string; number: number } | { key: string; repo: string; branch: string }

/** What Radar reads and does outside its state for the workflows. */
export function flowWorld(deps: FlowWorldDeps) {
  /** A GraphQL answer. `partial`: what GitHub could answer, when it could
   *  answer some (one repository unreadable leaves the others). */
  async function graphql<T>(
    query: string,
    variables: Record<string, unknown>,
    partial = false,
  ): Promise<T> {
    const token = deps.token()
    if (token === null) throw new FlowRefusal('Not signed in to GitHub.')
    const res = await deps.fetch(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new FlowRefusal(`GitHub answered ${res.status}`)
    const answer = (await res.json()) as { data?: T | null; errors?: { message: string }[] }
    const failed = answer.errors !== undefined && answer.errors.length > 0
    if (answer.data !== undefined && answer.data !== null && (partial || !failed)) {
      return answer.data
    }
    if (failed) throw new FlowRefusal(answer.errors![0]!.message)
    throw new FlowRefusal('GitHub answered nothing')
  }

  /** The task's worktree, or undefined when Dash does not say. */
  async function taskPath(task: string): Promise<string | undefined> {
    const got = json(await deps.run(['tasks', 'get', task])) as { path?: unknown } | null
    return typeof got?.path === 'string' ? got.path : undefined
  }

  return {
    /** The pull request of each item: by number, or on its branch (an open
     *  one first, else the newest), from the repository's own owner; none
     *  when it has none or it could not be read. One request. */
    async prs(refs: readonly PrRef[]): Promise<Map<string, Pr>> {
      const out = new Map<string, Pr>()
      const asked = refs.slice(0, MAX_LOOKUPS)
      if (asked.length === 0 || deps.token() === null) return out
      const vars: Record<string, string | number> = {}
      const decls: string[] = []
      const parts = asked.map((r, n) => {
        const [owner = '', name = ''] = r.repo.split('/')
        vars[`o${n}`] = owner
        vars[`n${n}`] = name
        if ('number' in r) {
          vars[`p${n}`] = r.number
          decls.push(`$o${n}: String!, $n${n}: String!, $p${n}: Int!`)
          return `r${n}: repository(owner: $o${n}, name: $n${n}) { pullRequest(number: $p${n}) { ${PR_NODE} } }`
        }
        vars[`b${n}`] = r.branch
        decls.push(`$o${n}: String!, $n${n}: String!, $b${n}: String!`)
        return `r${n}: repository(owner: $o${n}, name: $n${n}) { pullRequests(headRefName: $b${n}, first: 5, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { ${PR_NODE} } } }`
      })
      type Repo = { pullRequest?: PrNode | null; pullRequests?: { nodes: PrNode[] } } | null
      const data = await graphql<Record<string, Repo> & { viewer?: { login: string } }>(
        `query(${decls.join(', ')}) { viewer { login } ${parts.join('\n')} }`,
        vars,
        true,
      )
      const viewer = data.viewer?.login
      asked.forEach((r, n) => {
        const repo = data[`r${n}`]
        if (repo === null || repo === undefined) return
        if ('number' in r) {
          if (repo.pullRequest != null) out.set(r.key, prOf(repo.pullRequest, viewer))
          return
        }
        const owner = r.repo.split('/')[0]
        const nodes = (repo.pullRequests?.nodes ?? []).filter((p) =>
          same(p.headRepositoryOwner?.login, owner),
        )
        const pick = nodes.find((p) => p.state === 'OPEN') ?? nodes[0]
        if (pick !== undefined) out.set(r.key, prOf(pick, viewer))
      })
      return out
    },

    /** Merge a pull request the repository's default way, at the commit the
     *  person saw (`expectedHeadOid`: anything pushed since is not merged
     *  unseen). Refused unless it is the person's own, open, ready, its
     *  checks not failing or running, no changes requested, no conflict. */
    async merge(url: string, expectedHeadOid: string): Promise<void> {
      const data = await graphql<{
        viewer: { login: string }
        resource:
          | (Pick<
              PrNode,
              'state' | 'isDraft' | 'commits' | 'reviewDecision' | 'author' | 'headRefOid'
            > & {
              id: string
              mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
              repository: { viewerDefaultMergeMethod: string }
            })
          | null
      }>(
        `
          query ($url: URI!) {
            viewer {
              login
            }
            resource(url: $url) {
              ... on PullRequest {
                id
                state
                isDraft
                mergeable
                headRefOid
                reviewDecision
                author {
                  login
                }
                commits(last: 1) {
                  nodes {
                    commit {
                      statusCheckRollup {
                        state
                      }
                    }
                  }
                }
                repository {
                  viewerDefaultMergeMethod
                }
              }
            }
          }
        `,
        { url },
      )
      const pr = data.resource
      if (pr === null || typeof pr.id !== 'string') {
        throw new FlowRefusal('GitHub has no pull request there.')
      }
      if (pr.state !== 'OPEN')
        throw new FlowRefusal(`The pull request is ${pr.state.toLowerCase()}.`)
      if (!same(pr.author?.login, data.viewer.login)) {
        throw new FlowRefusal('It is not your pull request: its author merges it.')
      }
      if (pr.isDraft) throw new FlowRefusal('The pull request is a draft: mark it ready first.')
      const checks = checksOf(pr)
      if (checks === 'failing') throw new FlowRefusal('Its checks fail: fix them first.')
      if (checks === 'pending') throw new FlowRefusal('Its checks are still running.')
      if (pr.reviewDecision === 'CHANGES_REQUESTED') {
        throw new FlowRefusal('A reviewer requested changes.')
      }
      if (pr.mergeable === 'CONFLICTING') throw new FlowRefusal('It has merge conflicts.')
      if (pr.headRefOid !== expectedHeadOid) {
        throw new FlowRefusal('New commits were pushed since Radar read it: look at it again.')
      }
      await graphql(
        `
          mutation ($id: ID!, $method: PullRequestMergeMethod!, $oid: GitObjectID!) {
            mergePullRequest(
              input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $oid }
            ) {
              pullRequest {
                state
              }
            }
          }
        `,
        { id: pr.id, method: pr.repository.viewerDefaultMergeMethod, oid: expectedHeadOid },
      )
    },

    /** The task's services that run (`.dash/ports.json`). */
    async services(task: string): Promise<Service[]> {
      const raw = json(await deps.run(['services', 'list', '--task-id', task]))
      const list = (Array.isArray(raw) ? raw : []) as {
        label?: unknown
        hostPort?: unknown
        url?: unknown
        hasRunCommand?: unknown
        running?: unknown
        liveness?: unknown
      }[]
      return list
        .filter((s) => typeof s?.label === 'string' && s.hasRunCommand === true)
        .map((s) => ({
          label: s.label as string,
          ...(typeof s.hostPort === 'number' ? { port: s.hostPort } : {}),
          ...(typeof s.url === 'string' ? { url: s.url } : {}),
          // Whether Dash runs it, and whether its port answers: apart, since
          // a port that answers while Dash does not run it is somebody
          // else's (another worktree's dev server left running).
          running: s.running === true,
          live: s.liveness === 'up',
        }))
    },

    /** The last `lines` lines a service's Dash terminal tab shows. Dash
     *  refuses one it does not run. */
    async serviceOutput(task: string, label: string, lines: number): Promise<string> {
      const out = await deps.run([
        'services',
        'output',
        label,
        '--task-id',
        task,
        '--lines',
        String(lines),
      ])
      if (out === null) throw new FlowRefusal('Dash is not installed on this machine.')
      return out
    },

    taskPath,

    /** Start one of the task's services, in a Dash terminal tab. */
    async startService(task: string, label: string): Promise<void> {
      const raw = json(
        await deps.run(['services', 'start', '--task-id', task, '--label', label]),
      ) as { ok?: unknown; reason?: unknown } | null
      if (raw?.ok === false) {
        throw new FlowRefusal(
          typeof raw.reason === 'string' ? raw.reason : `Dash could not start ${label}.`,
        )
      }
    },

    /** Whether the task's worktree holds work: uncommitted changes, or
     *  commits its default branch has not. Undefined when unreadable. */
    async changes(task: string): Promise<boolean | undefined> {
      try {
        const path = await taskPath(task)
        if (path === undefined) return undefined
        const dirty = (await deps.git(path, ['status', '--porcelain'])).trim() !== ''
        if (dirty) return true
        const ahead = await deps
          .git(path, ['rev-list', '--count', 'HEAD', '^origin/HEAD'])
          .catch(() => deps.git(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes']))
        return Number(ahead.trim()) > 0
      } catch {
        return undefined
      }
    },

    /** What the task's terminal shows, its last lines. */
    async output(task: string): Promise<string> {
      const out = await deps.run([
        'tasks',
        'output',
        '--task-id',
        task,
        '--lines',
        String(OUTPUT_LINES),
      ])
      if (out === null) throw new FlowRefusal('Dash is not installed on this machine.')
      return out
    },

    /** Say `text` to a Dash task as its next turn, from Radar, wanting its
     *  answer. Sent once: a message sent twice is a turn taken twice. */
    async ask(task: string, text: string): Promise<void> {
      json(
        await deps.run(['tasks', 'message', '--task-id', task, '--text', text, '--from', 'Radar']),
      )
    },
  }
}

export type FlowWorld = ReturnType<typeof flowWorld>

/** The Dash task an item's work is in, as Radar sees it now. */
function dashOf(item: Item, state: RadarState, entered: string | undefined): Evidence['dash'] {
  const question = item.dash?.question
  if (item.kind === 'dash-task' && item.source === 'dash') {
    // A task of its own: the person's session, never sent through Radar.
    const asks = /^Waiting for you in Dash: (.+)$/s.exec(item.detail ?? '')?.[1]
    return {
      task: item.signalId.replace(/^dash:/, ''),
      state: item.dashState ?? 'idle',
      ...(asks === undefined ? {} : { question: asks }),
    }
  }
  const d = item.dash
  if (d === undefined) return undefined
  // Started for this step by Radar, and Dash read since: its turn ran.
  const link = state.dashLinks[item.id]
  const read = state.health.dash?.ok
  const worked =
    link !== undefined &&
    read !== undefined &&
    Date.parse(read) > Date.parse(link.at) &&
    (entered === undefined || Date.parse(link.at) >= Date.parse(entered))
  const sent = link !== undefined && link.task === d.task
  if (d.state === 'finished') return { task: d.task, state: 'stopped', archived: true }
  return {
    task: d.task,
    state: d.state,
    ...(worked ? { worked: true } : {}),
    ...(sent ? { sent: true } : {}),
    ...(question === undefined ? {} : { question }),
  }
}

/** The Dash task on a pull request item's own branch, when the item has no
 *  Dash task of its own (none linked, or its linked one archived): for its
 *  preview only (`branchTaskOf`). Dash lists no archived task. */
function branchTaskFor(item: Item, state: RadarState, dash: Evidence['dash']): string | undefined {
  if (dash !== undefined && dash.archived !== true) return undefined
  const tasks = (state.signals.dash ?? [])
    .filter((s) => s.kind === 'dash-task')
    .map((s) => ({
      task: s.id.replace(/^dash:/, ''),
      ...(s.branch === undefined ? {} : { branch: s.branch }),
      ...(s.repo === undefined ? {} : { repo: s.repo }),
    }))
  return branchTaskOf(item, tasks)
}

/** A pull request's repository and number, from its address. */
function prAt(url: string | undefined): { repo: string; number: number } | null {
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url ?? '')
  return m === null ? null : { repo: m[1]!, number: Number(m[2]) }
}

/** Where an item's pull request is looked up: the item's own when it is a
 *  pull request (or a review of one), the one its Merge step follows, else
 *  the branch its work is on, its own or its Dash task's. */
function refOf(item: Item, state: RadarState, w: WorkflowState | undefined): PrRef | null {
  const task =
    item.dash === undefined
      ? undefined
      : state.signals.dash?.find((s) => s.id === `dash:${item.dash!.task}`)
  if (item.kind === 'pull-request' || item.kind === 'review') {
    const own = prAt(item.url)
    return own === null ? null : { key: item.id, ...own }
  }
  const repo = item.repo ?? task?.repo
  if (repo === undefined) return null
  if (w?.pr !== undefined) return { key: item.id, repo, number: w.pr }
  const branch = item.branch ?? task?.branch
  if (branch === undefined || isDefaultBranch(branch)) return null
  return { key: item.id, repo, branch }
}

/** When the item came to the step it is at. */
const enteredAt = (w: WorkflowState): string | undefined => w.history.at(-1)?.at

/** The workflow state an item follows now, as stored. */
const stateOf = (item: Item, state: RadarState): WorkflowState | undefined =>
  flowStateOf(item, state.workflows[item.id])

/** The workflow an item follows: the person's choice, else its default. */
const workflowOf = (item: Item, state: RadarState) =>
  stateOf(item, state)?.workflow ?? workflowFor(item)

export interface FlowsDeps {
  store: JsonFileStore<RadarState>
  world: FlowWorld
  /** Who holds a port on this machine, so the preview is never started on
   *  a port somebody else holds (`ports.ts`). */
  ports: PortProbe
  now(): number
  /** The Radar projects, of those given, that map to a Dash project (the
   *  one Send would start the work in): only work in one is guessed to be
   *  code work. Without it nothing is guessed. */
  dashProjects?(projects: readonly string[]): Promise<ReadonlySet<string>>
  /** Close an item whose work is finished (merged, and in phase 1 so
   *  deployed) as Radar's own close, its Dash task `task` archived first
   *  when given. `left` is the Dash task on the work's branch that is not
   *  the item's own and so stays open. Throws when it could not, nothing
   *  closed. */
  finish(item: Item, task: string | undefined, left?: string): Promise<void>
  log(message: string): void
}

/** Something Radar starts itself, once, for an item. */
interface Start {
  item: Item
  what: 'review' | 'preview'
  state: WorkflowState
  evidence: Evidence
}

/** The note an item's step gets when what Radar did for it failed. */
function withNote(
  s: RadarState,
  id: string,
  step: WorkflowState['step'],
  text: string,
  at: string,
): RadarState {
  const w = s.workflows[id]
  if (w === undefined || w.step !== step) return s
  return {
    ...s,
    workflows: { ...s.workflows, [id]: { ...w, note: { step, text, at, ok: false } } },
  }
}

/** How long Radar trusts what it read of which projects map to Dash. */
const MAPPED_MS = 10 * 60_000

/** Another item's workflow that started the review on `task` already: its
 *  start, which the item takes over rather than telling the task twice. */
function reviewOnTask(
  workflows: Readonly<Record<string, WorkflowState>>,
  id: string,
  task: string,
): string | undefined {
  for (const [other, w] of Object.entries(workflows)) {
    if (other !== id && w.task === task && w.started?.review !== undefined) return w.started.review
  }
  return undefined
}

export function createFlows(deps: FlowsDeps) {
  /** What the last pass read for each item, past its Dash task's state
   *  (which the state itself has). */
  const seen = new Map<string, Evidence>()
  let running: Promise<boolean> | null = null

  const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))

  /** Which Radar projects map to a Dash project, as last read. */
  const mapped = new Map<string, { ok: boolean; at: number }>()

  /** Those of `projects` that map to a Dash project, read again when what
   *  was read is old. Unreadable (Dash not there) is none. */
  async function mappedOf(projects: readonly string[]): Promise<Set<string>> {
    const now = deps.now()
    const old = projects.filter((p) => {
      const was = mapped.get(p)
      return was === undefined || now - was.at >= MAPPED_MS
    })
    if (old.length > 0 && deps.dashProjects !== undefined) {
      try {
        const got = await deps.dashProjects(old)
        for (const p of old) mapped.set(p, { ok: got.has(p), at: now })
      } catch (e) {
        deps.log(`Radar: workflows: Dash projects: ${why(e)}`)
      }
    }
    return new Set(projects.filter((p) => mapped.get(p)?.ok === true))
  }

  /**
   * The items Radar guesses are code work (`guessWorkflow`): those with no
   * workflow stored (none the person placed, none Radar placed or guessed
   * before), not from a code source, reading as code work, in a project
   * that maps to a Dash project.
   */
  async function guessesOf(items: readonly Item[], state: RadarState): Promise<Item[]> {
    if (deps.dashProjects === undefined) return []
    const candidates = items.filter(
      (i) =>
        state.workflows[i.id] === undefined &&
        i.project !== undefined &&
        guessWorkflow(i, true) === 'code-change',
    )
    if (candidates.length === 0) return []
    const ok = await mappedOf([...new Set(candidates.map((i) => i.project!))])
    return candidates.filter((i) => ok.has(i.project!))
  }

  /** The evidence for an item now: its Dash task from the state (or the
   *  one on its pull request's branch, for the preview), the rest as the
   *  last pass read it. */
  function evidenceOf(item: Item, state: RadarState): Evidence {
    const w = stateOf(item, state)
    const dash = dashOf(item, state, w === undefined ? undefined : enteredAt(w))
    const read = seen.get(item.id) ?? {}
    const branchTask = branchTaskFor(item, state, dash)
    return {
      ...read,
      ...(branchTask === undefined ? {} : { branchTask }),
      ...(dash === undefined
        ? {}
        : {
            dash: {
              ...dash,
              ...(read.dash?.changes === undefined ? {} : { changes: read.dash.changes }),
            },
          }),
    }
  }

  /** Read what each item's step needs from Dash and GitHub. */
  async function gather(items: readonly Item[], state: RadarState): Promise<void> {
    const refs = items.flatMap((i) => {
      const ref = refOf(i, state, stateOf(i, state))
      return ref === null ? [] : [ref]
    })
    const prs = await deps.world.prs(refs).catch((e: unknown) => {
      deps.log(`Radar: workflows: GitHub: ${why(e)}`)
      return null
    })
    for (const item of items) {
      const w = stateOf(item, state)
      const before = seen.get(item.id) ?? {}
      const dash = dashOf(item, state, w === undefined ? undefined : enteredAt(w))
      const next: Evidence = {}
      // A failed GitHub read keeps what the last one said.
      const pr = prs === null ? before.pr : prs.get(item.id)
      if (pr !== undefined) next.pr = pr
      const step = w?.step ?? 'build'
      const rest = dash !== undefined && (dash.state === 'idle' || dash.state === 'stopped')
      // At Pull request and Merge, the services of the task whose preview is
      // offered: its own, else the one on its pull request's branch.
      if (step === 'pr' || step === 'merge') {
        const branchTask = branchTaskFor(item, state, dash)
        const task = previewTaskOf({
          ...(dash === undefined ? {} : { dash }),
          ...(branchTask === undefined ? {} : { branchTask }),
        })
        if (task !== undefined) {
          try {
            next.services = await deps.world.services(task)
          } catch (e) {
            deps.log(`Radar: workflows: Dash: ${why(e)}`)
          }
        }
      }
      if (dash !== undefined && !dash.archived) {
        try {
          if (step === 'review' || step === 'test')
            next.services = await deps.world.services(dash.task)
          // Whether there is work: for Build to be done, and before Radar
          // starts a review of it.
          if (
            rest &&
            (step === 'build' || (step === 'review' && w?.started?.review === undefined))
          ) {
            const changes = await deps.world.changes(dash.task)
            if (changes !== undefined) next.dash = { ...dash, changes }
          }
        } catch (e) {
          deps.log(`Radar: workflows: Dash: ${why(e)}`)
        }
        // The verdict, read only once the task finished its turn, and read
        // on after a note: a verdict that comes late still counts. A task
        // whose terminal cannot be read (asleep) has given none.
        const nonce = w === undefined ? null : reviewNonce(w)
        if (step === 'review' && nonce !== null && rest) {
          try {
            const verdict = readVerdict(await deps.world.output(dash.task), nonce)
            if (verdict !== null) {
              next.review = {
                ...verdict,
                at: before.review?.at ?? new Date(deps.now()).toISOString(),
              }
            }
          } catch (e) {
            next.unread = why(e)
          }
        }
      }
      seen.set(item.id, next)
    }
  }

  /** Start what `advance` asked for. A failure is never retried: the step
   *  says so and the person starts it again. */
  async function perform(start: Start): Promise<void> {
    const task = start.evidence.dash?.task
    if (task === undefined) return
    try {
      if (start.what === 'review') {
        await deps.world.ask(task, reviewBrief(reviewNonce(start.state)!))
        return
      }
      // The preview's services, its backends first, each on a port nobody
      // else holds; it is not waited for: the person opens it.
      const preview = previewOf(start.evidence)
      if (preview !== undefined) {
        const needed = [...backendsOf(start.evidence, preview), preview]
        await startNeeded({ flows: deps.world, ports: deps.ports }, task, needed)
      }
    } catch (e) {
      deps.log(`Radar: could not start the ${start.what} of ${start.item.title}: ${why(e)}`)
      if (start.what !== 'review') return
      const at = new Date(deps.now()).toISOString()
      await deps.store.update((s) =>
        withNote(s, start.item.id, 'review', `Dash did not take the review: ${why(e)}`, at),
      )
    }
  }

  async function passOnce(items: readonly Item[]): Promise<boolean> {
    const before = await deps.store.read()
    // A Dash task another item's work went to is that item's work: it has
    // no workflow of its own, even while that item is out of sight.
    const linked = new Set(
      Object.values(before.dashLinks)
        .filter((l) => l.closed === undefined)
        .map((l) => `dash:${l.task}`),
    )
    const coded = items.filter(
      (i) =>
        workflowOf(i, before) === 'code-change' &&
        !(i.kind === 'dash-task' && i.source === 'dash' && linked.has(i.signalId)),
    )
    // A guess moves nothing until the person answers it: nothing to read.
    await gather(
      coded.filter((i) => stateOf(i, before)?.guessed !== true),
      before,
    )
    const guesses = await guessesOf(items, before)
    const now = deps.now()
    const starts: Start[] = []
    const done: {
      item: Item
      task: string | undefined
      step: WorkflowState['step']
      left?: string
    }[] = []
    let changed = false
    await deps.store.update((s) => {
      let workflows = s.workflows
      const archived = new Set<string>()
      // Radar's guess, at Build and the person's: the pass that makes it
      // does nothing else with it, and none after it does until the person
      // answers it (`advance` leaves a guess alone).
      for (const item of guesses) {
        if (workflows[item.id] !== undefined) continue
        workflows = { ...workflows, [item.id]: guessed('code-change', now) }
        changed = true
      }
      for (const item of coded) {
        const ev = evidenceOf(item, s)
        const was = stateOf(item, { ...s, workflows })
        // First seen: placed where it stands, and moved on from there on
        // the next pass, so nothing starts, closes or archives on first
        // sight.
        if (was === undefined) {
          workflows = { ...workflows, [item.id]: initial('code-change', ev, now, item.kind) }
          changed = true
          continue
        }
        let r = advance(was, ev, now)
        const task = ev.dash?.archived === true ? undefined : ev.dash?.task
        // One task is told the review once: an item that gets to Review on
        // a task another item's review went to follows that review.
        if (r.start === 'review' && task !== undefined) {
          const other = reviewOnTask(workflows, item.id, task)
          if (other !== undefined) {
            r = {
              state: { ...r.state, started: { ...r.state.started, review: other }, task },
              changed: true,
            }
          }
        }
        if (!r.changed) continue
        changed = true
        const next =
          (r.start !== undefined || r.done === true) && task !== undefined
            ? { ...r.state, task }
            : r.state
        workflows = { ...workflows, [item.id]: next }
        if (r.start !== undefined) starts.push({ item, what: r.start, state: next, evidence: ev })
        if (r.done === true) {
          // Archived once, whichever of the items on it finished first.
          const own =
            item.kind === 'dash-task' && item.source === 'dash'
              ? item.signalId.replace(/^dash:/, '')
              : item.dash !== undefined && item.dash.state !== 'finished'
                ? item.dash.task
                : undefined
          const earlier = Object.entries(s.workflows).some(
            ([id, w]) => id !== item.id && w.task === own && w.started?.deploy !== undefined,
          )
          const archive = own === undefined || earlier || archived.has(own) ? undefined : own
          if (archive !== undefined) archived.add(archive)
          // A task on the branch that is not the item's own is the person's
          // session: left open, and closing it offered.
          const left = own === undefined ? ev.branchTask : undefined
          done.push({
            item,
            task: archive,
            step: next.step,
            ...(left === undefined ? {} : { left }),
          })
        }
      }
      return workflows === s.workflows ? s : { ...s, workflows }
    })
    // Marked started in the state above before anything is sent.
    for (const start of starts) await perform(start)
    for (const { item, task, step, left } of done) {
      await deps.finish(item, task, left).catch(async (e: unknown) => {
        deps.log(`Radar: could not close ${item.title}: ${why(e)}`)
        // Left open, saying so: the person closes it.
        const at = new Date(deps.now()).toISOString()
        await deps.store.update((s) =>
          withNote(s, item.id, step, `Merged, but Radar could not close it: ${why(e)}`, at),
        )
      })
    }
    return changed || done.length > 0
  }

  return {
    /** Read, move on and start, for every item with a workflow. One at a
     *  time; asked while one runs, the answer is that one's. Whether any
     *  step changed. */
    pass(items: readonly Item[]): Promise<boolean> {
      if (running !== null) return running
      running = passOnce(items).finally(() => {
        running = null
      })
      return running
    },

    /** Each item's step to draw, and the pull requests folded into the
     *  item whose workflow follows them. */
    flows(items: readonly Item[], state: RadarState): RankFlows {
      const byItem = new Map<string, FlowView>()
      const prs = new Map<string, string>()
      for (const item of items) {
        const w = stateOf(item, state)
        if (w === undefined || w.workflow === 'plain') continue
        const ev = evidenceOf(item, state)
        const view = stepView(item, w, ev)
        if (view !== null) byItem.set(item.id, view)
        if (ev.pr !== undefined && item.kind !== 'pull-request' && item.kind !== 'review') {
          prs.set(ev.pr.url, item.id)
        }
      }
      const folded = new Set(
        items
          .filter((i) => i.kind === 'pull-request' && i.url !== undefined && prs.has(i.url))
          .map((i) => i.id),
      )
      return { byItem, folded }
    },

    /** What Radar sees of an item's work now. */
    evidence: (item: Item, state: RadarState): Evidence => evidenceOf(item, state),
  }
}

export type Flows = ReturnType<typeof createFlows>
