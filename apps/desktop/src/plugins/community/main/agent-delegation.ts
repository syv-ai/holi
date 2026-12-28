import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pluginRunDeny, readPluginAllowList } from '@holi/shared'
import {
  DefaultAgentUnknownError,
  jsonFileStore,
  JsonFileUnreadableError,
  type PrivateRouteHandler,
} from '../../../main/plugin-api'
import { createCommunityAgentRuns } from './agent-runs'

export interface AgentDelegationGrant {
  provider: string
  token: string
  approved: boolean
  kept?: true
  error?: string
  refused?: true
}
interface PersistedGrant {
  fingerprint: string
  nonce: string
}
export type DelegatedRun = { prompt: string; name: string } & (
  | { provider: 'claude'; allow: string[]; deny: string[] }
  | { provider: 'codex'; allow: string[] }
  | { provider: 'pi' }
)
interface PluginSnapshot {
  source: unknown
  manifest: unknown
  pin: unknown
  allow: string[]
}
export interface AgentDelegationDeps {
  userData: string
  root: string
  remote: string
  snapshot(id: string): Promise<PluginSnapshot | null>
  consentReadable(): Promise<boolean>
  provider(root: string): Promise<string>
  launch(
    owner: string,
    run: DelegatedRun,
  ): Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>
  stop(owner: string, sessionId: string): Promise<{ ok: true } | { ok: false; message: string }>
  privateRoute(
    path: string,
    handler: PrivateRouteHandler,
  ): { url: string; token: string; dispose(): void }
}

const SUPPORTED = ['claude', 'pi', 'codex']
const supported = (provider: string) => SUPPORTED.includes(provider)
function delegatedRun(
  provider: string,
  allow: string[],
  text: { prompt: string; name: string },
): DelegatedRun {
  switch (provider) {
    case 'claude':
      return { ...text, provider, allow, deny: pluginRunDeny(allow) }
    case 'codex':
      return { ...text, provider, allow }
    case 'pi':
      return { ...text, provider }
    default:
      throw new Error(`Unsupported agent provider: ${provider}`)
  }
}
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
  const readGrants = async (): Promise<{
    grants: Record<string, PersistedGrant>
    unreadable?: string
  }> => {
    try {
      return { grants: await file.read() }
    } catch (error) {
      if (error instanceof JsonFileUnreadableError) return { grants: {}, unreadable: error.message }
      return failClosed(error)
    }
  }
  const keyFor = (id: string) => JSON.stringify([deps.root, deps.remote, id])
  const idOf = (key: string): string | null => {
    try {
      const parts: unknown = JSON.parse(key)
      if (!Array.isArray(parts) || parts.length !== 3) return null
      const [root, remote, id] = parts
      return root === deps.root && remote === deps.remote && typeof id === 'string' ? id : null
    } catch {
      return null
    }
  }
  const states = new Map<
    string,
    {
      fingerprint: string
      nonce: string
      owner: string
      provider: string
      allow: string[]
      routes: Set<{ dispose(): void }>
      revoked: boolean
      draining?: Promise<void>
    }
  >()
  let closed = false
  const keptWhileUnknown = new Set<string>()
  const generations = new Map<string, number>()
  const generationFor = (id: string) => generations.get(id) ?? 0
  const invalidate = (id: string) => generations.set(id, generationFor(id) + 1)
  const fingerprintOn = (provider: string, { source, manifest, pin, allow }: PluginSnapshot) =>
    createHash('sha256')
      .update(stable([deps.root, deps.remote, source, manifest, pin, allow, provider]))
      .digest('hex')
  const grantStands = async (id: string) => {
    const snap = await deps.snapshot(id)
    const stored = (await readGrants()).grants[keyFor(id)]
    return (
      snap !== null &&
      SUPPORTED.some((provider) => fingerprintOn(provider, snap) === stored?.fingerprint)
    )
  }
  const keepWhileUnknown = async (id: string) => {
    const stands = await grantStands(id)
    if (stands) keptWhileUnknown.add(id)
    return stands
  }
  const inspect = async (id: string) => {
    const snap = await deps.snapshot(id)
    if (!snap) return null
    const provider = await deps.provider(deps.root)
    const rules = readPluginAllowList(snap.allow, provider)
    if (!rules.ok)
      return {
        ok: false as const,
        error: rules.error,
        provider,
        onClaudeToo: !readPluginAllowList(snap.allow, 'claude').ok,
      }
    return {
      ok: true as const,
      value: fingerprintOn(provider, snap),
      provider,
      allow: rules.allow,
    }
  }
  const fingerprint = async (id: string) => {
    const current = await inspect(id)
    return current?.ok ? current : null
  }
  const runs = createCommunityAgentRuns({
    validate: async (owner) => {
      const entry = [...states].find(([, state]) => state.owner === owner)
      const [id, state] = entry ?? []
      if (!id || !state || state.revoked || closed)
        throw new Error('Community agent access is revoked.')
      const current = await fingerprint(id)
      const { grants: persisted } = await readGrants()
      if (
        closed ||
        state.revoked ||
        states.get(id) !== state ||
        !current ||
        current.value !== state.fingerprint ||
        persisted[keyFor(id)]?.fingerprint !== state.fingerprint ||
        persisted[keyFor(id)]?.nonce !== state.nonce
      )
        throw new Error('Community agent access is revoked.')
      return { provider: state.provider, allow: state.allow }
    },
    launch: async (owner, { provider, allow, prompt, name }) =>
      deps.launch(owner, delegatedRun(provider, allow, { prompt, name })),
    stop: deps.stop,
  })
  const active = async (id: string) => {
    const generation = generationFor(id)
    if (closed) return null
    const current = await fingerprint(id)
    if (closed || generation !== generationFor(id) || !current) return null
    const persisted = (await readGrants()).grants[keyFor(id)]
    if (closed || generation !== generationFor(id)) return null
    if (!persisted || persisted.fingerprint !== current.value || !persisted.nonce) return null
    let state = states.get(id)
    if (
      state &&
      (state.fingerprint !== current.value || state.nonce !== persisted.nonce || state.revoked)
    ) {
      await drainState(id, state)
      const latest = (await readGrants()).grants[keyFor(id)]
      if (
        closed ||
        generation !== generationFor(id) ||
        latest?.nonce !== persisted.nonce ||
        latest.fingerprint !== persisted.fingerprint
      )
        return null
      state = states.get(id)
      if (
        state &&
        (state.revoked || state.fingerprint !== current.value || state.nonce !== persisted.nonce)
      )
        return null
    }
    if (!state) {
      state = {
        fingerprint: current.value,
        nonce: persisted.nonce,
        owner: randomUUID(),
        provider: current.provider,
        allow: current.allow,
        routes: new Set(),
        revoked: false,
      }
      states.set(id, state)
    }
    return state
  }
  const approval = async (id: string): Promise<AgentDelegationGrant> => {
    const generation = generationFor(id)
    if (closed)
      return { provider: '', token: '', approved: false, error: 'Plugin is not authorized to run.' }
    const inspected = await inspect(id).catch((error: unknown) => {
      if (error instanceof DefaultAgentUnknownError) return error
      throw error
    })
    if (closed || generation !== generationFor(id))
      return { provider: '', token: '', approved: false, error: 'Plugin is not authorized to run.' }
    if (inspected instanceof DefaultAgentUnknownError) {
      const kept = await keepWhileUnknown(id)
      return {
        provider: '',
        token: '',
        approved: false,
        error: inspected.message,
        ...(kept ? { kept } : {}),
      }
    }
    if (inspected !== null && !inspected.ok)
      return {
        provider: inspected.provider,
        token: '',
        approved: false,
        error: inspected.error,
        refused: true,
      }
    const current = inspected
    const { grants, unreadable } = await readGrants()
    const stored = grants[keyFor(id)]
    if (closed || generation !== generationFor(id))
      return { provider: '', token: '', approved: false, error: 'Plugin is not authorized to run.' }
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
          : unreadable !== undefined
            ? { error: unreadable }
            : {}),
    }
  }
  const drainState = async (id: string, state: NonNullable<Awaited<ReturnType<typeof active>>>) => {
    state.revoked = true
    for (const route of state.routes) route.dispose()
    state.routes.clear()
    if (!state.draining) {
      state.draining = runs.revoke(state.owner)
      state.draining.catch(() => undefined)
    }
    try {
      await state.draining
    } catch (error) {
      state.draining = undefined
      throw error
    }
    if (states.get(id) === state) states.delete(id)
  }
  const failClosed = async (cause: unknown): Promise<never> => {
    const active = [...states]
    for (const [id] of active) invalidate(id)
    const results = await Promise.allSettled(active.map(([id, state]) => drainState(id, state)))
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)
    if (failures.length) throw new AggregateError([cause, ...failures])
    throw cause
  }
  const grant = async (id: string, displayedToken: string) => {
    const generation = generationFor(id)
    const currentGeneration = () => !closed && generation === generationFor(id)
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    const before = await approval(id)
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    if (!before.token || before.token !== displayedToken)
      throw new Error('Plugin approval changed; refresh and try again.')
    const current = await fingerprint(id)
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    const persisted = (await file.read())[keyFor(id)]
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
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
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    const after = await fingerprint(id)
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    if (!after || after.value !== current.value)
      throw new Error('Plugin approval changed; refresh and try again.')
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    const nonce = randomBytes(32).toString('hex')
    await file
      .update(
        (all) => {
          if (!currentGeneration()) throw new Error('Community agent access is revoked.')
          const existing = all[keyFor(id)]
          if ((existing?.nonce ?? '') !== (persisted?.nonce ?? ''))
            throw new Error('Plugin approval changed; refresh and try again.')
          return { ...all, [keyFor(id)]: { fingerprint: current.value, nonce } }
        },
        currentGeneration,
        currentGeneration,
      )
      .catch((error) =>
        error instanceof JsonFileUnreadableError ? Promise.reject(error) : failClosed(error),
      )
    if (!currentGeneration()) throw new Error('Community agent access is revoked.')
    states.set(id, {
      fingerprint: current.value,
      nonce,
      owner: randomUUID(),
      provider: current.provider,
      allow: current.allow,
      routes: new Set(),
      revoked: false,
    })
    return approval(id)
  }
  const forgetGrant = async (id: string, required: boolean) => {
    try {
      await file.update((all) => {
        const next = { ...all }
        delete next[keyFor(id)]
        return next
      })
    } catch (error) {
      if (!(error instanceof JsonFileUnreadableError)) return failClosed(error)
      if (required) throw error
      console.warn(`[community] agent access of ${id}: ${error.message}`)
    }
  }
  const revoke = async (id: string, required = false) => {
    invalidate(id)
    keptWhileUnknown.delete(id)
    const state = states.get(id)
    const results = await Promise.allSettled([
      state === undefined ? undefined : drainState(id, state),
      forgetGrant(id, required),
    ])
    const failures = results
      .filter((result) => result.status === 'rejected')
      .map((result) => result.reason)
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new AggregateError(failures)
  }
  const agentKnown = () =>
    deps.provider(deps.root).then(
      () => true,
      (error: unknown) => {
        if (error instanceof DefaultAgentUnknownError) return false
        throw error
      },
    )
  const reconcile = async () => {
    const failures: unknown[] = []
    const known = await agentKnown()
    for (const id of new Set([...keptWhileUnknown, ...(known ? [] : states.keys())])) {
      try {
        if (await grantStands(id)) continue
        if (await deps.consentReadable()) await revoke(id)
        else {
          invalidate(id)
          const state = states.get(id)
          if (state) await drainState(id, state)
        }
      } catch (error) {
        failures.push(error)
      }
    }
    if (!known) {
      if (failures.length) throw new AggregateError(failures)
      return
    }
    keptWhileUnknown.clear()
    for (const [id, state] of [...states]) {
      let revocationAttempted = false
      try {
        const current = await fingerprint(id)
        if (!current && !(await deps.consentReadable())) {
          revocationAttempted = true
          invalidate(id)
          await drainState(id, state)
          continue
        }
        const persisted = (await readGrants()).grants[keyFor(id)]
        if (
          !current ||
          current.value !== state.fingerprint ||
          !supported(current.provider) ||
          persisted?.nonce !== state.nonce ||
          persisted.fingerprint !== state.fingerprint
        ) {
          revocationAttempted = true
          await revoke(id)
        }
      } catch (error) {
        if (revocationAttempted) {
          failures.push(error)
          continue
        }
        const consentReadable = await deps.consentReadable().catch(() => false)
        try {
          if (consentReadable) await revoke(id)
          else {
            invalidate(id)
            await drainState(id, state)
          }
        } catch (drainError) {
          failures.push(drainError)
        }
        failures.push(error)
      }
    }
    try {
      for (const key of Object.keys((await readGrants()).grants)) {
        const id = idOf(key)
        if (id === null || states.has(id)) continue
        let current: Awaited<ReturnType<typeof inspect>>
        try {
          current = await inspect(id)
        } catch {
          try {
            await revoke(id)
          } catch (revokeError) {
            failures.push(revokeError)
          }
          continue
        }
        if (current?.ok === false && current.onClaudeToo) {
          try {
            await revoke(id)
          } catch (error) {
            failures.push(error)
          }
        }
      }
    } catch (error) {
      failures.push(error)
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new AggregateError(failures)
  }
  const drainInstall = (id: string) => revoke(id)
  const authorizationKey = async (id: string) => {
    const current = await inspect(id).catch(() => null)
    if (!current?.ok || !supported(current.provider)) return ''
    const persisted = (await readGrants()).grants[keyFor(id)]
    return persisted?.fingerprint === current.value && persisted.nonce ? current.value : ''
  }
  const environment = async (id: string) => {
    if (!(await agentKnown())) {
      await keepWhileUnknown(id)
      return { env: {}, dispose() {} }
    }
    await reconcile()
    const state = await active(id)
    if (!state || closed) return { env: {}, dispose() {} }
    const owner = state.owner
    let disposed = false
    const route = deps.privateRoute(`/community/${randomUUID()}`, async (body, signal) => {
      const reply = (status: number, value: unknown) => ({
        status,
        body: JSON.stringify(value),
        contentType: 'application/json',
      })
      try {
        const valid = await active(id)
        if (valid !== state || signal.aborted || disposed)
          return reply(403, { error: 'Community agent access is revoked.' })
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
          return reply(200, await runs.start(owner, input.prompt, input.name as string | undefined))
        if (input.method === 'list') return reply(200, await runs.list(owner))
        if (input.method === 'stop' && typeof input.id === 'string')
          return reply(200, await runs.stop(owner, input.id))
        return reply(400, { error: 'Invalid community agent request.' })
      } catch (error) {
        return reply(403, { error: error instanceof Error ? error.message : String(error) })
      }
    })
    state.routes.add(route)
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
  const paused = new Set<string>()
  const idle = new Set<string>()
  const observe = (summaries: readonly { id: string; status?: string; state?: string }[]) => {
    idle.clear()
    const current = summaries.map((item) => {
      if ((item.status ?? item.state) !== 'idle') return item
      idle.add(item.id)
      return paused.has(item.id) ? { id: item.id, state: 'working' } : item
    })
    for (const state of states.values()) runs.observe(state.owner, current)
  }
  const turnEnded = (id: string, pending: number) => {
    if (pending > 0) paused.add(id)
    else if (!paused.delete(id)) return
    if (!idle.has(id)) return
    for (const state of states.values())
      runs.observe(state.owner, [{ id, state: pending > 0 ? 'working' : 'idle' }])
  }
  const close = async () => {
    closed = true
    for (const id of states.keys()) invalidate(id)
    const drains = [...states].map(([id, state]) => drainState(id, state))
    await Promise.all([runs.close(), ...drains])
  }
  return {
    approval,
    grant,
    revoke,
    reconcile,
    drainInstall,
    close,
    environment,
    authorizationKey,
    observe,
    turnEnded,
  }
}
