import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { jsonFileStore, type PrivateRouteHandler } from '../../../main/plugin-api'
import { createCommunityAgentRuns } from './agent-runs'

export interface AgentDelegationGrant {
  provider: string
  token: string
  approved: boolean
  error?: string
}
interface PersistedGrant {
  fingerprint: string
  nonce: string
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
    handler: PrivateRouteHandler,
  ): { url: string; token: string; dispose(): void }
}

const supported = (provider: string) => ['claude', 'pi', 'codex'].includes(provider)
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export function createCommunityAgentDelegation(deps: AgentDelegationDeps) {
  const file = jsonFileStore(
    join(deps.userData, 'plugin-agent-consent.json'),
    (raw): Record<string, PersistedGrant> => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      return Object.fromEntries(
        Object.entries(raw).filter((entry): entry is [string, PersistedGrant] => {
          const value = entry[1]
          return (
            !!value &&
            typeof value === 'object' &&
            typeof value.fingerprint === 'string' &&
            typeof value.nonce === 'string'
          )
        }),
      )
    },
  )
  const keyFor = (id: string) => JSON.stringify([deps.root, deps.remote, id])
  const ownerFor = (id: string, fingerprint: string, nonce: string) =>
    `${deps.root}\0${deps.remote}\0${id}\0${fingerprint}\0${nonce}`
  const states = new Map<
    string,
    {
      fingerprint: string
      nonce: string
      provider: string
      allow: string[]
      routes: Set<{ dispose(): void }>
    }
  >()
  let closed = false
  const fingerprint = async (id: string) => {
    const snap = await deps.snapshot(id)
    if (!snap) return null
    const provider = await deps.provider(deps.root)
    return {
      value: createHash('sha256')
        .update(
          stable([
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
      const state = [...states.values()].find((item) => owner === ownerForFrom(item, owner))
      if (!state || closed) throw new Error('Community agent access is revoked.')
      const id = owner.split('\0')[2]
      const current = await fingerprint(id)
      const persisted = await file.read()
      if (
        !current ||
        current.value !== state.fingerprint ||
        persisted[keyFor(id)]?.fingerprint !== state.fingerprint ||
        persisted[keyFor(id)]?.nonce !== state.nonce
      )
        throw new Error('Community agent access is revoked.')
      return { provider: state.provider, allow: state.allow }
    },
    launch: deps.launch,
    stop: deps.stop,
  })
  function ownerForFrom(state: { fingerprint: string; nonce: string }, owner: string) {
    return owner.endsWith(`\0${state.fingerprint}\0${state.nonce}`)
  }
  const active = async (id: string) => {
    if (closed) return null
    const current = await fingerprint(id)
    if (!current) return null
    const persisted = (await file.read())[keyFor(id)]
    if (!persisted || persisted.fingerprint !== current.value || !persisted.nonce) return null
    let state = states.get(id)
    if (state && (state.fingerprint !== current.value || state.nonce !== persisted.nonce)) {
      states.delete(id)
      for (const route of state.routes) route.dispose()
      state.routes.clear()
    }
    if (!state) {
      state = {
        fingerprint: current.value,
        nonce: persisted.nonce,
        provider: current.provider,
        allow: current.allow,
        routes: new Set(),
      }
      states.set(id, state)
    }
    return state
  }
  const approval = async (id: string): Promise<AgentDelegationGrant> => {
    const current = await fingerprint(id)
    const stored = (await file.read())[keyFor(id)]
    const token = current
      ? createHash('sha256')
          .update(`${id}\0${current.value}\0${stored?.nonce ?? ''}`)
          .digest('hex')
          .slice(0, 24)
      : ''
    const approved =
      !!current &&
      supported(current.provider) &&
      stored?.fingerprint === current.value &&
      !!stored.nonce
    if (approved) await active(id)
    return {
      provider: current?.provider ?? '',
      token,
      approved,
      ...(!current
        ? { error: 'Plugin is not authorized to run.' }
        : !supported(current.provider)
          ? { error: `Unsupported agent provider: ${current.provider}` }
          : {}),
    }
  }
  const drainState = async (id: string, state: NonNullable<Awaited<ReturnType<typeof active>>>) => {
    for (const route of state.routes) route.dispose()
    state.routes.clear()
    await runs.revoke(ownerFor(id, state.fingerprint, state.nonce))
    if (states.get(id) === state) states.delete(id)
  }
  const grant = async (id: string, displayedToken: string) => {
    const before = await approval(id)
    if (!before.token || before.token !== displayedToken)
      throw new Error('Plugin approval changed; refresh and try again.')
    const current = await fingerprint(id)
    const persisted = (await file.read())[keyFor(id)]
    if (!current) throw new Error('Plugin is not authorized to run.')
    if (!supported(current.provider))
      throw new Error(`Unsupported agent provider: ${current.provider}`)
    const expected = createHash('sha256')
      .update(`${id}\0${current.value}\0${persisted?.nonce ?? ''}`)
      .digest('hex')
      .slice(0, 24)
    if (expected !== displayedToken)
      throw new Error('Plugin approval changed; refresh and try again.')
    const prior = states.get(id)
    if (prior) await drainState(id, prior)
    const after = await fingerprint(id)
    if (!after || after.value !== current.value)
      throw new Error('Plugin approval changed; refresh and try again.')
    const nonce = randomBytes(32).toString('hex')
    await file.update((all) => ({ ...all, [keyFor(id)]: { fingerprint: current.value, nonce } }))
    states.set(id, {
      fingerprint: current.value,
      nonce,
      provider: current.provider,
      allow: current.allow,
      routes: new Set(),
    })
    return approval(id)
  }
  const revoke = (id: string) => {
    const state = states.get(id)
    if (state) {
      for (const route of state.routes) route.dispose()
      state.routes.clear()
      void runs.revoke(ownerFor(id, state.fingerprint, state.nonce))
    }
    states.delete(id)
    return file
      .update((all) => {
        const next = { ...all }
        delete next[keyFor(id)]
        return next
      })
      .then(async () => {
        if (state) await runs.revoke(ownerFor(id, state.fingerprint, state.nonce))
      })
  }
  const reconcile = async () => {
    for (const [id, state] of states) {
      const current = await fingerprint(id)
      const persisted = (await file.read())[keyFor(id)]
      if (
        !current ||
        current.value !== state.fingerprint ||
        !supported(current.provider) ||
        persisted?.nonce !== state.nonce ||
        persisted.fingerprint !== state.fingerprint
      )
        await revoke(id)
    }
  }
  const drainInstall = (id: string) => revoke(id)
  const environment = async (id: string) => {
    await reconcile()
    const state = await active(id)
    if (!state || closed) return { env: {}, dispose() {} }
    const owner = ownerFor(id, state.fingerprint, state.nonce)
    const route = deps.privateRoute(
      `/community/${randomUUID()}`,
      async (body): ReturnType<PrivateRouteHandler> => {
        const reply = (status: number, value: unknown) => ({
          status,
          body: JSON.stringify(value),
          contentType: 'application/json',
        })
        try {
          const valid = await active(id)
          if (valid !== state) return reply(403, { error: 'Community agent access is revoked.' })
          let request: unknown
          try {
            request = JSON.parse(body)
          } catch {
            return reply(400, { error: 'Invalid community agent request.' })
          }
          if (!request || typeof request !== 'object' || Array.isArray(request))
            return reply(400, { error: 'Invalid community agent request.' })
          const input = request as Record<string, unknown>
          if (
            input.method === 'start' &&
            typeof input.prompt === 'string' &&
            (input.name === undefined || typeof input.name === 'string')
          )
            return reply(
              200,
              await runs.start(owner, input.prompt, input.name as string | undefined),
            )
          if (input.method === 'list') return reply(200, await runs.list(owner))
          if (input.method === 'stop' && typeof input.id === 'string')
            return reply(200, await runs.stop(owner, input.id))
          return reply(400, { error: 'Invalid community agent request.' })
        } catch (error) {
          return reply(403, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    )
    state.routes.add(route)
    let disposed = false
    return {
      env: { HOLI_AGENT_URL: route.url, HOLI_AGENT_TOKEN: route.token },
      dispose() {
        if (disposed) return
        disposed = true
        route.dispose()
        state.routes.delete(route)
      },
    }
  }
  const close = async () => {
    closed = true
    for (const [id, state] of states) {
      for (const route of state.routes) route.dispose()
      state.routes.clear()
      void runs.revoke(ownerFor(id, state.fingerprint, state.nonce))
    }
    await runs.close()
  }
  return { approval, grant, revoke, reconcile, drainInstall, close, environment }
}
