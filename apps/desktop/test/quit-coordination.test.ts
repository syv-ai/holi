import { describe, expect, it, vi } from 'vitest'
import { createQuitCoordinator } from '../src/main/quit-coordination'

describe('quit coordination', () => {
  it('vetoes confirmation and a non-destructive flush refusal', async () => {
    const teardown = vi.fn(async () => false)
    const recover = vi.fn(async () => {})
    const cancelled = createQuitCoordinator({
      confirm: async () => false,
      teardown,
      recover,
    })
    await expect(cancelled.request()).resolves.toBe(false)
    expect(teardown).not.toHaveBeenCalled()

    const flushVeto = createQuitCoordinator({
      confirm: async () => true,
      teardown,
      recover,
    })
    await expect(flushVeto.request()).resolves.toBe(false)
    expect(recover).not.toHaveBeenCalled()
  })

  it('shares concurrent requests and completes successfully once', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const confirm = vi.fn(async () => true)
    const teardown = vi.fn(async () => {
      await gate
      return true
    })
    const coordinator = createQuitCoordinator({
      confirm,
      teardown,
      recover: vi.fn(async () => {}),
    })

    const first = coordinator.request()
    const second = coordinator.request()
    expect(confirm).toHaveBeenCalledOnce()
    release()
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    await expect(coordinator.request()).resolves.toBe(true)
    expect(teardown).toHaveBeenCalledOnce()
  })

  it('fails closed and waits for recovery before another request', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const recover = vi.fn(async () => gate)
    const teardown = vi.fn(async () => {
      throw new AggregateError([new Error('plugin stop failed')], 'cleanup failed')
    })
    const coordinator = createQuitCoordinator({
      confirm: async () => true,
      teardown,
      recover,
    })

    const first = coordinator.request()
    const second = coordinator.request()
    await vi.waitFor(() => expect(recover).toHaveBeenCalledOnce())
    expect(teardown).toHaveBeenCalledOnce()
    release()
    await expect(Promise.all([first, second])).resolves.toEqual([false, false])
    await expect(coordinator.request()).resolves.toBe(false)
    expect(teardown).toHaveBeenCalledTimes(2)
  })
})
