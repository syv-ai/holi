import { randomUUID } from 'node:crypto'

type CommunityAgentRunState =
  'starting' | 'running' | 'needs-you' | 'stopped' | 'failed' | 'completed'

export interface CommunityAgentRun {
  id: string
  provider: string
  name: string
  state: CommunityAgentRunState
  error?: string
}

export interface CommunityAgentRunsDeps {
  validate(owner: string): Promise<{ provider: string; allow: string[] }>
  launch(
    owner: string,
    options: { provider: string; allow: string[]; prompt: string; name: string },
  ): Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>
  stop(owner: string, sessionId: string): Promise<{ ok: true } | { ok: false; message: string }>
  changed?(owner: string): void
}

export function createCommunityAgentRuns(deps: CommunityAgentRunsDeps) {
  const records = new Map<string, Map<string, CommunityAgentRun>>()
  const sessions = new Map<string, Map<string, string>>()
  const pending = new Map<string, Set<Promise<void>>>()
  const launching = new Map<string, Map<string, string>>()
  const stopping = new Map<string, Promise<void>>()
  const revoked = new Set<string>()
  let closed = false
  const publish = (owner: string) => deps.changed?.(owner)
  const rows = (owner: string) => {
    let value = records.get(owner)
    if (!value) records.set(owner, (value = new Map()))
    return value
  }
  const assertAdmitted = (owner: string) => {
    if (closed || revoked.has(owner)) throw new Error('Community agent access is revoked.')
  }
  const failed = (owner: string, row: CommunityAgentRun, error: string) => {
    row.state = 'failed'
    row.error = error
    publish(owner)
  }
  const stopSession = (owner: string, row: CommunityAgentRun): Promise<void> => {
    const key = `${owner}\0${row.id}`
    const active = stopping.get(key)
    if (active) return active
    const sessionId = sessions.get(owner)?.get(row.id)
    if (!sessionId) return Promise.resolve()
    let operation!: Promise<void>
    operation = (async () => {
      try {
        const result = await deps.stop(owner, sessionId)
        if (!result.ok) throw new Error(result.message)
        sessions.get(owner)?.delete(row.id)
        row.state = 'stopped'
        delete row.error
        publish(owner)
      } catch (error) {
        failed(owner, row, error instanceof Error ? error.message : String(error))
        throw error
      } finally {
        stopping.delete(key)
      }
    })()
    stopping.set(key, operation)
    return operation
  }
  const drain = async (owner: string) => {
    await Promise.allSettled([...(pending.get(owner) ?? [])])
    const errors: unknown[] = []
    for (const row of rows(owner).values()) {
      if (!sessions.get(owner)?.has(row.id)) continue
      try {
        await stopSession(owner, row)
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Community agent runs did not drain.')
  }
  const update = (owner: string, row: CommunityAgentRun, status: string) => {
    if (row.state !== 'running' && row.state !== 'needs-you' && row.state !== 'completed') return
    if (status === 'failed' || status === 'error')
      return failed(owner, row, 'Agent session failed.')
    const before = row.state
    if (status === 'working') row.state = 'running'
    else if (status === 'needs-you') row.state = 'needs-you'
    else if (status === 'aborted') row.state = 'stopped'
    else if (
      (status === 'idle' && row.provider === 'claude') ||
      ['finished', 'completed', 'done'].includes(status)
    )
      row.state = 'completed'
    if (row.state !== before) publish(owner)
  }
  const start = async (owner: string, prompt: string, name = 'Plugin run') => {
    assertAdmitted(owner)
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100_000)
      throw new Error('Prompt must contain 1 to 100000 characters.')
    if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\r\n]/.test(name))
      throw new Error('Name must be one line of 1 to 100 characters.')
    const row: CommunityAgentRun = { id: randomUUID(), provider: '', name, state: 'starting' }
    rows(owner).set(row.id, row)
    publish(owner)
    const work = (async () => {
      try {
        const grant = await deps.validate(owner)
        assertAdmitted(owner)
        if (!['claude', 'pi', 'codex'].includes(grant.provider))
          throw new Error(`Unsupported agent provider: ${grant.provider}`)
        row.provider = grant.provider
        const receipt = await deps.launch(owner, {
          provider: grant.provider,
          allow: [...grant.allow],
          prompt,
          name,
        })
        if (!receipt.ok) throw new Error(receipt.message)
        sessions.set(owner, sessions.get(owner) ?? new Map())
        sessions.get(owner)!.set(row.id, receipt.sessionId)
        try {
          const current = await deps.validate(owner)
          assertAdmitted(owner)
          if (
            current.provider !== grant.provider ||
            JSON.stringify(current.allow) !== JSON.stringify(grant.allow)
          )
            throw new Error('Community agent authorization changed during launch.')
        } catch (error) {
          await stopSession(owner, row)
          throw error
        }
        if (row.state !== 'starting') {
          await stopSession(owner, row)
          throw new Error('Community agent run was stopped during launch.')
        }
        row.state = 'running'
        const status = launching.get(owner)?.get(receipt.sessionId)
        if (status) update(owner, row, status)
        if (row.state === 'running') publish(owner)
      } catch (error) {
        if (row.state === 'starting')
          failed(owner, row, error instanceof Error ? error.message : String(error))
        throw error
      }
    })()
    let tracked!: Promise<void>
    tracked = work.finally(() => {
      const set = pending.get(owner)
      set?.delete(tracked)
      if (!set?.size) {
        pending.delete(owner)
        launching.delete(owner)
      }
    })
    let set = pending.get(owner)
    if (!set) pending.set(owner, (set = new Set()))
    set.add(tracked)
    return tracked.then(() => ({ ...row }))
  }
  const list = (owner: string) =>
    [...(records.get(owner)?.values() ?? [])].map((row) => ({ ...row }))
  const stop = async (owner: string, id: string) => {
    await deps.validate(owner)
    assertAdmitted(owner)
    const row = records.get(owner)?.get(id)
    if (!row) throw new Error('Unknown community agent run.')
    if (row.state === 'starting') {
      row.state = 'stopped'
      publish(owner)
      await Promise.allSettled([...(pending.get(owner) ?? [])])
      if (!sessions.get(owner)?.has(id)) return { ...row }
    }
    await stopSession(owner, row)
    return { ...row }
  }
  const observe = (
    owner: string,
    summaries: readonly { id: string; status?: string; state?: string }[],
  ) => {
    const byId = new Map<string, string>()
    for (const item of summaries) {
      const status = item.status ?? item.state
      if (status) byId.set(item.id, status)
    }
    if (pending.has(owner)) {
      const buffered = launching.get(owner) ?? new Map<string, string>()
      for (const [id, status] of byId) buffered.set(id, status)
      launching.set(owner, buffered)
    }
    for (const row of records.get(owner)?.values() ?? []) {
      const sessionId = sessions.get(owner)?.get(row.id)
      const status = sessionId && byId.get(sessionId)
      if (status) update(owner, row, status)
    }
  }
  const revoke = (owner: string) => {
    revoked.add(owner)
    publish(owner)
    return drain(owner)
  }
  const close = () => {
    closed = true
    for (const owner of records.keys()) revoked.add(owner)
    return Promise.all([...records.keys()].map(drain)).then(() => undefined)
  }
  return { start, list, stop, observe, revoke, close }
}
