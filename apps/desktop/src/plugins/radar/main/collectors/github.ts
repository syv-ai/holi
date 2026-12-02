/**
 * GitHub (docs/features/radar.md, Sources): my open pull requests and where
 * each stands, the reviews asked of me, and the issues assigned to me, in one
 * GraphQL request with the token Holi signed in with (`repo` reads them).
 * Only open ones are asked for, so a merged or closed one goes by itself.
 */
import type { Signal } from '../../shared/signal'
import { MINUTE, why, type Collector } from './types'

const ENDPOINT = 'https://api.github.com/graphql'

const PR_FIELDS = `
  id number title url updatedAt isDraft headRefName
  author { login }
  repository { nameWithOwner }
  reviewDecision mergeable
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`

const QUERY = `query {
  viewer { login }
  mine: search(query: "is:open is:pr author:@me archived:false", type: ISSUE, first: 50) {
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  review: search(query: "is:open is:pr review-requested:@me archived:false", type: ISSUE, first: 50) {
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
  assigned: search(query: "is:open is:issue assignee:@me archived:false", type: ISSUE, first: 50) {
    nodes { ... on Issue { id number title url updatedAt repository { nameWithOwner } } }
  }
}`

interface Pr {
  id: string
  number: number
  title: string
  url: string
  updatedAt: string
  isDraft: boolean
  headRefName: string
  author: { login: string } | null
  repository: { nameWithOwner: string }
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

interface Issue {
  id: string
  number: number
  title: string
  url: string
  updatedAt: string
  repository: { nameWithOwner: string }
}

interface Answer {
  data?: {
    viewer: { login: string }
    mine: { nodes: Pr[] }
    review: { nodes: Pr[] }
    assigned: { nodes: Issue[] }
  }
  errors?: { message: string }[]
}

const ci = (pr: Pr): string | null => pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null

/** Where my own pull request stands, and what that asks of me. */
function mine(pr: Pr): Signal {
  const state = ci(pr)
  const base = {
    id: `github:${pr.id}`,
    source: 'github' as const,
    kind: 'pull-request' as const,
    title: `${pr.title} (${pr.repository.nameWithOwner}#${pr.number})`,
    url: pr.url,
    at: pr.updatedAt,
    repo: pr.repository.nameWithOwner,
    branch: pr.headRefName,
    version: [pr.updatedAt, state, pr.reviewDecision, pr.mergeable].join('|'),
  }
  if (state === 'FAILURE' || state === 'ERROR')
    return { ...base, stuck: true, detail: 'CI is failing' }
  if (pr.mergeable === 'CONFLICTING') return { ...base, stuck: true, detail: 'Has merge conflicts' }
  if (pr.reviewDecision === 'CHANGES_REQUESTED')
    return { ...base, stuck: true, detail: 'Changes requested' }
  if (pr.isDraft) return { ...base, detail: 'A draft' }
  if (pr.reviewDecision === 'APPROVED' && (state === 'SUCCESS' || state === null)) {
    return { ...base, stuck: true, detail: 'Approved: ready to merge' }
  }
  if (state === 'PENDING' || state === 'EXPECTED')
    return { ...base, waiting: true, detail: 'CI is running' }
  return { ...base, waiting: true, detail: 'Waiting for review' }
}

function review(pr: Pr): Signal {
  const who = pr.author?.login
  return {
    id: `github:review:${pr.id}`,
    source: 'github',
    kind: 'review',
    title: `Review ${pr.title} (${pr.repository.nameWithOwner}#${pr.number})`,
    url: pr.url,
    at: pr.updatedAt,
    blocking: true,
    version: pr.updatedAt,
    // Where the work is, so it can start in Dash on that branch.
    repo: pr.repository.nameWithOwner,
    branch: pr.headRefName,
    ...(who === undefined ? {} : { who }),
  }
}

function issue(i: Issue): Signal {
  return {
    id: `github:${i.id}`,
    source: 'github',
    kind: 'issue',
    title: `${i.title} (${i.repository.nameWithOwner}#${i.number})`,
    url: i.url,
    at: i.updatedAt,
    detail: 'Assigned to you',
    version: i.updatedAt,
    repo: i.repository.nameWithOwner,
  }
}

export interface GithubDeps {
  token(): string | null
  fetch: typeof fetch
  /** Who the token signs in as, learned on each sweep: a shared task that
   *  names this login is mine. */
  viewer?(login: string): void
}

/** A pull request's or issue's description, by its node id: what an opened
 *  item shows. Null when not signed in or it has none. */
export async function githubBody(
  deps: Pick<GithubDeps, 'token' | 'fetch'>,
  nodeId: string,
): Promise<string | null> {
  const token = deps.token()
  if (token === null) return null
  const res = await deps.fetch(ENDPOINT, {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      query:
        'query($id: ID!) { node(id: $id) { ... on PullRequest { body } ... on Issue { body } } }',
      variables: { id: nodeId },
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  const answer = (await res.json()) as { data?: { node?: { body?: unknown } | null } }
  const body = answer.data?.node?.body
  return typeof body === 'string' ? body : null
}

export function githubCollector(deps: GithubDeps): Collector {
  return {
    source: 'github',
    everyMs: 5 * MINUTE,
    async sweep() {
      const token = deps.token()
      if (token === null) return { ok: false, off: 'Not signed in to GitHub' }
      try {
        const res = await deps.fetch(ENDPOINT, {
          method: 'POST',
          headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ query: QUERY }),
          signal: AbortSignal.timeout(30_000),
        })
        if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}` }
        const answer = (await res.json()) as Answer
        if (answer.data === undefined) {
          return { ok: false, error: answer.errors?.[0]?.message ?? 'GitHub answered nothing' }
        }
        const { mine: m, review: r, assigned: a } = answer.data
        deps.viewer?.(answer.data.viewer.login)
        // A node GitHub could not resolve comes back empty.
        const prs = (nodes: Pr[]) => nodes.filter((n) => typeof n?.id === 'string')
        return {
          ok: true,
          signals: [
            ...prs(m.nodes).map(mine),
            ...prs(r.nodes).map(review),
            ...a.nodes.filter((n) => typeof n?.id === 'string').map(issue),
          ],
        }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    },
  }
}
