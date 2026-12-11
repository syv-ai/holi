import { isRemote, sameLogin, type Collaborator, type Repo } from '@holi/shared'

export type { Repo }

/** @public */
export const HOLI_VAULT_TOPIC = 'holi-vault'

export interface Viewer {
  accountId: number
  login: string
  name?: string
  avatarUrl?: string
}

export interface Contributor {
  login: string | null
  name: string
  avatarUrl: string | null
}

export interface CommitAccount {
  sha: string
  email: string
  login: string | null
  avatarUrl: string | null
}

export interface Org {
  login: string
  avatarUrl?: string
}

export interface ApiDeps {
  token: () => string | null
  credentialIdentity?: () => object | null
  onUnauthorized?: (credential: string, identity?: object | null) => void | Promise<void>
  fetch?: typeof globalThis.fetch
  baseUrl?: string
}

export type GitHubErrorKind =
  'unauthorized' | 'forbidden' | 'saml-required' | 'rate-limited' | 'not-found' | 'other'

export class GitHubApiError extends Error {
  status: number
  kind: GitHubErrorKind
  ssoUrl?: string

  constructor(status: number, kind: GitHubErrorKind, message: string, ssoUrl?: string) {
    super(message)
    this.name = 'GitHubApiError'
    this.status = status
    this.kind = kind
    if (ssoUrl) this.ssoUrl = ssoUrl
  }
}

const DEFAULT_BASE = 'https://api.github.com'
const API_VERSION = '2022-11-28'
const REQUEST_TIMEOUT_MS = 15_000

export class GitHubApi {
  #deps: ApiDeps
  #base: string
  #fetch: typeof globalThis.fetch

  constructor(deps: ApiDeps) {
    this.#deps = deps
    this.#base = deps.baseUrl ?? DEFAULT_BASE
    this.#fetch = deps.fetch ?? globalThis.fetch
  }

  async viewer(): Promise<Viewer> {
    return toViewer(await this.#request(`${this.#base}/user`))
  }

  async repos(): Promise<Repo[]> {
    const url =
      `${this.#base}/user/repos?per_page=100&sort=pushed&direction=desc` +
      `&affiliation=owner,collaborator,organization_member`

    const raw = await this.#paginate(url)
    return raw.map(toRepo).sort((a, b) => b.pushedAt.localeCompare(a.pushedAt))
  }

  async repo(remote: string): Promise<Repo> {
    return toRepo(await this.#request(`${this.#base}/repos/${assertRemote(remote)}`))
  }

  async collaborators(remote: string): Promise<Collaborator[]> {
    const raw = await this.#paginate(
      `${this.#base}/repos/${assertRemote(remote)}/collaborators?per_page=100`,
    )
    return raw.map(toCollaborator)
  }

  async isDirectCollaborator(remote: string, login: string): Promise<boolean> {
    const raw = await this.#paginate(
      `${this.#base}/repos/${assertRemote(remote)}/collaborators?affiliation=direct&per_page=100`,
    )
    return raw.some((c) => sameLogin(String(c.login), login))
  }

  async removeCollaborator(remote: string, login: string): Promise<void> {
    await this.#send(
      `${this.#base}/repos/${assertRemote(remote)}/collaborators/${encodeURIComponent(login)}`,
      { method: 'DELETE' },
    )
  }

  async orgs(): Promise<Org[]> {
    const raw = await this.#paginate(`${this.#base}/user/orgs?per_page=100`)
    return raw.map((o) => ({
      login: String(o.login),
      avatarUrl: typeof o.avatar_url === 'string' ? o.avatar_url : undefined,
    }))
  }

  async createRepo(args: { name: string; owner?: string; description?: string }): Promise<Repo> {
    const url = args.owner
      ? `${this.#base}/orgs/${encodeURIComponent(args.owner)}/repos`
      : `${this.#base}/user/repos`
    const description =
      args.description === undefined
        ? undefined
        : [
            ...args.description
              .replace(/\s+/g, ' ')
              .replace(/\p{Cc}/gu, '')
              .trim(),
          ]
            .slice(0, 300)
            .join('')

    try {
      return toRepo(
        await this.#request(url, {
          method: 'POST',
          body: JSON.stringify({
            name: args.name,
            private: true,
            auto_init: false,
            ...(description ? { description } : {}),
          }),
        }),
      )
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 422) {
        throw new GitHubApiError(
          422,
          err.kind,
          `GitHub refused to create "${args.name}": ${err.message}`,
        )
      }
      throw err
    }
  }

  async markVault(remote: string): Promise<void> {
    await this.#request(`${this.#base}/repos/${assertRemote(remote)}/topics`, {
      method: 'PUT',
      body: JSON.stringify({ names: [HOLI_VAULT_TOPIC] }),
    })
  }

  async fileContributors(remote: string, path: string): Promise<Contributor[]> {
    const res = await this.#send(
      `${this.#base}/repos/${assertRemote(remote)}/commits?path=${encodeURIComponent(path)}&per_page=100`,
    )
    const page = (await res.json()) as unknown
    if (!Array.isArray(page)) return []
    const seen = new Set<string>()
    const out: Contributor[] = []
    for (const raw of page as Record<string, unknown>[]) {
      const account = raw.author as Record<string, unknown> | null
      const commit = raw.commit as { author?: { name?: string } } | undefined
      const login = typeof account?.login === 'string' ? account.login : null
      const name = commit?.author?.name ?? login ?? ''
      const key = (login ?? name).toLowerCase()
      if (key === '' || seen.has(key)) continue
      seen.add(key)
      out.push({
        login,
        name,
        avatarUrl: typeof account?.avatar_url === 'string' ? account.avatar_url : null,
      })
    }
    return out
  }

  async commitAccounts(remote: string): Promise<CommitAccount[]> {
    const res = await this.#send(`${this.#base}/repos/${assertRemote(remote)}/commits?per_page=100`)
    const page = (await res.json()) as unknown
    if (!Array.isArray(page)) return []
    return (page as Record<string, unknown>[]).flatMap((raw) => {
      const account = raw.author as Record<string, unknown> | null
      const email = (raw.commit as { author?: { email?: unknown } } | undefined)?.author?.email
      if (typeof raw.sha !== 'string' || typeof email !== 'string') return []
      return [
        {
          sha: raw.sha,
          email,
          login: typeof account?.login === 'string' ? account.login : null,
          avatarUrl: typeof account?.avatar_url === 'string' ? account.avatar_url : null,
        },
      ]
    })
  }

  async #request(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await this.#send(url, init)
    return (await res.json()) as Record<string, unknown>
  }

  async #paginate(first: string): Promise<Record<string, unknown>[]> {
    const all: Record<string, unknown>[] = []
    let url: string | null = first

    while (url !== null) {
      const res = await this.#send(url)
      const page = (await res.json()) as unknown
      if (Array.isArray(page)) all.push(...(page as Record<string, unknown>[]))
      url = nextLink(res.headers.get('link'))
    }
    return all
  }

  async #send(url: string, init?: RequestInit): Promise<Response> {
    const token = this.#deps.token()
    const credentialIdentity = this.#deps.credentialIdentity?.()
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': API_VERSION,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }

    const res = await this.#fetch(url, {
      ...init,
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (res.ok) return res

    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
    const message = typeof body.message === 'string' ? body.message : res.statusText
    const err = classify(res, message)

    if (err.kind === 'unauthorized' && token !== null) {
      if (credentialIdentity === undefined) await this.#deps.onUnauthorized?.(token)
      else await this.#deps.onUnauthorized?.(token, credentialIdentity)
    }
    throw err
  }
}

function classify(res: Response, message: string): GitHubApiError {
  const { status } = res

  if (status === 401) {
    return new GitHubApiError(status, 'unauthorized', `GitHub rejected the token: ${message}`)
  }

  if (status === 429 || (status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    return new GitHubApiError(status, 'rate-limited', `GitHub rate limit reached: ${message}`)
  }

  const sso = ssoUrlFrom(res.headers.get('x-github-sso'))
  if (status === 403 && sso !== null) {
    return new GitHubApiError(
      status,
      'saml-required',
      'this token is not authorized for the organization — authorize it and try again',
      sso,
    )
  }

  if (status === 403) return new GitHubApiError(status, 'forbidden', message)
  if (status === 404) return new GitHubApiError(status, 'not-found', message)
  return new GitHubApiError(status, 'other', `GitHub returned ${status}: ${message}`)
}

function ssoUrlFrom(header: string | null): string | null {
  if (header === null) return null
  const match = /url=(\S+)/.exec(header)
  return match?.[1] ?? null
}

function nextLink(header: string | null): string | null {
  if (header === null) return null
  for (const part of header.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part)
    if (match?.[1]) return match[1]
  }
  return null
}

function assertRemote(remote: string): string {
  if (!isRemote(remote)) throw new Error(`not an owner/repo remote: ${remote}`)
  return remote
}

function toViewer(raw: Record<string, unknown>): Viewer {
  return {
    accountId: Number(raw.id),
    login: String(raw.login),
    name: typeof raw.name === 'string' ? raw.name : undefined,
    avatarUrl: typeof raw.avatar_url === 'string' ? raw.avatar_url : undefined,
  }
}

function toRepo(raw: Record<string, unknown>): Repo {
  const owner = (raw.owner ?? {}) as Record<string, unknown>
  const permissions = (raw.permissions ?? {}) as Record<string, unknown>

  return {
    remote: String(raw.full_name),
    private: raw.private === true,
    visibility:
      raw.visibility === 'public' || raw.visibility === 'internal'
        ? raw.visibility
        : raw.private === true
          ? 'private'
          : 'public',
    pushedAt: String(raw.pushed_at),
    defaultBranch: String(raw.default_branch),
    sizeKb: typeof raw.size === 'number' ? raw.size : 0,
    canPush: permissions.push === true,
    canAdmin: permissions.admin === true,
    owner: {
      login: String(owner.login),
      kind: owner.type === 'Organization' ? 'org' : 'user',
    },
    isVault: Array.isArray(raw.topics) && raw.topics.includes(HOLI_VAULT_TOPIC),
  }
}

function toCollaborator(raw: Record<string, unknown>): Collaborator {
  const p = (raw.permissions ?? {}) as Record<string, unknown>
  const permission: Collaborator['permission'] =
    p.admin === true
      ? 'admin'
      : p.maintain === true
        ? 'maintain'
        : p.push === true
          ? 'write'
          : p.triage === true
            ? 'triage'
            : 'read'

  return {
    accountId: Number(raw.id),
    login: String(raw.login),
    avatarUrl: typeof raw.avatar_url === 'string' ? raw.avatar_url : undefined,
    permission,
  }
}
