import { randomUUID } from 'node:crypto'

export type CommunityAgentRunState = 'starting' | 'running' | 'stopped' | 'failed'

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
  const revoked = new Set<string>()
  let closed = false

  const publish = (owner: string) => deps.changed?.(owner)

  const recordsFor = (owner: string) => {
    let rows = records.get(owner)
    if (!rows) {
      rows = new Map()
      records.set(owner, rows)
    }
    return rows
  }

  const sessionsFor = (owner: string) => {
    let owned = sessions.get(owner)
    if (!owned) {
      owned = new Map()
      sessions.set(owner, owned)
    }
    return owned
  }

  const assertAdmitted = (owner: string) => {
    if (closed || revoked.has(owner)) throw new Error('Community agent access is revoked.')
  }

  const markFailed = (owner: string, row: CommunityAgentRun, error: string) => {
    row.state = 'failed'
    row.error = error
    publish(owner)
  }

  const stopSession = async (owner: string, row: CommunityAgentRun) => {
    const owned = sessions.get(owner)
    const sessionId = owned?.get(row.id)
    if (!sessionId) return
    let result: Awaited<ReturnType<CommunityAgentRunsDeps['stop']>>
    try {
      result = await deps.stop(owner, sessionId)
    } catch (error) {
      markFailed(owner, row, error instanceof Error ? error.message : String(error))
      throw error
    }
    if (!result.ok) {
      markFailed(owner, row, result.message)
      throw new Error(result.message)
    }
    owned?.delete(row.id)
    row.state = 'stopped'
    delete row.error
    publish(owner)
  }

  const drain = async (owner: string) => {
    const inFlight = [...(pending.get(owner) ?? [])]
    await Promise.allSettled(inFlight)
    const rows = [...(records.get(owner)?.values() ?? [])]
    const failures: unknown[] = []
    for (const row of rows) {
      if (sessions.get(owner)?.has(row.id)) {
        try {
          await stopSession(owner, row)
        } catch (error) {
          failures.push(error)
        }
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Community agent runs did not drain.')
  }

  const start = async (owner: string, prompt: string, name = 'Plugin run') => {
    assertAdmitted(owner)
    if (typeof prompt !== 'string' || prompt.trim().length === 0 || prompt.length > 100_000) {
      throw new Error('Prompt must contain 1 to 100000 characters.')
    }
    if (
      typeof name !== 'string' ||
      name.trim().length === 0 ||
      name.length > 100 ||
      /[\r\n]/.test(name)
    ) {
      throw new Error('Name must be one line of 1 to 100 characters.')
    }
    const row: CommunityAgentRun = {
      id: randomUUID(),
      provider: '',
      name,
      state: 'starting',
    }
    recordsFor(owner).set(row.id, row)
    publish(owner)

    const operation = (async () => {
      try {
        const grant = await deps.validate(owner)
        assertAdmitted(owner)
        if (!['claude', 'pi', 'codex'].includes(grant.provider)) {
          throw new Error(`Unsupported agent provider: ${grant.provider}`)
        }
        row.provider = grant.provider
        publish(owner)
        const launched = await deps.launch(owner, {
          provider: grant.provider,
          allow: [...grant.allow],
          prompt,
          name,
        })
        if (!launched.ok) {
          markFailed(owner, row, launched.message)
          throw new Error(launched.message)
        }
        sessionsFor(owner).set(row.id, launched.sessionId)
        if (closed || revoked.has(owner)) {
          await stopSession(owner, row)
          throw new Error('Community agent access was revoked during launch.')
        }
        row.state = 'running'
        publish(owner)
      } catch (error) {
        if (row.state === 'starting') {
          markFailed(owner, row, error instanceof Error ? error.message : String(error))
        }
        throw error
      }
    })()
    let tracked!: Promise<void>
    tracked = operation.finally(() => {
      const work = pending.get(owner)
      work?.delete(tracked)
      if (work?.size === 0) pending.delete(owner)
    })
    let work = pending.get(owner)
    if (!work) {
      work = new Set()
      pending.set(owner, work)
    }
    work.add(tracked)
    return tracked.then(() => ({ ...row }))
  }

  const list = (owner: string) =>
    [...(records.get(owner)?.values() ?? [])].map((row) => ({ ...row }))

  const stop = async (owner: string, id: string) => {
    const row = records.get(owner)?.get(id)
    if (!row) throw new Error('Unknown community agent run.')
    if (row.state === 'starting') {
      const operation = [...(pending.get(owner) ?? [])]
      await Promise.allSettled(operation)
    }
    if (!sessions.get(owner)?.has(id)) {
      if (row.state === 'stopped') return { ...row }
      throw new Error(row.error ?? 'Community agent run has no stoppable session.')
    }
    await stopSession(owner, row)
    return { ...row }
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

  return { start, list, stop, revoke, close }
}
