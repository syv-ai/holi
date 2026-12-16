import { describe, expect, it, vi } from 'vitest'
import { createAgentTabClose } from '../main/host/tab-close'
import type { ActionResult } from '../main/host/sessions'

function setup(
  enabled: boolean,
  sessions = [{ id: 's1' }],
  terminals = [{ id: 't1', launchedFor: 's1' }],
) {
  const stop = vi.fn(async (): Promise<ActionResult> => ({ ok: true }))
  const detach = vi.fn(async () => undefined)
  const close = createAgentTabClose({
    enabled: () => enabled,
    sessions: () => sessions,
    terminals: () => terminals,
    stop,
    detach,
  })
  return { close, stop, detach }
}

describe('createAgentTabClose', () => {
  it('detaches a terminal without stopping its session when disabled', async () => {
    const { close, stop, detach } = setup(false)
    expect(await close([{ kind: 'terminal', id: 't1' }])).toEqual({ ok: true })
    expect(stop).not.toHaveBeenCalled()
    expect(detach).toHaveBeenCalledWith('t1')
  })

  it('stops and detaches a terminal-associated session when enabled', async () => {
    const { close, stop, detach } = setup(true)
    expect(await close([{ kind: 'terminal', id: 't1' }])).toEqual({ ok: true })
    expect(stop).toHaveBeenCalledExactlyOnceWith('s1')
    expect(detach).toHaveBeenCalledExactlyOnceWith('t1')
  })

  it('deduplicates representations and concurrent stops', async () => {
    let release!: (result: ActionResult) => void
    const stop = vi.fn(
      () =>
        new Promise<ActionResult>((resolve) => {
          release = resolve
        }),
    )
    const detach = vi.fn(async () => undefined)
    const close = createAgentTabClose({
      enabled: () => true,
      sessions: () => [{ id: 's1' }],
      terminals: () => [{ id: 't1', launchedFor: 's1' }],
      stop,
      detach,
    })
    const first = close([
      { kind: 'session', id: 's1' },
      { kind: 'terminal', id: 't1' },
    ])
    const second = close([{ kind: 'session', id: 's1' }])
    await Promise.resolve()
    expect(stop).toHaveBeenCalledExactlyOnceWith('s1')
    release({ ok: true })
    expect(await first).toEqual({ ok: true })
    expect(await second).toEqual({ ok: true })
    expect(detach).toHaveBeenCalledExactlyOnceWith('t1')
  })

  it('preserves a stop refusal and does not detach', async () => {
    const { close, stop, detach } = setup(true)
    const refusal: ActionResult = { ok: false, message: 'busy' }
    stop.mockResolvedValue(refusal)
    expect(
      await close([
        { kind: 'session', id: 's1' },
        { kind: 'terminal', id: 't1' },
      ]),
    ).toBe(refusal)
    expect(detach).not.toHaveBeenCalled()
  })

  it('ignores unknown targets and does not affect non-target sessions', async () => {
    const { close, stop, detach } = setup(true, [{ id: 's1' }, { id: 's2' }])
    expect(
      await close([
        { kind: 'session', id: 'missing' },
        { kind: 'terminal', id: 'missing' },
      ]),
    ).toEqual({ ok: true })
    expect(stop).not.toHaveBeenCalled()
    expect(detach).not.toHaveBeenCalled()
  })
})
