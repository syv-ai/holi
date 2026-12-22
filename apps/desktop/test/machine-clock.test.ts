import { afterEach, describe, expect, it, vi } from 'vitest'
import { startMachineClock } from '../src/main/machine-clock'

afterEach(() => {
  vi.useRealTimers()
})

describe('startMachineClock', () => {
  it('waits in stop for the check that is still running', async () => {
    let finish!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const clock = startMachineClock({ everyMs: 1_000, check: () => gate })
    let stopped = false
    const stopping = clock.stop().then(() => {
      stopped = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(false)
    finish()
    await stopping
    expect(stopped).toBe(true)
  })

  it('starts no check after stop, the delayed first one included', async () => {
    vi.useFakeTimers()
    const check = vi.fn(async () => {})
    const clock = startMachineClock({ everyMs: 1_000, firstAfterMs: 100, check })
    await clock.stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(check).not.toHaveBeenCalled()
  })
})
