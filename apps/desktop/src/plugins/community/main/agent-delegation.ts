import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { jsonFileStore } from '../../../main/plugin-api'
import { createCommunityAgentRuns } from './agent-runs'

export interface AgentDelegationGrant {
  provider: string
  token: string
  approved: boolean
  error?: string
}

export interface AgentDelegationDeps {
  userData: string
  root: string
  remote: string
  snapshot(
    id: string,
  ): Promise<{ source: unknown; manifest: unknown; pin: unknown; allow: string[] } | null>
  provider(root: string): Promise<string>
  launch(
    owner: string,
    input: { provider: string; allow: string[]; prompt: string; name: string },
  ): Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>
  stop(owner: string, sessionId: string): Promise<{ ok: true } | { ok: false; message: string }>
  privateRoute(
    path: string,
    handler: (body: string) => unknown | Promise<unknown>,
  ): { dispose(): void }
}

export function createCommunityAgentDelegation(deps: AgentDelegationDeps) {
  const file = jsonFileStore(
    join(deps.userData, 'plugin-agent-consent.json'),
    (raw): Record<string, string> =>
      typeof raw === 'object' && raw !== null && !Array.isArray(raw)
        ? Object.fromEntries(
            Object.entries(raw).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string',
            ),
          )
        : {},
  )
  const ownerFor = (id: string, fingerprint: string, nonce: string) =>
    `${deps.root}\0${deps.remote}\0${id}\0${fingerprint}\0${nonce}`
  const state = new Map<
    string,
    { fingerprint: string; nonce: string; token: string; provider: string; allow: string[] }
  >()
  const routes = new Map<string, { dispose(): void }>()
  const fingerprint = async (id: string) => {
    const snap = await deps.snapshot(id)
    if (!snap) return null
    const provider = await deps.provider(deps.root)
    return {
      value: createHash('sha256')
        .update(
          JSON.stringify([
            deps.root,
            deps.remote,
            snap.source,
            snap.manifest,
            snap.pin,
            snap.allow,
            provider,
          ]),
        )
        .digest('hex'),
      provider,
      allow: snap.allow,
    }
  }
  const runs = createCommunityAgentRuns({
    validate: async (owner) => {
      const grant = [...state.values()].find((item) => item.nonce === owner.split('\0').at(-1))
      if (!grant) throw new Error('Community agent access is revoked.')
      return { provider: grant.provider, allow: grant.allow }
    },
    launch: deps.launch,
    stop: deps.stop,
  })
  const approval = async (id: string): Promise<AgentDelegationGrant> => {
    const current = await fingerprint(id)
    const stored = await file.read()
    const token = current
      ? createHash('sha256').update(`${id}\0${current.value}`).digest('hex').slice(0, 24)
      : ''
    return {
      provider: current?.provider ?? '',
      token,
      approved: !!current && stored[id] === current.value,
      ...(current && !['claude', 'pi', 'codex'].includes(current.provider)
        ? { error: `Unsupported agent provider: ${current.provider}` }
        : {}),
    }
  }
  const grant = async (id: string, displayedToken: string) => {
    const view = await approval(id)
    if (!view.token || view.token !== displayedToken)
      throw new Error('Plugin approval changed; refresh and try again.')
    const current = await fingerprint(id)
    if (!current) throw new Error('Plugin is not authorized to run.')
    if (!['claude', 'pi', 'codex'].includes(current.provider))
      throw new Error(`Unsupported agent provider: ${current.provider}`)
    const nonce = randomBytes(32).toString('hex')
    await file.update((all) => ({ ...all, [id]: current.value }))
    state.set(id, {
      fingerprint: current.value,
      nonce,
      token: randomUUID(),
      provider: current.provider,
      allow: current.allow,
    })
    return approval(id)
  }
  const revoke = async (id: string) => {
    await file.update((all) => {
      const next = { ...all }
      delete next[id]
      return next
    })
    const grant = state.get(id)
    state.delete(id)
    if (grant) await runs.revoke(ownerFor(id, grant.fingerprint, grant.nonce))
  }
  const environment = async (id: string) => {
    await reconcile()
    const grant = state.get(id)
    if (!grant) return {}
    const owner = ownerFor(id, grant.fingerprint, grant.nonce)
    const path = `/community/${randomUUID()}`
    const route = deps.privateRoute(path, async (body) => {
      if (state.get(id) !== grant || (await fingerprint(id))?.value !== grant.fingerprint)
        throw new Error('Community agent access is revoked.')
      const request = JSON.parse(body) as {
        method?: string
        prompt?: string
        name?: string
        id?: string
      }
      if (request.method === 'start') return runs.start(owner, request.prompt ?? '', request.name)
      if (request.method === 'list') return runs.list(owner)
      if (request.method === 'stop' && typeof request.id === 'string')
        return runs.stop(owner, request.id)
      throw new Error('Invalid community agent request.')
    })
    routes.set(id, route)
    return { HOLI_AGENT_URL: `http://localhost${path}`, HOLI_AGENT_TOKEN: grant.token }
  }
  const reconcile = async () => {
    for (const [id, grant] of state)
      if ((await fingerprint(id))?.value !== grant.fingerprint) await revoke(id)
  }
  const drainInstall = async (id: string) => {
    await revoke(id)
  }
  const close = async () => {
    for (const route of routes.values()) route.dispose()
    routes.clear()
    await runs.close()
  }
  return { approval, grant, revoke, environment, reconcile, drainInstall, close }
}
