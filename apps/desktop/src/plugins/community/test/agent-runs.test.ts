import { describe, expect, test, vi } from 'vitest'
import { createCommunityAgentRuns } from '../main/agent-runs'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const fixture = (overrides: Partial<Parameters<typeof createCommunityAgentRuns>[0]> = {}) => {
  const launch = vi.fn(
    async (
      _owner: string,
      _options: { provider: string; allow: string[]; prompt: string; name: string },
    ) => ({
      ok: true as const,
      sessionId: 'private-backend-id',
    }),
  )
  const stop = vi.fn(async () => ({ ok: true as const }))
  const validate = vi.fn(async () => ({ provider: 'pi', allow: ['Read'] }))
  const deps = { validate, launch, stop, ...overrides }
  const runs = createCommunityAgentRuns(deps)
  return { runs, launch: deps.launch, stop: deps.stop, validate: deps.validate }
}

describe('createCommunityAgentRuns', () => {
  test('keeps backend ids private and permits only the owning grant to stop a run', async () => {
    const f = fixture()
    const started = await f.runs.start('vault/plugin/install', 'Do useful work')
    expect(started).toMatchObject({ provider: 'pi', name: 'Plugin run', state: 'running' })
    expect(started.id).not.toBe('private-backend-id')
    expect(f.runs.list('vault/plugin/install')).toEqual([started])
    expect(f.runs.list('another-owner')).toEqual([])
    await expect(f.runs.stop('another-owner', started.id)).rejects.toThrow()
    expect(f.stop).not.toHaveBeenCalled()
    await f.runs.stop('vault/plugin/install', started.id)
    expect(f.stop).toHaveBeenCalledWith('vault/plugin/install', 'private-backend-id')
  })

  test('keeps a waiting observation received before the launch receipt', async () => {
    const launch = deferred<{ ok: true; sessionId: string }>()
    const f = fixture({ launch: () => launch.promise })
    const started = f.runs.start('grant', 'Do useful work')
    f.runs.observe('grant', [{ id: 'early', state: 'needs-you' }])
    f.runs.observe('grant', [])
    launch.resolve({ ok: true, sessionId: 'early' })
    await started
    expect(f.runs.list('grant')[0]?.state).toBe('needs-you')
    f.runs.observe('grant', [])
    expect(f.runs.list('grant')[0]?.state).toBe('needs-you')
  })

  test('revocation fences admission and drains a session launched afterward', async () => {
    const launchGate = deferred<{ ok: true; sessionId: string }>()
    const launchStarted = deferred<void>()
    const stopStarted = deferred<void>()
    const stopped = deferred<{ ok: true }>()
    const launch = vi.fn(async () => {
      launchStarted.resolve()
      return launchGate.promise
    })
    const stop = vi.fn(async () => {
      stopStarted.resolve()
      return stopped.promise
    })
    const f = fixture({ launch, stop })
    const starting = f.runs.start('grant', 'Do useful work')
    await launchStarted.promise
    const revoking = f.runs.revoke('grant')
    await expect(f.runs.start('grant', 'Denied')).rejects.toThrow()
    launchGate.resolve({ ok: true, sessionId: 'late-session' })
    await stopStarted.promise
    expect(f.stop).toHaveBeenCalledWith('grant', 'late-session')
    stopped.resolve({ ok: true })
    await expect(starting).rejects.toThrow()
    await expect(revoking).resolves.toBeUndefined()
    expect(f.runs.list('grant')[0]?.state).toBe('stopped')
  })

  test.each(['completed', 'failed'])(
    'retains physical ownership after a %s outcome',
    async (outcome) => {
      const f = fixture()
      const row = await f.runs.start('grant', 'Do useful work')
      f.runs.observe('grant', [{ id: 'private-backend-id', state: outcome }])
      expect(f.runs.list('grant')[0]?.state).toBe(outcome)
      await f.runs.revoke('grant')
      expect(f.stop).toHaveBeenCalledWith('grant', 'private-backend-id')
      expect(f.runs.list('grant')[0]?.state).toBe('stopped')
      expect(row.id).toBeTruthy()
    },
  )

  test('retains failed stops for retry and never reports a drained run prematurely', async () => {
    const stop = vi
      .fn<
        (
          _owner: string,
          _sessionId: string,
        ) => Promise<{ ok: true } | { ok: false; message: string }>
      >()
      .mockResolvedValueOnce({ ok: false, message: 'still running' })
      .mockResolvedValueOnce({ ok: true })
    const f = fixture({ stop })
    const row = await f.runs.start('grant', 'Do useful work')
    await expect(f.runs.revoke('grant')).rejects.toThrow()
    expect(f.runs.list('grant')).toContainEqual(
      expect.objectContaining({ id: row.id, state: 'failed' }),
    )
    await f.runs.revoke('grant')
    expect(f.runs.list('grant')[0]?.state).toBe('stopped')
  })
})
