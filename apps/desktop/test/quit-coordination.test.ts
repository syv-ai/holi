import { describe, expect, it, vi } from 'vitest'
import { createQuitCoordinator } from '../src/main/quit-coordination'

describe('quit coordination', () => {
  it('lets a vault still starting veto a quit requested before its guards register', async () => {
    let activate!: () => void
    const starting = new Promise<void>((resolve) => (activate = resolve))
    let pendingMail = false
    const teardown = vi.fn(async () => true)
    const coordinator = createQuitCoordinator({
      vaultStartup: starting.then(() => {
        pendingMail = true
      }),
      confirm: async () => !pendingMail,
      teardown,
      recover: vi.fn(async () => {}),
    })
    const quit = coordinator.request()
    activate()
    await expect(quit).resolves.toBe(false)
    expect(teardown).not.toHaveBeenCalled()
  })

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

  it('grants one caller a single-use successful shutdown authorization', async () => {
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
    await expect(second).resolves.toBe(false)
    release()
    await expect(first).resolves.toBe(true)
    await expect(coordinator.request()).resolves.toBe(false)
    expect(teardown).toHaveBeenCalledOnce()
  })

  it('rejects concurrent callers through recovery and permits a later retry', async () => {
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
    await expect(second).resolves.toBe(false)
    release()
    await expect(first).resolves.toBe(false)
    expect(teardown).toHaveBeenCalledOnce()
    await expect(coordinator.request()).resolves.toBe(false)
    expect(teardown).toHaveBeenCalledTimes(2)
  })
})
